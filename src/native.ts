import { randomBytes, randomUUID, createCipheriv, createDecipheriv } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { homedir, endianness } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { createConnection, createServer, type Socket } from "node:net";
import type { Readable } from "node:stream";

const windows = process.platform === "win32";
const nativeName = "io.github.gizex.gzx_mail";
const script = fileURLToPath(import.meta.url);
const home = join(homedir(), ".gzx-mail-native");
const session = join(home, "session.json");
const requestLimit = 1024 * 1024 - 1, responseLimit = 64 * 1024 * 1024;
const bad = () => new Error("Invalid native message");
const offline = () => new Error("Open Thunderbird and connect GZX Mail in add-on settings.");

function checkPrivate(path: string, directory = false) {
  const stat = lstatSync(path);
  if ((directory ? !stat.isDirectory() : !stat.isFile() || stat.size > 8192) ||
      (!windows && (stat.uid !== process.getuid?.() || (stat.mode & 0o077)))) {
    throw new Error("Unsafe native messaging path");
  }
}

function system(name: string, args: string[], env = process.env) {
  const result = spawnSync(join(process.env.SystemRoot!, "System32", name), args,
    {encoding:"utf8", windowsHide:true, env, timeout:15000, stdio:["ignore","pipe","pipe"]});
  if (result.status !== 0) throw new Error("Failed to secure or register the GZX Mail native host");
  return result.stdout.trim();
}

function prepare() {
  if (!existsSync(home)) mkdirSync(home, {mode:0o700});
  checkPrivate(home, true);
  if (windows) {
    const sid = system("whoami.exe", ["/user","/fo","csv","/nh"]).match(/S-1-(?:\d+-)+\d+/)?.[0];
    if (!sid) throw new Error("Cannot identify native host owner");
    system("icacls.exe", [home,"/inheritance:r","/grant:r","*" + sid + ":(OI)(CI)F"]);
  }
}

// Use the Unicode registry API. Paths are passed as data, never as shell source.
function registry(manifest: string, action: "install" | "remove" | "check") {
  const command = String.raw`
$ErrorActionPreference = "Stop"
$key = "Software\Mozilla\NativeMessagingHosts\io.github.gizex.gzx_mail"
$hive = [Microsoft.Win32.Registry]::CurrentUser
$entry = $hive.OpenSubKey($key)
if ($entry) {
  if ($entry.GetValue("") -ne $env:GZX_MANIFEST -or $entry.ValueCount -ne 1 -or $entry.SubKeyCount) {exit 2}
  $entry.Close()
  if ($env:GZX_ACTION -eq "remove") {$hive.DeleteSubKey($key)}
  "exists"
} elseif ($env:GZX_ACTION -eq "install") {
  $entry = $hive.CreateSubKey($key)
  $entry.SetValue("", $env:GZX_MANIFEST)
  $entry.Close()
  "created"
}`;
  return system("WindowsPowerShell\\v1.0\\powershell.exe", ["-NoProfile","-NonInteractive","-Command",command],
    {...process.env, GZX_MANIFEST:manifest, GZX_ACTION:action});
}

function registration() {
  const dir = windows ? home : join(homedir(), process.platform === "darwin"
    ? "Library/Application Support/Mozilla/NativeMessagingHosts" : ".mozilla/native-messaging-hosts");
  const manifest = join(dir, nativeName + ".json");
  const launcher = join(home, windows ? "host.bat" : "host");
  const paths = [process.execPath, script];
  if (paths.some(path => /[\r\n"]/.test(path))) throw bad();
  const command = windows
    ? "@echo off\r\nsetlocal DisableDelayedExpansion\r\nchcp 65001 >nul\r\n" +
      paths.map(p => '"' + p.replaceAll("%","%%") + '"').join(" ") + " --host\r\n"
    : "#!/bin/sh\nexec " + paths.map(p => "'" + p.replaceAll("'", "'\\''") + "'").join(" ") + " --host\n";
  const data = JSON.stringify({name:nativeName, description:"GZX Mail MCP", type:"stdio",
    path:launcher, allowed_extensions:["gzx-mail-store@gizex.github.io"]}, null, 2) + "\n";
  for (const [path, expected] of [[manifest,data],[launcher,command]]) {
    if (existsSync(path)) {
      checkPrivate(path);
      if (readFileSync(path,"utf8") !== expected) throw new Error("Refusing to replace a different native host");
    }
  }
  return {manifest,launcher,data,command};
}

export function registerNativeHost() {
  prepare();
  const {manifest,launcher,data,command} = registration();
  const prior = windows ? registry(manifest,"check") === "exists" : existsSync(manifest);
  mkdirSync(dirname(manifest), {recursive:true, mode:0o700});
  const created: string[] = [];
  try {
    for (const [path, content] of [[launcher,command],[manifest,data]]) {
      if (!existsSync(path)) {
        writeFileSync(path,content,{flag:"wx",mode:path === launcher ? 0o700 : 0o600});
        created.push(path);
      }
    }
    if (windows && !prior) registry(manifest,"install");
    return {manifest,launcher,created:!prior && created.length === 2};
  } catch (error) {
    for (const path of created.reverse()) unlinkSync(path);
    throw error;
  }
}

export function unregisterNativeHost() {
  if (!existsSync(home)) return;
  checkPrivate(home,true);
  const {manifest,launcher} = registration();
  if (windows) registry(manifest,"remove");
  for (const path of [manifest,launcher]) if (existsSync(path)) unlinkSync(path);
}

// Native Messaging uses a 32-bit native-endian length. No logs on stdout.
function frame(data: Buffer) {
  const header = Buffer.alloc(4);
  if (endianness() === "LE") header.writeUInt32LE(data.length);
  else header.writeUInt32BE(data.length);
  return Buffer.concat([header,data]);
}

async function* frames(stream: Readable, max: number) {
  let buf: Buffer = Buffer.alloc(4), pos = 0, header = true;
  for await (const chunk of stream) {
    let offset = 0;
    while (offset < chunk.length) {
      const length = chunk.copy(buf,pos,offset,offset + buf.length - pos);
      offset += length;
      pos += length;
      if (pos !== buf.length) continue;
      if (header) {
        const size = endianness() === "LE" ? buf.readUInt32LE() : buf.readUInt32BE();
        if (!size || size > max) throw bad();
        buf = Buffer.alloc(size);
      } else {
        yield buf;
        buf = Buffer.alloc(4);
      }
      header = !header;
      pos = 0;
    }
  }
  if (!header || pos !== 0) throw bad();
}

// One request per socket. A fresh host challenge binds both directions to
// this connection so recorded requests cannot be replayed on a new socket.
function seal(key: Buffer, context: Buffer, plain: Buffer) {
  const iv = randomBytes(12);
  const cipher = createCipheriv("aes-256-gcm",key,iv);
  cipher.setAAD(context);
  return frame(Buffer.concat([iv,cipher.update(plain),cipher.final(),cipher.getAuthTag()]));
}

function open(key: Buffer, context: Buffer, packet: Buffer) {
  if (packet.length <= 28) throw bad();
  const cipher = createDecipheriv("aes-256-gcm",key,packet.subarray(0,12));
  cipher.setAAD(context);
  cipher.setAuthTag(packet.subarray(-16));
  return Buffer.concat([cipher.update(packet.subarray(12,-16)),cipher.final()]);
}

function address(id: string) {
  if (!/^[a-f0-9]{24}$/.test(id)) throw bad();
  if (windows) return "\\\\.\\pipe\\gzx-mail-" + id;
  const path = join(home,id);
  if (Buffer.byteLength(path) >= 104) throw new Error("Native socket path too long");
  return path;
}

function readSession() {
  checkPrivate(home,true);
  checkPrivate(session);
  const info = JSON.parse(readFileSync(session,"utf8"));
  if (typeof info.key !== "string" || !/^[a-f0-9]{64}$/.test(info.key) || typeof info.id !== "string" ||
      !Number.isSafeInteger(info.pid) || info.pid < 1) throw bad();
  return {key:Buffer.from(info.key,"hex"), path:address(info.id), pid:info.pid};
}

export async function nativeRpc(method: string, params: unknown, timeoutMs = 150000): Promise<any> {
  if (method !== "tools/list" && method !== "tools/call") throw bad();
  const id = randomUUID();
  const bytes = Buffer.from(JSON.stringify({id,method,params:{...params as object,protocol:1}}));
  if (bytes.length > requestLimit) throw new Error("Native request too large");
  const {path,key} = readSessionOrOffline();
  const socket = createConnection(path);
  const timer = setTimeout(() => socket.destroy(offline()),timeoutMs);
  try {
    const incoming = frames(socket,responseLimit + 28);
    const challenge = (await incoming.next()).value;
    if (!challenge || challenge.length !== 32) throw bad();
    socket.write(seal(key,challenge,bytes));
    const result = (await incoming.next()).value;
    if (!result) throw offline();
    const reply = JSON.parse(open(key,Buffer.concat([challenge,Buffer.from([1])]),result).toString("utf8"));
    if (reply?.id !== id || reply.error || !reply.result) throw new Error("GZX Mail add-on refused the request");
    return reply.result;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code) throw offline();
    throw error;
  } finally {
    clearTimeout(timer);
    socket.destroy();
  }
}

function readSessionOrOffline() {
  try { return readSession(); } catch { throw offline(); }
}

async function runHost() {
  prepare();
  if (existsSync(session)) {
    const {pid} = readSession();
    try { process.kill(pid,0); throw new Error("Another Thunderbird profile is connected"); }
    catch (err) { if ((err as NodeJS.ErrnoException).code !== "ESRCH") throw err; }
    unlinkSync(session);
  }
  const id = randomBytes(12).toString("hex"), key = randomBytes(32);
  const pending = new Map<string,{socket:Socket,challenge:Buffer}>();
  async function accept(socket: Socket) {
    const challenge = randomBytes(32);
    socket.write(frame(challenge));
    const packet = (await frames(socket,requestLimit + 28).next()).value;
    if (!packet) throw bad();
    const data = open(key,challenge,packet);
    const request = JSON.parse(data.toString("utf8"));
    if (readSession().pid !== process.pid ||
        !["tools/list","tools/call"].includes(request.method) ||
        typeof request.id !== "string" || !/^[\da-f-]{36}$/.test(request.id) ||
        pending.has(request.id) || process.stdout.writableNeedDrain || socket.destroyed) throw bad();
    pending.set(request.id,{socket,challenge});
    socket.once("close",() => pending.delete(request.id));
    socket.setTimeout(155000);
    process.stdout.write(frame(data));
  }
  const server = createServer(socket => {
    socket.on("error",() => socket.destroy());
    socket.setTimeout(5000,() => socket.destroy());
    void accept(socket).catch(() => socket.destroy());
  });
  server.maxConnections = 16;
  await new Promise<void>((resolve,reject) => {
    server.once("error",reject);
    server.listen(address(id),resolve);
  });
  writeFileSync(session,JSON.stringify({id,key:key.toString("hex"),pid:process.pid}),{flag:"wx",mode:0o600});
  process.once("exit",() => {
    try { if (readSession().pid === process.pid) unlinkSync(session); } catch {}
  });
  process.stdout.write(frame(Buffer.from(JSON.stringify({type:"ready",protocol:1,full:true}))));
  for await (const data of frames(process.stdin,responseLimit)) {
    const reply = JSON.parse(data.toString("utf8"));
    const target = pending.get(reply?.id);
    if (!target) continue;
    if (readSession().pid !== process.pid) throw offline();
    pending.delete(reply.id);
    target.socket.end(seal(key,Buffer.concat([target.challenge,Buffer.from([1])]),data));
  }
}

if (process.argv[1] && resolve(process.argv[1]) === script && process.argv[2] === "--host") {
  runHost().then(() => process.exit(0),() => process.exit(1));
}

if (import.meta.main && process.argv[2] === "--register") registerNativeHost();
if (import.meta.main && process.argv[2] === "--unregister") unregisterNativeHost();

// Report only fixed labels. Never print session data, paths or server replies.
if (import.meta.main && process.argv[2] === "--status") {
  try {
    const {manifest,launcher} = registration();
    if (!existsSync(manifest) || !existsSync(launcher) ||
        (windows && registry(manifest,"check") !== "exists")) throw offline();
    console.log("Native host registered.");
    try {
      const access = await nativeRpc("tools/list",{},5000);
      if (typeof access.full !== "boolean" || !Array.isArray(access.tools)) throw bad();
      console.log(access.full ? "Connected: full profile." : "Connected: selected sources.");
      if (access.full) console.log("Changes:",access.write === true,"Sending:",access.send === true);
    } catch {
      console.error("Disconnected. Open Thunderbird, check GZX Mail access and click Reconnect.");
      process.exitCode = 2;
    }
  } catch {
    console.error("Native host missing or mismatched. Check the installation and run setup.cmd.");
    process.exitCode = 1;
  }
}
