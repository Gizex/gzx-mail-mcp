import test from "node:test";
import assert from "node:assert/strict";
import {promisify} from "node:util";
import {execFile} from "node:child_process";
import {createServer} from "node:http";
import {mkdtemp, mkdir, writeFile, rm} from "node:fs/promises";
import {tmpdir} from "node:os";
import {join} from "node:path";
import {version} from "../dist/transport.js";

test("doctor probes the bridge without exposing addresses, tokens, subjects or sending",async t=>{
  const home=await mkdtemp(join(tmpdir(),"gzx-doctor-"));
  const env={...process.env,CODEX_HOME:home};
  const run=(...args)=>promisify(execFile)(process.execPath,["dist/setup.js",...args,"--profile",home],{env,timeout:10000});
  const replies={
    listAccounts:[{id:"one",type:"owl",identities:[{id:"id",email:"private@example.test"}]}],
    listFolders:[{accountId:"one",type:"inbox",path:"private-folder",totalMessages:1,unreadMessages:1}],
    refreshFolder:{status:"loaded",updateConfirmed:false},
    listCalendars:[{name:"private-calendar"}],
    listEvents:[{title:"private-subject"}]
  };
  const token="ac".repeat(32);
  const seen=[];
  const server=createServer(async (req,res)=>{
    if(req.headers.authorization!=="Bearer "+token)return res.writeHead(403).end();
    let body="";
    for await(const chunk of req)body+=chunk;
    const {method,params,id}=JSON.parse(body);
    if(method!=="tools/list")seen.push(params.name);
    const result=method==="tools/list"?{tools:[...Object.keys(replies),"searchMessages","getMessage"]
      .map(name=>({name,inputSchema:{type:"object"}}))}:
      {content:[{type:"text",text:JSON.stringify(replies[params.name])}]};
    res.end(JSON.stringify({id,jsonrpc:"2.0",result}));
  });
  await new Promise(done=>server.listen(0,"127.0.0.1",done));
  t.after(async()=>{server.close();await rm(home,{recursive:true,force:true});});
  await mkdir(join(home,"gzx-mail-mcp"));
  const file=join(home,"gzx-mail-mcp/connection.json");
  const connection={product:"gzx-mail-mcp",version,token,port:server.address().port};
  await writeFile(file,JSON.stringify(connection),{mode:0o600});
  await run("setup","--client","codex","--apply");
  const {stdout,stderr}=await run("doctor");
  assert.match(stdout,/Owl provider unconfirmed/);
  assert.match(stdout,/Calendar read OK/);
  assert.doesNotMatch(stdout+stderr,/private[-@]|(?:ac){32}/);
  assert.deepEqual(seen,Object.keys(replies));
  await writeFile(file,JSON.stringify({...connection,version:"0.0.1"}));
  await assert.rejects(run("doctor"),e=>e.code===1&&/versions differ/.test(e.stderr)&&!e.stderr.includes(token));
});
