#!/usr/bin/env node
import { existsSync, lstatSync, mkdirSync, readFileSync, renameSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { randomUUID } from "node:crypto";
import { closeSync, openSync, rmdirSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const usage = `gzx-mail-mcp setup [--profile PATH] [--client codex|cursor|claude|opencode] [--with-skill] [--apply] [--full] [--legacy-opencode]
gzx-mail-mcp setup --skill-only [--apply]
gzx-mail-mcp doctor [--profile PATH] [--client codex|cursor|claude|opencode]
gzx-mail-mcp update [--profile PATH] [--bundle DIR | --version X.Y.Z] [--with-skill] [--apply]
gzx-mail-mcp rollback --backup DIR [--profile PATH] [--apply]`;
const version = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).version;
const entry = fileURLToPath(new URL("./index.js", import.meta.url));
const home = homedir();
const roaming = process.env.APPDATA || join(home, "AppData", "Roaming");
const config = process.env.XDG_CONFIG_HOME || join(home, ".config");
const mac = process.platform === "darwin";
const win = process.platform === "win32";
const paths = new Map([
  ["codex", join(process.env.CODEX_HOME || join(home, ".codex"), "config.toml")],
  ["cursor", join(home, ".cursor", "mcp.json")],
  ["claude", join(win ? roaming : mac ? join(home, "Library", "Application Support") : config,
    "Claude", "claude_desktop_config.json")],
  ["opencode", join(config, "opencode", "opencode.json")]
]);

function fail(reason: string): never { throw new Error(reason); }

function profiles() {
  const roots = win ? [join(roaming, "Thunderbird")] : mac ? [join(home, "Library", "Thunderbird")] :
    [join(home, ".thunderbird"), join(home, "snap/thunderbird/common/.thunderbird"),
      join(home, ".var/app/org.mozilla.Thunderbird/.thunderbird")];
  const found = new Set<string>();
  for (const root of roots) {
    const file = join(root, "profiles.ini");
    if (!existsSync(file)) continue;
    for (const section of readFileSync(file, "utf8").replace(/^\uFEFF/, "").split(/(?=^\[)/m)) {
      if (!/^\[Profile\d+\]/i.test(section)) continue;
      const path = /^Path=(.+)$/mi.exec(section)?.[1].trim();
      if (path) found.add(resolve(root, path));
    }
  }
  return [...found];
}

function diagnose(profile: string) {
  console.log("Profile", JSON.stringify(profile));
  const compatibility = join(profile, "compatibility.ini");
  const tb = existsSync(compatibility) ?
    /^LastVersion=([\w.]+)/m.exec(readFileSync(compatibility, "utf8"))?.[1].split("_")[0] : undefined;
  console.log("Thunderbird (last used)", tb ?? "unknown", tb?.startsWith("162.") ? "supported" : "requires 162.x");
  const file = join(profile, "extensions.json");
  let addons: {id: string, version: string, active: boolean}[] = [];
  try {
    const data = JSON.parse(readFileSync(file, "utf8"));
    if (Array.isArray(data.addons)) addons = data.addons;
  } catch { console.log("Cannot read add-on metadata."); }
  for (const [id, name, expected] of [["gzx-mail@gizex.github.io", "GZX XPI", version], ["owl@beonex.com", "Owl", "1.6.2"]]) {
    const addon = addons.find(a => a?.id === id);
    const state = !addon ? "not detected" : addon.active ? "active" : "inactive";
    console.log(name, JSON.stringify(addon?.version ?? "?"), state,
      addon?.version === expected ? "match" : (name === "Owl" ? "tested for Exchange" : "required"), expected);
  }
  const connection = join(profile, "gzx-mail-mcp", "connection.json");
  console.log("Connection file", existsSync(connection) ? "present (offline check only)" : "missing");
  return connection;
}

function snippet(client: string, file: string, full: boolean, legacy: boolean) {
  const flag = full ? "1" : "0";
  const env = {GZX_CONNECTION_FILE: file, GZX_ALLOW_WRITE: flag, GZX_ALLOW_SEND: flag,
    ...(full ? {GZX_MODE: "full"} : {})};
  if (client === "codex") {
    return ["[mcp_servers.gzx_mail]", "command = " + JSON.stringify(process.execPath),
      "args = " + JSON.stringify([entry]), "tool_timeout_sec = 210", "", "[mcp_servers.gzx_mail.env]",
      ...Object.entries(env).map(([key, value]) => key + " = " + JSON.stringify(value))].join("\n") + "\n";
  }
  const local = {gzx_mail: {type: "local", command: [process.execPath, entry], environment: env}};
  return JSON.stringify(client === "opencode" ? {mcp: legacy ? local : {servers: local}} :
    {mcpServers: {gzx_mail: {command: process.execPath, args: [entry], env}}}, null, 2) + "\n";
}

function merge(client: string, original: string, addition: string) {
  if (client === "codex") {
    if (/gzx_mail|^\s*["']?mcp_servers["']?\s*=|\\[uU][\da-fA-F]{4}/m.test(original))
      fail("Possible TOML conflict. Merge the preview manually.");
    return original + "\n\n" + addition;
  }
  let data;
  try { data = JSON.parse(original); }
  catch { fail("Expected strict JSON. Merge the preview manually."); }
  // Refuse duplicate keys and lossy numeric conversions before reformatting.
  const tokens = (s: string) => s.match(/"(?:[^"\\]|\\.)*"|[^\s"{}[\],:]+/g)
    ?.map(token => token.startsWith('"') ? JSON.parse(token) : token);
  if (JSON.stringify(tokens(original)) !== JSON.stringify(tokens(JSON.stringify(data))))
    fail("JSON cannot be safely reformatted. Merge manually.");
  let patch = JSON.parse(addition);
  let target = data;
  while (true) {
    if (!target || typeof target !== "object" || Array.isArray(target)) fail("Expected a JSON object.");
    const key = Object.keys(patch)[0];
    if (client === "opencode" && target === data.mcp && Object.keys(target).length &&
        (key === "servers") !== Object.hasOwn(target, "servers")) fail("Check the OpenCode format and --legacy-opencode.");
    if (!Object.hasOwn(target, key)) {
      target[key] = patch[key];
      break;
    }
    if (key === "gzx_mail") fail("gzx_mail already exists. Merge manually.");
    patch = patch[key];
    target = target[key];
  }
  return JSON.stringify(data, null, 2) + "\n";
}

function install(client: string, path: string, addition: string) {
  const old = lstatSync(path, {throwIfNoEntry: false});
  if (old && (!old.isFile() || old.nlink !== 1)) fail("Expected a regular unlinked configuration file.");
  const original = old ? readFileSync(path, "utf8") : "";
  if (original.includes("\uFFFD")) fail("Check configuration encoding first.");
  const next = old ? merge(client, original, addition) : addition;
  mkdirSync(dirname(path), {recursive: true, mode: 0o700});
  const exclusive = {flag: "wx", mode: 0o600};
  if (!old) return writeFileSync(path, next, exclusive);
  const backup = path + "." + randomUUID() + ".bak";
  writeFileSync(backup, original, exclusive);
  console.log("Backup", backup);
  const tmp = backup + ".tmp";
  writeFileSync(tmp, next, exclusive);
  try {
    if (readFileSync(path, "utf8") !== original) fail("Configuration changed during setup.");
    renameSync(tmp, path);
  } catch (error) { unlinkSync(tmp); throw error; }
}

function withSkill(apply: boolean, configure: () => void) {
  const target = join(home, ".agents", "skills", "gzx-mail");
  console.log("Skill", target);
  if (lstatSync(target, {throwIfNoEntry: false})) {
    console.log("Skill path already exists. Leaving it unchanged.");
    return configure();
  }
  const files = ["references/read.md", "scripts/read_mcp.py", "SKILL.md"].map(name => ({
    path: join(target, name), data: readFileSync(new URL("../skills/gzx-mail/" + name, import.meta.url))
  }));
  if (!apply) return console.log("Preview only. Add --apply to write.");
  mkdirSync(dirname(target), {recursive: true, mode: 0o700});
  mkdirSync(target, {mode: 0o700});
  const undo = [() => rmdirSync(target)];
  try {
    for (const dir of ["references", "scripts"]) {
      const path = join(target, dir);
      mkdirSync(path, {mode: 0o700});
      undo.unshift(() => rmdirSync(path));
    }
    for (const {path, data} of files) {
      const fd = openSync(path, "wx", 0o600);
      let complete = false;
      undo.unshift(() => {
        if (!complete || readFileSync(path).equals(data)) unlinkSync(path);
      });
      try { writeFileSync(fd, data); complete = true; }
      finally { closeSync(fd); }
    }
    configure();
  } catch (error) {
    for (const rollback of undo) {
      try { rollback(); } catch { console.error("Check incomplete skill installation:", target); }
    }
    throw error;
  }
  console.log("Installed gzx-mail skill. Restart your agent to refresh skills.");
}

function setup() {
  const {values} = parseArgs({args: process.argv.slice(3), options: {
    profile: {type: "string"}, client: {type: "string"}, apply: {type: "boolean"},
    "with-skill": {type: "boolean"}, "skill-only": {type: "boolean"},
    full: {type: "boolean"}, "legacy-opencode": {type: "boolean"}, help: {type: "boolean"}
  }});
  if (values.help) return console.log(usage);
  const {client, profile, apply, full} = values;
  const legacy = values["legacy-opencode"];
  if (values["skill-only"]) {
    if (client !== undefined || profile !== undefined || full || legacy || values["with-skill"]) fail(usage);
    return withSkill(!!apply, () => {});
  }
  if (values["with-skill"] && !client) fail(usage);
  if ((client !== undefined && !paths.has(client)) || (!client && (apply || full)) ||
      (legacy && client !== "opencode")) fail(usage);
  console.log("GZX Mail MCP", version, "\nInstall only a reviewed privileged XPI via Thunderbird > Add-ons > gear > Install Add-on From File.");
  console.log("https://github.com/Gizex/gzx-mail-mcp/releases/tag/v" + version);
  const dirs = profile ? [resolve(profile)] : profiles();
  const connections = dirs.map(diagnose);
  if (dirs.length !== 1) {
    console.log("Select one Thunderbird profile with --profile PATH.");
    if (client) process.exitCode = 1;
    return;
  }
  if (!client) return console.log(usage);
  if (!statSync(dirs[0]).isDirectory()) fail("Invalid profile directory.");
  const path = paths.get(client)!;
  const addition = snippet(client, connections[0], !!full, !!legacy);
  console.log("Target", path, "\n" + addition);
  if (!apply && !values["with-skill"]) return console.log("Preview only. Add --apply to write.");
  if (apply && client === "opencode" && (existsSync(path + "c") || process.env.OPENCODE_CONFIG))
    fail("Custom or JSONC OpenCode config found. Merge manually.");
  const configure = () => { if (apply) install(client, path, addition); };
  if (values["with-skill"]) withSkill(!!apply, configure);
  else configure();
  if (!apply) return;
  console.log("Installed. Start Thunderbird and restart the MCP client.");
}

async function maintain(command: string) {
  const {values} = parseArgs({args: process.argv.slice(3), options: {
    profile: {type: "string"}, help: {type: "boolean"},
    client: {type: "string"}, backup: {type: "string"}, apply: {type: "boolean"},
    bundle: {type: "string"}, version: {type: "string"}, "with-skill": {type: "boolean"}
  }});
  if (values.help) return console.log(usage);
  const options = command === "doctor" ? ["client"] : command === "rollback" ?
    ["backup","apply"] : ["bundle","version","apply","with-skill"];
  if (Object.keys(values).some(k => k !== "profile" && !options.includes(k))) fail(usage);
  const dirs = values.profile ? [resolve(values.profile)] : profiles();
  if (dirs.length !== 1 || !statSync(dirs[0]).isDirectory()) fail("Select one Thunderbird profile with --profile PATH.");
  const profile = dirs[0];
  console.log("GZX Mail MCP", version, "Node", process.versions.node);
  if (command === "doctor") {
    const client = values.client ?? "codex";
    const path = paths.get(client);
    if (!path) fail(usage);
    const {doctor} = await import("./doctor.js");
    await doctor(diagnose(profile), client, path, entry);
  } else {
    const {upgrade, rollback} = await import("./upgrade.js");
    if (command === "rollback") {
      if (!values.backup) fail(usage);
      rollback(profile, resolve(values.backup), !!values.apply);
    } else {
      if (values.bundle !== undefined && values.version !== undefined) fail(usage);
      await upgrade(profile, values.bundle, values.version,
        !!values["with-skill"], !!values.apply);
    }
  }
}

if (process.argv.length === 2) await import("./index.js");
else if (process.argv[2] === "--help") console.log(usage);
else {
  try {
    const command = process.argv[2];
    if (command === "setup") setup();
    else if (["doctor", "update", "rollback"].includes(command)) await maintain(command);
    else fail(usage);
  } catch (error) {
    console.error(error instanceof Error ? error.message : "Setup failed.");
    process.exitCode = 1;
  }
}
