import { spawnSync } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { cpSync, lstatSync, mkdirSync, readFileSync, realpathSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

const source = import.meta.dirname;
const stat = path => lstatSync(path, {throwIfNoEntry:false});

function readConfig(path) {
  const file = stat(path);
  if (!file) return null;
  if (!file.isFile() || file.nlink !== 1) throw Error("Expected a regular Codex configuration file.");
  const text = readFileSync(path, "utf8");
  if (text.includes("\uFFFD") || text.includes("\0")) throw Error("Check config.toml encoding first.");
  return text;
}

const hash = bytes => createHash("sha256").update(bytes).digest("hex");
const conflict = () => { throw Error("Possible existing GZX Mail or TOML conflict. Keeping your settings. See docs/store.md."); };
const marker = "# GZX Mail for Thunderbird (store)";
const endMarker = "# End GZX Mail\r\n";

// Only the known 0.4.2 Codex layout and entry point. Leave other installations alone.
function legacy(text) {
  const match = /^\[mcp_servers\.gzx_mail\]\r?\ncommand = ("[^\r\n]+")\r?\nargs = \[("[^\r\n]+")\]\r?\ntool_timeout_sec = 210\r?\n\r?\n\[mcp_servers\.gzx_mail\.env\]\r?\n((?:GZX_[A-Z_]+ = "[^"\r\n]+"(?:\r?\n|$))+)/m.exec(text);
  if (!match || !/^\s*(?:\[|$)/.test(text.slice(match.index + match[0].length))) conflict();
  const command = JSON.parse(match[1]), entry = JSON.parse(match[2]);
  const file = p => /^[a-z]:\\/i.test(p) && !/[\r\n\0]/.test(p);
  if (!file(command) || !/\\node\.exe$/i.test(command) || !file(entry) ||
      !/\\dist\\index\.js$/i.test(entry)) conflict();
  const env = new Map();
  for (const line of match[3].trimEnd().split(/\r?\n/)) {
    const [key,raw] = line.split(/ = (.*)/);
    if (env.has(key) || !["GZX_DOCUMENTS_DIR","GZX_CONNECTION_FILE","GZX_ALLOW_SEND","GZX_ALLOW_WRITE","GZX_MODE"].includes(key)) conflict();
    env.set(key, JSON.parse(raw));
  }
  const conn = env.get("GZX_CONNECTION_FILE"), docs = env.get("GZX_DOCUMENTS_DIR");
  if (!file(conn) || !/\\gzx-mail-mcp\\connection\.json$/i.test(conn) ||
      (env.has("GZX_DOCUMENTS_DIR") && !file(docs)) ||
      (env.has("GZX_MODE") && env.get("GZX_MODE") !== "full") ||
      !["GZX_ALLOW_SEND","GZX_ALLOW_WRITE"].every(k=>["0","1"].includes(env.get(k)))) conflict();
  if (!stat(entry)?.isFile() ||
      hash(readFileSync(entry,"utf8").replace(/\r\n/g,"\n")) !== "2381ca9e73993de8d4a3d4258f0ba3c1ac4704406dc498cdfdac8b79f218e27b") conflict();
  const pkg = JSON.parse(readFileSync(join(dirname(entry),"..","package.json"),"utf8"));
  if (pkg.name !== "gzx-mail-mcp" || pkg.version !== "0.4.2") conflict();
  return {segment:match[0],docs};
}

export function change(config, target, rollback) {
  const original = readConfig(config);
  const text = original ?? "";
  const block = (prior, docs) => ["", "", marker,
    ...(prior ? ["# Restore 0.4.2 on rollback",prior.replace(/^(.+)/gm,"# Previous: $1")] : []),
    "[mcp_servers.gzx_mail]",
    "command = " + JSON.stringify(join(target,"node.exe")),
    "args = " + JSON.stringify([join(target,"dist","store-server.js")]),
    "tool_timeout_sec = 210",
    ...(docs ? ["[mcp_servers.gzx_mail.env]","GZX_DOCUMENTS_DIR = " + JSON.stringify(docs)] : []),
    "# End GZX Mail", ""].join("\r\n");
  const start = text.indexOf("\r\n\r\n"+marker);
  let previous = "", current = "", docs;
  if (start >= 0) {
    const stop = text.indexOf(endMarker,start);
    if (stop < 0 || !/^\s*(?:\[|$)/.test(text.slice(stop+endMarker.length)))
      throw Error("No unchanged GZX Mail setup in config.toml. Check manually.");
    current = text.slice(start,stop+endMarker.length);
    if (current.includes("# Restore 0.4.2")) {
      const raw = current.split("# Restore 0.4.2 on rollback\r\n")[1]?.split("\r\n[mcp_servers.gzx_mail]\r\n")[0];
      if (!raw) conflict();
      const restored = raw.replace(/^# Previous: /gm,"");
      ({segment:previous,docs} = legacy(restored));
    }
    if (current !== block(previous,docs)) conflict();
  } else {
    if (rollback) throw Error("No unchanged GZX Mail setup in config.toml. Check manually.");
    if (text.includes("gzx_mail")) {
      ({segment:previous,docs} = legacy(text));
      current = previous;
    }
  }
  const rest = current ? text.replace(current,"") : text;
  if (/gzx_mail|^\s*["']?mcp_servers["']?\s*(?:=|\.)|\\[uU][\da-fA-F]{4}/m.test(rest)) conflict();
  const nextBlock = rollback ? previous : block(previous,docs);
  return {original, next: current ? text.replace(current,()=>nextBlock) : text+nextBlock};
}

function replace(config, original, next) {
  if (original === next) return;
  const options = {flag:"wx", mode:0o600};
  mkdirSync(dirname(config),{recursive:true, mode:0o700});
  if (original === null) return writeFileSync(config,next,options);
  const backup = config + ".gzx-" + randomUUID() + ".bak";
  writeFileSync(backup,original,options);
  console.log("Codex backup:", backup);
  const temp = backup + ".tmp";
  writeFileSync(temp,next,options);
  try {
    if (readConfig(config) !== original) throw Error("Codex configuration changed during setup.");
    renameSync(temp,config);
  } catch (error) { unlinkSync(temp); throw error; }
}

export async function configure(config, target, host, rollback) {
  const {original,next} = change(config,target,rollback);
  if (rollback) {
    replace(config,original,next);
    try { await host.unregisterNativeHost(); }
    catch (error) { replace(config,next,original); throw error; }
    return;
  }
  const {created} = await host.registerNativeHost();
  try { replace(config,original,next); }
  catch (error) {
    if (created) await host.unregisterNativeHost();
    throw error;
  }
}

const beta = {
  "install.mjs":"85360710d8ef009d2eeeaaf64f83437bc68a71d3c827b3349d4a8a941633eacc",
  "node.exe":"48d1892809ac34d21aed7b21b3fbf6d6a4273b34a6637215e02f2d8fcefcb38e",
  "dist/native.js":"16c94366983eb0296326915cd886cd19c619bbc9a8eae90d221662399684a5b3",
  "dist/store-server.js":"a3bec00edd52db7d84b45447d11de0a90ac08b985bdf04ee6d83f6971bc979b8",
  "package.json":"d4bade7e5e0a7ee505bc74eb5c9450f5284673a5e06b947934f2bd73da6a3b01"
};
// Published Windows companion fingerprints, newest first. An upgraded
// 0.6.0 installation may itself have a Reader backup beside it.
const releases = {
  "0.6.0": {
    "install.mjs":"2a233006b2deb663ef1c8a74525ea82ae66becf3f546c6a1c7d30dd08d72a22d",
    "node.exe":beta["node.exe"],
    "dist/native.js":"a67fcebd7efa1adaf7ed0dd8e4114e4ac38eb25888195c598e0031762f573ef8",
    "dist/store-server.js":"1cdbcb71565a988c75b823a17b27a7e805adc04433001ae4384020f8ed1f6297",
    "package.json":"2025cae88b5b925b557bbc52ae20806781babb6907d9dffd03d9781c1bab759e"
  },
  "0.5.0-beta.1":beta
};
function matches(path, expected) {
  return stat(path)?.isDirectory() && stat(join(path,"dist"))?.isDirectory() &&
    Object.entries(expected).every(([name,digest])=>{
      const file = join(path,name);
      return stat(file)?.isFile() && hash(readFileSync(file)) === digest;
    });
}

function documents(target) {
  const venv = join(target,".venv");
  if (stat(venv) && !stat(venv).isDirectory()) throw Error("Unsafe document environment.");
  const python = join(venv,"Scripts/python.exe");
  const pip = (program,args) => {
    const r = spawnSync(program,args,{stdio:"inherit",cwd:target,windowsHide:true});
    if (r.error || r.status !== 0) throw Error("Document setup requires Python 3.13 and internet access. See docs/documents.md.");
  };
  if (!stat(venv)) pip("py.exe",["-3.13","-I","-m","venv",venv]);
  if (!stat(python)?.isFile()) throw Error("Check the existing document environment.");
  pip(python,["-I","-m","pip","install","--only-binary=:all:","-r",join(target,"scripts","requirements.txt")]);
  console.log("Document support installed. Restart Codex.");
}

// Keep the native launcher path stable. Windows will refuse a directory
// rename if an active process holds a conflicting handle.
export function stageInstall(source,target,command,runChild,allowUpgrade,known=releases) {
  const versions = Object.keys(known);
  const backup = versions.find(version => stat(target + "." + version));
  const expected = Object.fromEntries(Object.keys(beta).map(name=>[name,hash(readFileSync(join(source,name)))]));
  if (matches(target,expected)) {
    if (command === "rollback" && backup) {
      const previous = target + "." + backup;
      if (!matches(previous,known[backup]) || !allowUpgrade) throw Error("Check companion backup and Codex settings first.");
      const saved = target + ".0.6.1-" + randomUUID();
      renameSync(target,saved);
      try { renameSync(previous,target); }
      catch (error) { renameSync(saved,target); throw error; }
      console.log("Restored",backup,"Restart Thunderbird and Codex. Newer files kept at",saved);
      return;
    }
    return runChild();
  }
  const upgrade = !!stat(target);
  const version = upgrade && allowUpgrade && versions.find(v => matches(target,known[v]));
  if (command !== "setup" || (upgrade && !version) ||
      (backup && (!version || versions.indexOf(backup) <= versions.indexOf(version))))
    throw Error("Missing or different GZX Mail installation. Keeping existing files. See docs/store.md.");
  const previous = target + "." + version;
  const stage = target + "." + randomUUID();
  cpSync(source,stage,{recursive:true,force:false,errorOnExist:true,filter:path => {
    if (lstatSync(path).isSymbolicLink()) throw Error("Unexpected link in setup files.");
    return true;
  }});
  if (!matches(stage,expected)) throw Error("Package changed during setup.");
  if (upgrade) {
    renameSync(target,previous);
    console.log("Companion backup:",previous);
    if (stat(join(previous,".venv"))) console.log("Run documents.cmd again for optional document support.");
  }
  try {
    renameSync(stage,target);
    try { runChild(); }
    catch (error) { renameSync(target,stage); throw error; }
  } catch (error) {
    if (upgrade) renameSync(previous,target);
    throw error;
  }
}

async function run(command) {
  if (process.platform !== "win32" || !isAbsolute(process.env.LOCALAPPDATA ?? "") ||
      !["setup","rollback","documents"].includes(command)) throw Error("Run setup.cmd or rollback.cmd on Windows x64.");
  const target = join(realpathSync.native(process.env.LOCALAPPDATA),"GZX-Mail-Store");
  const config = join(process.env.CODEX_HOME || join(homedir(),".codex"),"config.toml");
  if (!isAbsolute(config)) throw Error("CODEX_HOME must be absolute.");
  const rollback = command === "rollback";
  if (source.toLowerCase() === target.toLowerCase()) {
    if (command === "documents") return documents(target);
    const host = await import("./dist/native.js");
    await configure(config,target,host,rollback);
    console.log(rollback ? "Registration removed. Revoke access in Thunderbird and close Thunderbird and Codex to stop active sessions before removing " + target :
      "Installed. Disable the old 0.4.2 add-on, choose access in GZX Mail settings and restart Codex.");
    return;
  }
  const {original,next} = change(config,target,rollback); // Stop before copying on conflicts.
  // A managed 0.6.0 entry may contain a commented 0.4.2 rollback block.
  // Preserve it across the upgrade and restore only the immediate predecessor.
  const managed = rollback || original === next;
  stageInstall(source,target,command,()=>{
    const result = spawnSync(join(target,"node.exe"),[join(target,"install.mjs"),command],{stdio:"inherit"});
    if (result.error) throw result.error;
    if (result.status !== 0) throw Error("GZX Mail setup did not complete.");
  },managed);
}

if (import.meta.main) {
  try { await run(process.argv[2]); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
