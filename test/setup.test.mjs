import test from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, readdirSync, existsSync, rmSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { tmpdir } from "node:os";

test("no arguments starts stdio with no setup output", () => {
  const input = JSON.stringify({jsonrpc:"2.0", id:1, method:"initialize", params:{
    protocolVersion:"2025-06-18", capabilities:{}, clientInfo:{name:"offline", version:"1"}
  }}) + "\n";
  const result = spawnSync(process.execPath, ["dist/setup.js"], {input, encoding:"utf8", timeout:10000,
    env:{...process.env, GZX_CONNECTION_FILE:"", GZX_ALLOW_SEND:"0", GZX_ALLOW_WRITE:"0"}});
  assert.equal(result.status, 0);
  assert.equal(JSON.parse(result.stdout).result.serverInfo.name, "gzx-mail-mcp");
});

function fixture(t) {
  const home = mkdtempSync(join(tmpdir(), "gzx setup-"));
  t.after(() => rmSync(home, {recursive: true, force: true}));
  const env = {...process.env, HOME: home, USERPROFILE: home, APPDATA: home,
    XDG_CONFIG_HOME: home, CODEX_HOME: home, OPENCODE_CONFIG: ""};
  const root = join(home, process.platform === "win32" ? "Thunderbird" :
    process.platform === "darwin" ? "Library/Thunderbird" : ".thunderbird");
  const profile = join(root, "Profiles", "sample");
  mkdirSync(join(profile, "gzx-mail-mcp"), {recursive: true});
  writeFileSync(join(root, "profiles.ini"), "[Profile0]\r\nIsRelative=1\r\nPath=Profiles/sample\r\n");
  writeFileSync(join(profile, "compatibility.ini"), "[Compatibility]\nLastVersion=162.0_123/123");
  writeFileSync(join(profile, "extensions.json"), JSON.stringify({addons:[
    {id:"owl@beonex.com", version:"1.6.2", active:true},
    {id:"gzx-mail@gizex.github.io", version:"0.0.1", active:false}
  ]}));
  const connection = join(profile, "gzx-mail-mcp", "connection.json");
  writeFileSync(connection, '{"token":"private-fixture"}');
  function run(...args) {
    const result = spawnSync(process.execPath, ["dist/setup.js", "setup", ...args],
      {env, encoding:"utf8", timeout:10000});
    assert.ifError(result.error);
    assert.doesNotMatch(result.stdout + result.stderr, /private-fixture/);
    return result;
  }
  return {home, profile, root, connection, run};
}

test("combined setup previews, copies the bundled skill and leaves access read-only", t => {
  const {home, run} = fixture(t);
  const args = ["--client", "codex", "--with-skill"];
  const skill = join(home, ".agents/skills/gzx-mail");
  const config = join(home, "config.toml");
  const preview = run(...args);
  assert.equal(preview.status, 0);
  assert.ok(preview.stdout.includes(skill));
  assert.ok(!existsSync(skill) && !existsSync(config));
  const applied = run(...args, "--apply");
  assert.equal(applied.status, 0, applied.stderr);
  for (const f of ["SKILL.md", "references/read.md", "scripts/read_mcp.py"])
    assert.deepEqual(readFileSync(join(skill, f)), readFileSync(join("skills/gzx-mail", f)));
  assert.match(readFileSync(config, "utf8"), /GZX_ALLOW_SEND = "0"/);
});

test("skill-only works without profiles and preserves local edits", t => {
  const {home, root, run} = fixture(t);
  writeFileSync(join(root, "profiles.ini"), "");
  const file = join(home, ".agents/skills/gzx-mail/SKILL.md");
  assert.equal(run("--skill-only").status, 0);
  assert.ok(!existsSync(file));
  const args = ["--skill-only", "--apply"];
  assert.equal(run(...args, "--full").status, 1);
  assert.equal(run(...args).status, 0);
  writeFileSync(file, "custom");
  assert.equal(run(...args).status, 0);
  assert.equal(readFileSync(file, "utf8"), "custom");
  assert.ok(!existsSync(join(home, "config.toml")));
});

test("a config conflict rolls back only a new skill", t => {
  const {home, run} = fixture(t);
  const config = join(home, "config.toml");
  const skill = join(home, ".agents/skills/gzx-mail");
  writeFileSync(config, "[mcp_servers.gzx_mail]");
  const args = ["--client", "codex", "--with-skill", "--apply"];
  assert.equal(run(...args).status, 1);
  assert.ok(!existsSync(skill));
  mkdirSync(skill);
  writeFileSync(join(skill, "custom"), "keep");
  assert.equal(run(...args).status, 1);
  assert.equal(readFileSync(join(skill, "custom"), "utf8"), "keep");
  assert.equal(readFileSync(config, "utf8"), "[mcp_servers.gzx_mail]");
});

test("diagnostics and preview are offline, multiple profiles require explicit selection", t => {
  const {home, profile, root, run} = fixture(t);
  const preview = run("--client", "codex");
  assert.equal(preview.status, 0);
  assert.match(preview.stdout, /162\.0 supported/);
  assert.match(preview.stdout, /Owl "1.6.2" active/);
  assert.match(preview.stdout, /GZX XPI "0.0.1" inactive required/);
  assert.match(preview.stdout, /GZX_ALLOW_SEND = "0"/);
  const path = join(home, "config.toml");
  assert.ok(!existsSync(path));
  writeFileSync(join(root, "profiles.ini"), "[Profile0]\nPath=Profiles/sample\n[Profile1]\nPath=other\n");
  const args = ["--client", "codex", "--apply"];
  assert.equal(run(...args).status, 1);
  assert.ok(!existsSync(path));
  writeFileSync(path, "# preserved\n");
  assert.equal(run(...args, "--profile", profile, "--full").status, 0);
  const text = readFileSync(path, "utf8");
  assert.match(text, /^# preserved/);
  assert.match(text, /GZX_ALLOW_SEND = "1"/);
  assert.match(text, /GZX_MODE = "full"/);
  assert.equal(run(...args, "--profile", profile).status, 1);
  assert.equal(readFileSync(path, "utf8"), text);
});

for (const [client, relative] of [["cursor", ".cursor/mcp.json"], ["opencode", "opencode/opencode.json"],
  ["claude", (process.platform === "darwin" ? "Library/Application Support/" : "") + "Claude/claude_desktop_config.json"]]) {
  test(client + " preserves other settings and backs up before merging", t => {
    const {home, connection, run} = fixture(t);
    const path = join(home, relative);
    const dir = resolve(path, "..");
    mkdirSync(dir, {recursive:true});
    const old = '{"existing":"private-fixture"}';
    writeFileSync(path, old);
    const args = ["--client", client, "--apply"];
    const result = run(...args);
    assert.equal(result.status, 0, result.stderr);
    const saved = readFileSync(path, "utf8");
    const data = JSON.parse(saved);
    assert.equal(data.existing, "private-fixture");
    const entry = (data.mcpServers ?? data.mcp.servers).gzx_mail;
    const env = entry.env ?? entry.environment;
    assert.deepEqual(env, {GZX_ALLOW_WRITE:"0", GZX_ALLOW_SEND:"0", GZX_CONNECTION_FILE:connection});
    assert.equal(run(...args).status, 1);
    assert.equal(readFileSync(path, "utf8"), saved);
    const backups = readdirSync(dir).filter(name => name.endsWith(".bak"));
    assert.equal(backups.length, 1);
    assert.equal(readFileSync(join(dir, backups[0]), "utf8"), old);
  });
}

test("refuses malformed JSON, duplicate keys, wrong shape and implicit OpenCode migrations", t => {
  const {home, run} = fixture(t);
  const path = join(home, "opencode", "opencode.json");
  mkdirSync(join(home, "opencode"));
  const args = ["--client", "opencode", "--apply"];
  for (const text of ['{"a":"private-fixture",', '{"a":1,"a":2}', '{"mcp":[]}', '{"mcp":{"other":{}}}']) {
    writeFileSync(path, text);
    assert.equal(run(...args).status, 1);
    assert.equal(readFileSync(path, "utf8"), text);
  }
  assert.equal(run(...args, "--legacy-opencode").status, 0);
  assert.equal(JSON.parse(readFileSync(path, "utf8")).mcp.gzx_mail.type, "local");
});
