import { createHash } from "node:crypto";
import { readFileSync, lstatSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { spawnSync } from "node:child_process";
import { gunzipSync } from "node:zlib";

export const addon = "gzx-mail@gizex.github.io";
export const release = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;
export const sha = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
const maxBytes = 16 * 1024 * 1024;
const github = "https://github.com/Gizex/gzx-mail-mcp/releases/";
const skill = "skills/gzx-mail/";
export const skillFiles = ["SKILL.md", "references/read.md", "scripts/read_mcp.py"];
export function packageFile(name: string) {
  return ["LICENSE", "extension/LICENSE", "README.md", "CHANGELOG.md", "package.json", "scripts/documents.py",
    "scripts/requirements.txt", ...skillFiles.map(f => skill + f)].includes(name) ||
    /^(?:dist\/[a-zA-Z0-9_-]+\.js|docs\/[a-zA-Z0-9_-]+\.md)$/.test(name);
}

async function download(url: string) {
  const res = await fetch(url, {signal: AbortSignal.timeout(30000)});
  if (!res.ok || !res.body || !res.url.startsWith("https://")) throw new Error("GitHub release unavailable.");
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    if ((size += chunk.byteLength) > maxBytes) throw new Error("Oversized release asset.");
    chunks.push(Buffer.from(chunk));
  }
  return Buffer.concat(chunks);
}

// Never extract archive paths, load package modules, or run lifecycle hooks.
const inspect = String.raw`
import base64, io, json, sys, tarfile, zipfile, stat
if sys.version_info < (3,11): raise ValueError()
def b64(data): return base64.b64encode(data).decode('ascii')
def unpack(data): return io.BytesIO(base64.b64decode(data))
args = json.load(sys.stdin)
def manifest(data):
    with zipfile.ZipFile(unpack(data)) as xpi:
        entries = xpi.infolist()
        names = [e.filename.lower() for e in entries]
        if len(names)>256 or len(names)!=len(set(names)) or sum(e.file_size for e in entries)>16777216:
            raise ValueError()
        for e in entries:
            if stat.S_ISLNK(e.external_attr >> 16) or e.filename.startswith('/') or '\\' in e.filename or ':' in e.filename or '..' in e.filename.split('/'):
                raise ValueError()
        for filename in ['mcp_server/api.js','mcp_server/schema.json','tool-access.js','background.js',
                         'options.html','options.js','httpd.sys.mjs','LICENSE','buildinfo.json','manifest.json']:
            if not xpi.getinfo(filename).file_size: raise ValueError()
        if xpi.testzip() is not None: raise ValueError()
        obj = json.loads(xpi.read('manifest.json'))
        for size, icon in obj.get("icons", {}).items():
            if not size.isdigit() or icon != "icons/"+size+".png" or not xpi.getinfo(icon).file_size: raise ValueError()
        api = obj['experiment_apis']['mcpServer']
        if api['schema']!='mcp_server/schema.json' or api['parent']['script']!='mcp_server/api.js': raise ValueError()
        if obj['background']['scripts']!=['background.js'] or obj['options_ui']['page']!='options.html': raise ValueError()
        if not json.loads(xpi.read(api['schema'])): raise ValueError()
        if json.loads(xpi.read('buildinfo.json'))['version'] != obj['version']: raise ValueError()
        return obj
result = dict(old=manifest(args['old']), new=manifest(args['new']), files=[])
with tarfile.open(fileobj=unpack(args['tar']),mode='r:') as tar:
    total = 0
    for f in tar:
        total += f.size
        if not f.isfile() or f.sparse or f.size<0 or total>16777216 or len(result['files'])>=256: raise ValueError()
        result['files'].append([f.name,b64(tar.extractfile(f).read())])
print(json.dumps(result))
`;

function inspectBundle(tgz: Buffer, xpi: Buffer, old: Buffer) {
  const input = JSON.stringify({tar: gunzipSync(tgz, {maxOutputLength: maxBytes}).toString("base64"),
    new: xpi.toString("base64"), old: old.toString("base64")});
  const result = spawnSync(process.platform === "win32" ? "python" : "python3",
    ["-I", "-S", "-B", "-c", inspect], {input, encoding:"utf8", maxBuffer: 2*maxBytes, timeout:30000});
  if (result.status !== 0) throw new Error("Cannot inspect package or XPI. Check archives and Python 3.11+.");
  const parsed = JSON.parse(result.stdout);
  const files = new Map<string, Buffer>();
  const names = new Set<string>();
  for (const [raw, bytes] of parsed.files) {
    const key = raw.slice("package/".length);
    if (!raw.startsWith("package/") || !packageFile(key) || names.has(key.toLowerCase()))
      throw new Error("Unexpected package path or duplicate file.");
    names.add(key.toLowerCase());
    files.set(key, Buffer.from(bytes, "base64"));
  }
  const modules = readdirSync(new URL("./", import.meta.url)).filter(f => f.endsWith(".js")).map(f => "dist/" + f);
  for (const name of [...modules, "dist/index.js", "dist/setup.js", "scripts/documents.py",
      "scripts/requirements.txt", "package.json", ...skillFiles.map(f=>skill+f)])
    if (!files.get(name)?.length) throw new Error("Incomplete release package: " + name);
  return {files, old:parsed.old, next:parsed.new};
}

export async function bundle(directory: string | undefined, requested: string | undefined,
    installed: string, old: Buffer) {
  const local = (name:string) => {
    const path = join(directory!, name);
    const info = lstatSync(path);
    if (!info.isFile() || info.size > maxBytes) throw new Error("Invalid local asset.");
    return readFileSync(path);
  };
  if (requested !== undefined && !release.test(requested)) throw new Error("Expected --version X.Y.Z");
  const prefix = github + (requested ? "download/v" + requested + "/" : "latest/download/");
  const checks = directory ? local("SHA256SUMS") : await download(prefix + "SHA256SUMS");
  const sums = new Map<string,string>();
  for (const line of checks.toString("utf8").trim().split(/\r?\n/)) {
    const pair = /^([a-f0-9]{64})  (gzx-mail(?:-mcp)?-[0-9.]+\.(?:tgz|xpi))$/.exec(line);
    if (!pair || sums.has(pair[2])) throw new Error("Invalid SHA256SUMS.");
    sums.set(pair[2],pair[1]);
  }
  const version = [...sums.keys()].find(k=>k.endsWith(".xpi"))?.slice(9,-4);
  if (sums.size !== 2 || !version || !release.test(version) || (requested && version !== requested))
    throw new Error("Invalid release version.");
  if (!release.test(installed)) throw new Error("Unexpected installed version.");
  const compare = (v:string) => v.split(".").reduce((n,part) => n*100000+Number(part),0);
  if (compare(version) <= compare(installed))
    throw new Error("No newer version. Use rollback to restore a backup.");
  async function asset(name: string) {
    const buf = directory ? local(name) : await download(github + "download/v" + version + "/" + name);
    if (sha(buf) !== sums.get(name)) throw new Error("Checksum mismatch: " + name);
    return buf;
  }
  const xpi = await asset("gzx-mail-" + version + ".xpi");
  const tgz = await asset("gzx-mail-mcp-" + version + ".tgz");
  const {files, old:previous, next} = inspectBundle(tgz,xpi,old);
  const gecko = next.browser_specific_settings?.gecko;
  if (previous.version !== installed || previous.browser_specific_settings?.gecko?.id !== addon ||
      next.version !== version || gecko?.id !== addon || gecko.strict_min_version !== "162.0" ||
      gecko.strict_max_version !== "162.*" || gecko.update_url)
    throw new Error("Incompatible installed or incoming XPI.");
  console.log("Verified SHA256SUMS", sha(checks), "MCP + XPI", installed, "->", version);
  return {files, xpi, version};
}
