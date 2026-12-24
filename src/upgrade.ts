import { lstatSync, readFileSync, writeFileSync, mkdirSync, renameSync, unlinkSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";
import { basename, dirname, join, resolve } from "node:path";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { isDeepStrictEqual } from "node:util";
import { addon, bundle, packageFile, sha, skillFiles } from "./upgrade-bundle.js";

const root = fileURLToPath(new URL("..", import.meta.url));
const skill = join(homedir(), ".agents", "skills", "gzx-mail");
const backups = join(homedir(), ".gzx-mail-mcp", "backups");
const xpi = "extensions/" + addon + ".xpi";
const exclusive = {mode:0o600, flag:"wx"};

function checkInstalled() {
  if (basename(root) !== "gzx-mail-mcp" || basename(dirname(root)) !== "node_modules")
    throw new Error("Update the installed node_modules/gzx-mail-mcp, not a source checkout.");
}

function closed() {
  const win = process.platform === "win32";
  const check = win ? spawnSync(join(process.env.SystemRoot || "C:\\Windows","System32","tasklist.exe"),
    ["/FO","CSV","/NH"],{encoding:"utf8",timeout:10000}) :
    spawnSync("/bin/ps", ["-A", "-o", "comm="], {encoding:"utf8",timeout:10000});
  if (check.status !== 0 || !check.stdout.trim() ||
      /(?:^|["/\\\s])thunderbird(?:-bin|-esr)?(?:\.exe)?(?:["\s]|$)/im.test(check.stdout))
    throw new Error("Close Thunderbird first. Cannot verify it is stopped.");
}

function target(profile:string, key:string) {
  let base, name;
  if (key === xpi) { base = profile; name = key; }
  else if (key.startsWith("skill/") && skillFiles.includes(key.slice(6))) {
    base = skill; name = key.slice(6);
  } else if (key.startsWith("package/") && packageFile(key.slice(8))) {
    base = root; name = key.slice(8);
  } else throw new Error("Unexpected update target.");
  let dir = resolve(base);
  for (const component of ["", ...name.split("/").slice(0,-1)]) {
    dir = join(dir, component);
    if (!lstatSync(dir).isDirectory()) throw new Error("Unexpected directory or symlink in update target.");
  }
  return join(base, name);
}

function read(path:string) {
  const stat = lstatSync(path, {throwIfNoEntry:false});
  if (!stat) return null;
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > 16*1024*1024) throw new Error("Expected a regular unlinked file.");
  return readFileSync(path);
}

type Change = {key:string, before:Buffer|null, after:Buffer|null};
const hash = (data:Buffer|null) => data === null ? null : sha(data);
function replace(profile:string, {key,before,after}:Change) {
  const path = target(profile,key);
  if (hash(read(path)) !== hash(before)) throw new Error("Files changed during update. Check " + key);
  if (after === null) return unlinkSync(path);
  const mode = before === null ? 0o600 : lstatSync(path).mode & 0o777;
  const temp = path + "." + randomUUID() + ".tmp";
  try {
    writeFileSync(temp, after, {flag:"wx",mode});
    renameSync(temp,path);
  } finally {
    if (lstatSync(temp,{throwIfNoEntry:false})) unlinkSync(temp);
  }
}

function commit(profile:string, changes:Change[]) {
  closed();
  const done: Change[] = [];
  try {
    for (const change of changes) {
      replace(profile, change);
      done.push(change);
    }
  } catch (error) {
    for (const {key, before, after} of done.reverse()) {
      try { replace(profile, {key,before:after,after:before}); }
      catch { console.error("Automatic recovery incomplete for", key, "use the backup before restarting."); }
    }
    throw error;
  }
}

export async function upgrade(profile:string, directory:string|undefined, version:string|undefined,
    includeSkill:boolean, apply:boolean) {
  checkInstalled();
  profile = realpathSync(profile);
  const compatibility = readFileSync(join(profile,"compatibility.ini"),"utf8");
  if (!/^LastVersion=162\./m.test(compatibility)) throw new Error("Expected Thunderbird 162.x profile.");
  const metadata = JSON.parse(readFileSync(join(profile,"extensions.json"),"utf8"));
  const owl = metadata.addons.find((a:{id:string}) => a.id === "owl@beonex.com");
  if (owl?.active && owl.version !== "1.6.2") throw new Error("Unverified Owl version. Review compatibility first.");
  if (apply) closed();
  const installed = JSON.parse(readFileSync(join(root,"package.json"),"utf8"));
  const old = read(target(profile,xpi));
  if (!old) throw new Error("Missing installed XPI.");
  const incoming = await bundle(directory, version, installed.version, old);
  const pkg = JSON.parse(incoming.files.get("package.json")!.toString("utf8"));
  if (pkg.name !== "gzx-mail-mcp" || installed.name !== pkg.name || pkg.version !== incoming.version ||
      pkg.type !== "module" || !isDeepStrictEqual(pkg.bin,installed.bin) ||
      ["dependencies","optionalDependencies","peerDependencies","engines","scripts","imports","exports"]
        .some(key=> !isDeepStrictEqual(pkg[key],installed[key])))
    throw new Error("Package or dependencies changed. Use a fresh installation.");
  const changes:Change[] = [];
  function plan(key:string, after:Buffer) {
    const before = read(target(profile,key));
    if (!before?.equals(after)) changes.push({key,before,after});
  }
  if (includeSkill) {
    for (const f of skillFiles) {
      const key = "skills/gzx-mail/" + f;
      const previous = read(target(profile,"package/"+key));
      const current = read(target(profile,"skill/"+f));
      const clean = (b:Buffer|null) => b?.toString("utf8").replaceAll("\r\n","\n");
      if (!previous || clean(previous) !== clean(current)) throw new Error("Missing or customized skill. Omit --with-skill.");
      plan("skill/"+f,incoming.files.get(key)!);
    }
  }
  for (const [key,data] of incoming.files) plan("package/"+key,data);
  plan(xpi,incoming.xpi);
  console.log("Changed files", changes.length, "shared skill", includeSkill ? "included" : "untouched");
  if (!apply) return console.log("Preview only. Close Thunderbird and all MCP clients, then repeat with --apply.");
  mkdirSync(backups,{recursive:true,mode:0o700});
  const backup = join(backups,randomUUID());
  mkdirSync(backup,{mode:0o700});
  const items = changes.map(({key,before,after}, i) => {
    if (before !== null) writeFileSync(join(backup,String(i)),before,exclusive);
    return {key,before:hash(before),after:hash(after)};
  });
  writeFileSync(join(backup,"rollback.json"),JSON.stringify({profile,root,items}),exclusive);
  console.log("Backup", backup);
  commit(profile,changes);
  console.log("Updated. Start Thunderbird, run doctor and restart MCP clients.");
}

export function rollback(profile:string, backup:string, apply:boolean) {
  checkInstalled();
  profile = realpathSync(profile);
  if (dirname(backup) !== backups || !lstatSync(backup).isDirectory())
    throw new Error("Expected a local GZX backup directory.");
  const manifest = JSON.parse(read(join(backup,"rollback.json"))!.toString("utf8"));
  if (manifest.root !== root || manifest.profile !== profile || !Array.isArray(manifest.items) ||
      manifest.items.length > 260) throw new Error("Backup does not match this installation.");
  const changes:Change[] = [];
  for (const [i,item] of manifest.items.entries()) {
    const key = item.key;
    const before = read(target(profile,key));
    const after = item.before === null ? null : read(join(backup,String(i)));
    if (hash(after) !== item.before) throw new Error("Backup checksum mismatch.");
    if (hash(before) === item.before) continue;
    if (hash(before) !== item.after) throw new Error("Local changes detected. Restore manually.");
    changes.push({key,before,after});
  }
  console.log("Files to restore", changes.length);
  if (!apply) return console.log("Preview only. Close Thunderbird and all MCP clients, then repeat with --apply.");
  commit(profile,changes);
  console.log("Rollback complete. Start Thunderbird, run doctor and restart MCP clients.");
}
