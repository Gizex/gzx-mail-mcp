import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { win32 } from "node:path";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("../store/setup/api.js", import.meta.url), "utf8");
const home = "C:\\fixture";
const roaming = home + "\\AppData\\Roaming";
const paths = {
  codex: home + "\\.codex\\config.toml",
  cursor: home + "\\.cursor\\mcp.json",
  vscode: roaming + "\\Code\\User\\mcp.json",
  claude: home + "\\.claude.json",
  gemini: home + "\\.gemini\\settings.json",
  opencode: home + "\\.config\\opencode\\opencode.json",
};
const url = "http://127.0.0.1:17831/mcp";
const auth = ref => ({Authorization:"Bearer " + ref});
const expected = {
  cursor: {url, headers:auth("${env:GZX_MAIL_CURSOR_TOKEN}")},
  vscode: {type:"http",url,headers:auth("${input:gzx-mail-token}")},
  claude: {type:"http",url,headers:auth("${GZX_MAIL_CLAUDE_TOKEN}")},
  gemini: {httpUrl:url,headers:auth("${GZX_MAIL_GEMINI_TOKEN}")},
  opencode: {type:"remote",url,oauth:false,headers:auth("{env:GZX_MAIL_OPENCODE_TOKEN}")},
};

// Only the Experiment script is read from disk. All client files live in memory.
function fixture(initial = {}) {
  const files = new Map(Object.entries(initial));
  const dirs = new Set([home,roaming]);
  for (const path of files.keys()) {
    for (let dir = win32.dirname(path); !dirs.has(dir); dir = win32.dirname(dir)) {
      if (dir === win32.dirname(dir)) throw Error("outside fixture");
      dirs.add(dir);
    }
  }
  const state = {files, dirs, moves:[], now:0, os:"WINNT"};
  class File {
    constructor(path) { this.path = path; }
    clone() { return new File(this.path); }
    append(part) { this.path = win32.join(this.path,part); }
    set leafName(name) { this.path = win32.join(win32.dirname(this.path),name); }
    exists() { return files.has(this.path) || dirs.has(this.path); }
    isFile() { return files.has(this.path); }
    isDirectory() { return dirs.has(this.path); }
    isSymlink() { return state.symlink === this.path; }
    get target() { return state.redirect === this.path ? "C:\\outside" : this.path; }
    get fileSize() { return Buffer.byteLength(files.get(this.path)); }
    create(type,mode) {
      if (type !== 1 || mode !== 0o700 || this.exists()) throw Error("unsafe mkdir");
      dirs.add(this.path);
    }
  }
  let nonce = 0;
  const sandbox = {
    Date:{now:()=>state.now},
    ExtensionCommon:{ExtensionAPI:class{}}, Ci:{nsIFile:{DIRECTORY_TYPE:1}},
    Services:{
      appinfo:{get OS(){return state.os;}},
      dirsvc:{get:key=>new File({Home:home,AppData:roaming}[key])},
      uuid:{generateUUID:()=>"{" + (++nonce) + "}"},
    },
    IOUtils:{
      exists:async path=>files.has(path),
      readUTF8:async path=>Buffer.from(files.get(path)).toString("utf8"),
      writeUTF8:async(path,text,opts)=>{
        if (opts.mode !== "create" || opts.permissions !== 0o600 || files.has(path)) throw Error("unsafe write");
        files.set(path,text);
        state.afterStage?.(path);
      },
      move:async(from,to,opts)=>{
        state.moves.push({from,to,noOverwrite:opts.noOverwrite});
        state.beforeMove?.(from,to);
        if (!files.has(from) || (opts.noOverwrite && files.has(to))) throw Error("move conflict");
        files.set(to,files.get(from));
        files.delete(from);
      },
      remove:async path=>files.delete(path),
    },
  };
  state.api = runInNewContext(source + "\nnew gzxSetup().getAPI().gzxSetup",sandbox);
  return state;
}

for (const [client,path] of Object.entries(paths)) {
  test("setup previews and installs only the selected " + client + " configuration",async()=>{
    const {api,files,dirs,moves} = fixture();
    const plan = await api.preview(client);
    assert.equal(plan.status,"ready");
    assert.equal(plan.path,path);
    assert.equal(plan.backup,false);
    assert.equal(files.size,0);
    assert.equal(dirs.size,2);
    assert.equal((await api.install(client,plan.ticket)).status,"installed");
    assert.deepEqual([...files.keys()],[path]);
    assert.ok(moves.every(move=>move.noOverwrite));
    const text = files.get(path);
    if (client === "codex") {
      assert.equal(text,'[mcp_servers.gzx_mail]\nurl = "' + url + '"\nbearer_token_env_var = "GZX_MAIL_TOKEN"\n');
    } else {
      const json = JSON.parse(text);
      const servers = client==="vscode" ? json.servers : client==="opencode" ? json.mcp.servers : json.mcpServers;
      assert.deepEqual(servers,{gzx_mail:expected[client]});
      if (client==="vscode") assert.deepEqual(json.inputs,[{id:"gzx-mail-token",type:"promptString",description:"GZX Mail token",password:true}]);
    }
    assert.equal((await api.preview(client)).status,"exists");
    assert.equal((await api.install(client,plan.ticket)).status,"changed");
    assert.equal(files.get(path),text);
  });
}

test("setup preserves siblings, BOM and CRLF, keeps the exact backup and never returns existing secrets",async()=>{
  for (const client of ["codex","vscode","cursor","opencode"]) {
    const path = paths[client];
    const other = {other:{url:"private-other-value"}};
    const data = client==="vscode" ? {servers:other,inputs:[{id:"other"}]}
      : client==="opencode" ? {mcp:{servers:other}} : {mcpServers:other};
    const original = "\uFEFF" + (client==="codex" ? 'model = "private-other-value"' : JSON.stringify(data)) + "\r\n";
    const {api,files,moves} = fixture({[path]:original});
    const plan = await api.preview(client);
    assert.equal(plan.status,"ready");
    assert.equal(plan.backup,true);
    assert.doesNotMatch(JSON.stringify(plan),/private-other-value/);
    const result = await api.install(client,plan.ticket);
    assert.equal(result.status,"installed");
    assert.doesNotMatch(JSON.stringify(result),/private-other-value/);
    assert.equal(files.size,2);
    assert.ok(moves.every(move=>move.noOverwrite));
    assert.ok(moves[0].to.startsWith(path+".gzx-backup-"));
    assert.equal(files.get(moves[0].to),original);
    const text=files.get(path);
    assert.ok(text.startsWith("\uFEFF"));
    assert.doesNotMatch(text,/(?<!\r)\n/);
    if(client==="codex") assert.ok(text.startsWith(original));
    else {
      const json=JSON.parse(text.slice(1));
      const servers=json.servers || json.mcpServers || json.mcp.servers;
      assert.deepEqual(servers.other,other.other);
      assert.deepEqual(servers.gzx_mail,expected[client]);
      if(client==="vscode") assert.deepEqual(json.inputs[0],{id:"other"});
    }
  }
});

test("unsafe paths, unsupported clients and platforms never issue tickets",async()=>{
  const path=paths.cursor;
  const s=fixture({[path]:"{}"});
  for(const client of ["..\\cursor","toString","__proto__","http",path]) {
    assert.equal((await s.api.preview(client)).status,"unsupported");
  }
  s.os="Linux";
  assert.equal((await s.api.preview("cursor")).status,"unsupported");
  s.os="WINNT";
  for(const key of ["symlink","redirect"]) {
    for(const target of [home,win32.dirname(path),path]) {
      s[key]=target;
      const plan=await s.api.preview("cursor");
      assert.equal(plan.status,"invalid");
      assert.equal(plan.ticket,undefined);
    }
    delete s[key];
  }
  const plan=await s.api.preview("cursor");
  s.symlink=win32.dirname(path);
  assert.equal((await s.api.install("cursor",plan.ticket)).status,"error");
  assert.equal(s.moves.length,0);
  assert.deepEqual([...s.files],[[path,"{}"]]);
});

test("ambiguous, duplicate and conflicting configurations stay untouched",async()=>{
  for(const [client,text,status] of [
    ["cursor","{ // jsonc\n}","invalid"],["cursor",'{"x":1,"x":2}',"invalid"],
    ["cursor",'{"x":9007199254740993}',"invalid"],["cursor",'{"mcpServers":[]}',"invalid"],
    ["cursor"," ".repeat(4194305),"invalid"],["cursor",Buffer.from([0xff,0xfe]),"invalid"],
    ["codex",'model = """unfinished',"invalid"],["codex","mcp_servers = {}","invalid"],
    ["gemini",'{"mcpServers":{"gzx_mail":false}}',"exists"],
    ["opencode",'{"mcp":{"gzx_mail":{}}}',"exists"],["opencode",'{"mcp":{"legacy":{}}}',"conflict"],
    ["vscode",'{"inputs":[{"id":"gzx-mail-token"}]}',"conflict"],["vscode",'{"inputs":{}}',"conflict"],
  ]) {
    const s=fixture({[paths[client]]:text});
    const plan=await s.api.preview(client);
    assert.equal(plan.status,status,client);
    assert.equal(plan.ticket,undefined);
    assert.deepEqual([...s.files],[[paths[client],text]]);
  }
  const s=fixture({[paths.opencode+"c"]:"{}"});
  assert.equal((await s.api.preview("opencode")).status,"conflict");
});

test("tickets expire, are single-use and are bound to a client and exact preview",async()=>{
  const s=fixture();
  const preview=async()=>(await s.api.preview("cursor")).ticket;
  let ticket=await preview();
  assert.equal((await s.api.install("claude",ticket)).status,"changed");
  assert.equal((await s.api.install("cursor",ticket)).status,"changed");
  ticket=await preview();
  s.now+=120001;
  assert.equal((await s.api.install("cursor",ticket)).status,"changed");
  ticket=await preview();
  await preview();
  assert.equal((await s.api.install("cursor",ticket)).status,"changed");
  ticket=await preview();
  s.files.set(paths.cursor,"{}");
  assert.equal((await s.api.install("cursor",ticket)).status,"changed");
  assert.equal(s.moves.length,0);
  assert.deepEqual([...s.files],[[paths.cursor,"{}"]]);
});

test("an edit after staging is detected and restored from the moved file",async()=>{
  const path=paths.cursor;
  const s=fixture({[path]:"{}"});
  const plan=await s.api.preview("cursor");
  s.afterStage=()=>s.files.set(path,"concurrent edit");
  assert.equal((await s.api.install("cursor",plan.ticket)).status,"changed");
  assert.deepEqual([...s.files],[[path,"concurrent edit"]]);
  assert.ok(s.moves.every(move=>move.noOverwrite));
});

test("failed installation rolls back unless another writer owns the destination",async()=>{
  for(const concurrent of [false,true]) {
    const path=paths.cursor;
    const s=fixture({[path]:"{}"});
    const plan=await s.api.preview("cursor");
    s.beforeMove=(from,to)=>{
      if(to!==path || from.includes("backup-")) return;
      if(concurrent) s.files.set(path,"competing file");
      else throw Error("write failed");
    };
    assert.equal((await s.api.install("cursor",plan.ticket)).status,"error");
    assert.ok(s.moves.every(move=>move.noOverwrite));
    assert.equal(s.files.get(path),concurrent ? "competing file" : "{}");
    if(concurrent) assert.equal(s.files.get(s.moves[0].to),"{}");
    assert.equal(s.files.size,concurrent ? 2 : 1,"remove staged copies even when rollback is blocked");
  }
});
