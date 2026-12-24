import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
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

function change(config, target, rollback) {
  const original = readConfig(config);
  const text = original ?? "";
  const block = ["", "", "# GZX Mail for Thunderbird (store)", "[mcp_servers.gzx_mail]",
    "command = " + JSON.stringify(join(target,"node.exe")),
    "args = " + JSON.stringify([join(target,"dist","store-server.js")]),
    "tool_timeout_sec = 210", "# End GZX Mail", ""].join("\r\n");
  const ours = text.endsWith(block);
  if (rollback && !ours) throw Error("No unchanged GZX Mail setup at the end of config.toml. Check manually.");
  const rest = ours ? text.slice(0,-block.length) : text;
  if (/gzx_mail|^\s*["']?mcp_servers["']?\s*(?:=|\.)|\\[uU][\da-fA-F]{4}/m.test(rest))
    throw Error("Possible existing GZX Mail or TOML conflict. Keeping your settings. See docs/store.md.");
  return {original, next: rollback ? rest : rest + block};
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

async function run(command) {
  if (process.platform !== "win32" || !isAbsolute(process.env.LOCALAPPDATA ?? "") ||
      !["setup","rollback"].includes(command)) throw Error("Run setup.cmd or rollback.cmd on Windows x64.");
  const target = join(realpathSync.native(process.env.LOCALAPPDATA),"GZX-Mail-Store");
  const config = join(process.env.CODEX_HOME || join(homedir(),".codex"),"config.toml");
  if (!isAbsolute(config)) throw Error("CODEX_HOME must be absolute.");
  const rollback = command === "rollback";
  if (source.toLowerCase() === target.toLowerCase()) {
    const host = await import("./dist/native.js");
    await configure(config,target,host,rollback);
    console.log(rollback ? "Registration removed. Revoke access in Thunderbird and close Thunderbird and Codex to stop active sessions before removing " + target :
      "Installed. Choose what to share in Thunderbird > GZX Mail options, then restart Codex.");
    return;
  }
  change(config,target,rollback); // Stop before copying on conflicts.
  if (!stat(target) && !rollback) {
    console.log("Installing GZX Mail to",target);
    const stage = target + "." + randomUUID();
    cpSync(source,stage,{recursive:true,force:false,errorOnExist:true,filter:path => {
      if (lstatSync(path).isSymbolicLink()) throw Error("Unexpected link in setup files.");
      return true;
    }});
    renameSync(stage,target);
  }
  if (!stat(target)?.isDirectory() || !stat(join(target,"dist"))?.isDirectory())
    throw Error("Missing or unsafe GZX Mail installation folder.");
  for (const name of ["install.mjs","node.exe","dist/native.js","dist/store-server.js"]) {
    const path = join(target,name);
    if (!stat(path)?.isFile() || !readFileSync(path).equals(readFileSync(join(source,name))))
      throw Error("Existing installation differs. Use the matching rollback.cmd first.");
  }
  const result = spawnSync(join(target,"node.exe"),[join(target,"install.mjs"),command],{stdio:"inherit"});
  if (result.error) throw result.error;
  process.exitCode = result.status ?? 1;
}

if (import.meta.main) {
  try { await run(process.argv[2]); }
  catch (error) { console.error(error.message); process.exitCode = 1; }
}
