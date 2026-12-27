import { test } from "node:test";
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { configure, stageInstall } from "../scripts/store-install.mjs";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"store setup-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  const config = join(dir,"config.toml");
  const host = {
    active: false,
    registerNativeHost() {
      const created = !this.active;
      this.active = true;
      return {created};
    },
    unregisterNativeHost() { this.active = false; }
  };
  return {dir,config,host,setup: (undo=false) => configure(config,dir,host,undo)};
}

test("Codex setup preserves existing settings, backs up and rolls back only its own entry",async t => {
  const {dir,config,host,setup} = fixture(t);
  const old = '[mcp_servers.other]\ncommand = "other"\n';
  writeFileSync(config,old);
  await setup();
  const installed = readFileSync(config,"utf8");
  assert.ok(host.active && installed.startsWith(old));
  assert.ok(installed.includes("store-server.js"));
  await setup();
  assert.equal(readFileSync(config,"utf8"),installed);
  const backup = readdirSync(dir).filter(file => file.endsWith(".bak"));
  assert.equal(backup.length,1);
  assert.equal(readFileSync(join(dir,backup[0]),"utf8"),old);
  writeFileSync(config,installed + "# changed\n");
  await assert.rejects(setup(true),/No unchanged/);
  assert.equal(host.active,true);
  writeFileSync(config,installed);
  await setup(true);
  assert.equal(host.active,false);
  assert.equal(readFileSync(config,"utf8"),old);
});

test("refuse legacy and ambiguous entries before registering",async t => {
  const {config,host,setup} = fixture(t);
  for (const old of ['[mcp_servers.gzx_mail]\ncommand="legacy"','mcp_servers = {}','mcp_servers.other = {}']) {
    writeFileSync(config,old);
    await assert.rejects(setup(),/conflict/);
    assert.equal(host.active,false);
    assert.equal(readFileSync(config,"utf8"),old);
  }
});

test("concurrent config edit aborts registration without overwriting the edit",async t => {
  const {config,host,setup} = fixture(t);
  host.registerNativeHost = () => {
    host.active = true;
    writeFileSync(config,"# concurrent edit");
    return {created:true};
  };
  await assert.rejects(setup(),/EEXIST/);
  assert.equal(host.active,false);
  assert.equal(readFileSync(config,"utf8"),"# concurrent edit");
});

test("a matching store block can move before a new table and still roll back",async t => {
  const {setup,config} = fixture(t);
  const suffix = '[mcp_servers.other]\ncommand = "other"\n';
  await setup();
  const installed = readFileSync(config,"utf8") + suffix;
  writeFileSync(config,installed);
  await setup();
  assert.equal(readFileSync(config,"utf8"),installed);
  await setup(true);
  assert.equal(readFileSync(config,"utf8"),suffix);
});

test("stage validates existing files and does not replace a custom installation", t => {
  const {dir} = fixture(t);
  const source = join(dir,"проверка GZX"), target = join(dir,"GZX Mail");
  mkdirSync(join(source,"dist"),{recursive:true});
  for (const file of ["install.mjs","node.exe","dist/native.js","dist/store-server.js","package.json"])
    writeFileSync(join(source,file),"fixture");
  let runs = 0;
  const install = () => stageInstall(source,target,"setup",()=>{runs++;},true);
  install();
  install();
  const entry = join(target,"dist","native.js");
  writeFileSync(entry,"custom");
  assert.throws(install,/different/);
  assert.equal(readFileSync(entry,"utf8"),"custom");
  assert.equal(runs,2);
});

test("upgrade and rollback preserve older Reader backup and restore a failed setup", t => {
  const {dir} = fixture(t);
  const source = join(dir,"app"), target = join(dir,"companion");
  const previous = target + ".0.6.0", reader = target + ".0.5.0-beta.1";
  function populate(path,version) {
    mkdirSync(join(path,"dist"),{recursive:true});
    const digests = {};
    for (const name of ["install.mjs","node.exe","dist/native.js","dist/store-server.js","package.json"]) {
      writeFileSync(join(path,name),version);
      digests[name] = createHash("sha256").update(version).digest("hex");
    }
    return digests;
  }
  const known = {"0.6.0":populate(target,"stable"),"0.5.0-beta.1":populate(reader,"reader")};
  populate(source,"latest");
  const version = path => readFileSync(join(path,"install.mjs"),"utf8");
  const run = (cmd,cb,managed=true) => stageInstall(source,target,cmd,cb,managed,known);
  assert.throws(()=>run("setup",assert.fail,false),/different/);
  assert.throws(()=>run("setup",()=>{throw Error("child failure");}),/child failure/);
  assert.equal(version(target),"stable");
  run("setup",()=>assert.equal(version(target),"latest"));
  assert.equal(version(previous),"stable");
  run("setup",()=>assert.equal(version(target),"latest"));
  assert.throws(()=>run("rollback",assert.fail,false),/backup/);
  writeFileSync(join(previous,"install.mjs"),"custom");
  assert.throws(()=>run("rollback",assert.fail),/backup/);
  assert.equal(version(target),"latest");
  writeFileSync(join(previous,"install.mjs"),"stable");
  run("rollback",assert.fail);
  assert.equal(version(target),"stable");
  assert.equal(version(reader),"reader");
});
