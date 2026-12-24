import { test } from "node:test";
import assert from "node:assert/strict";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { configure } from "../scripts/store-install.mjs";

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
