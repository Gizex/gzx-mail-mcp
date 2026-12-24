import { mkdirSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join, relative, resolve } from "node:path";
import { Script } from "node:vm";
import { crc32 } from "node:zlib";

// Classic ZIP, stored entries, fixed 1980-01-01 date, ASCII paths and no host metadata.
// Avoid differing compressor versions in release and reviewer environments.
export function archive(entries) {
  const files = [], central = [];
  let offset = 0, directorySize = 0;
  for (const name of [...entries.keys()].sort()) {
    const data = entries.get(name);
    const path = Buffer.from(name, "ascii");
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(33, 12);
    local.writeUInt32LE(crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(path.length, 26);
    const header = Buffer.alloc(46);
    header.writeUInt32LE(0x02014b50);
    header.writeUInt16LE(20, 4);
    local.copy(header, 6, 4);
    header.writeUInt32LE(offset, 42);
    files.push(local, path, data);
    central.push(header, path);
    offset += local.length + path.length + data.length;
    directorySize += header.length + path.length;
  }
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(entries.size, 8);
  end.writeUInt16LE(entries.size, 10);
  end.writeUInt32LE(directorySize, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, ...central, end]);
}

const text = file => readFileSync(file, "utf8").replace(/\r\n?/g, "\n");
const json = value => Buffer.from(JSON.stringify(value, null, 2) + "\n");

// Capture only the exact sources used by this build, including nested API fragments.
export function build(root, source = true) {
  const { version } = JSON.parse(text(join(root, "package.json")));
  if (!/^\d+\.\d+\.\d+$/.test(version)) throw Error("Invalid package version");
  const extension = realpathSync(join(root, "extension"));
  const inputs = new Map();
  function read(name) {
    if (!/^[\w./-]+$/.test(name) || name.split("/").some(p => !p || p === "." || p === ".."))
      throw Error("Invalid extension path: " + name);
    const file = join(extension, name);
    if (relative(extension, realpathSync(file)) !== relative(extension, file))
      throw Error("Unexpected source link: " + name);
    const data = name.endsWith(".png") ? readFileSync(file) : Buffer.from(text(file));
    inputs.set("extension/" + name, data);
    return data;
  }
  function expand(name, stack = []) {
    if (stack.includes(name)) throw Error("Circular include: " + name);
    return read(name).toString().replace(/^\/\/ @include ([\w./-]+)$/gm,
      (_, part) => expand(part, [...stack, name]));
  }
  const manifest = JSON.parse(read("manifest.json").toString());
  if ("update_url" in manifest.browser_specific_settings.gecko) throw Error("Unexpected update URL");
  manifest.version = version;
  const api = expand("mcp_server/api.js");
  new Script(api, { filename: "mcp_server/api.js" }); // Syntax check only.
  const files = new Map([
    ["manifest.json", json(manifest)], ["buildinfo.json", json({version})],
    ["mcp_server/api.js", Buffer.from(api)]
  ]);
  for (const name of ["mcp_server/schema.json", "tool-access.js", "background.js",
    "options.html", "options.js", "httpd.sys.mjs", "LICENSE"]) files.set(name, read(name));
  for (const [size, name] of Object.entries(manifest.icons ?? {})) {
    if (name !== "icons/" + size + ".png" || !/^\d+$/.test(size)) throw Error("Invalid icon path");
    const icon = read(name);
    if (icon.subarray(0, 8).toString("hex") !== "89504e470d0a1a0a" ||
        icon.readUInt32BE(16) !== Number(size) || icon.readUInt32BE(20) !== Number(size))
      throw Error("Invalid PNG or dimensions: " + name);
    files.set(name, icon);
  }
  const name = "gzx-mail-" + version;
  const result = { name, xpi: archive(files) };
  if (source) {
    const pkg = {name: "gzx-mail-extension", version};
    inputs.set("package.json", json({...pkg, private: true, scripts: {build: "node scripts/package.mjs --xpi-only"}}));
    inputs.set("package-lock.json", json({...pkg, lockfileVersion: 3, requires: true, packages: {"": pkg}}));
    inputs.set("scripts/package.mjs", Buffer.from(text(import.meta.filename)));
    inputs.set("README.md", Buffer.from([
      "# GZX Mail MCP for Thunderbird " + version, "",
      "Build environment: Node.js 22.18.0 and npm 10.9.3.", "",
      "Extract the archive. In the directory containing package.json, run", "",
      "    npm ci", "    npm run build", "",
      "Output: dist/" + name + ".xpi. This build has no npm dependencies.",
      "The script expands local Experiment fragments and stamps the add-on version.",
      "The Mozilla HTTP server module includes local patches marked in its source.",
      "This archive contains the Thunderbird add-on sources only.", ""
    ].join("\n")));
    result.source = archive(inputs);
  }
  return result;
}

if (process.argv[1] && resolve(process.argv[1]) === import.meta.filename) {
  const root = resolve(import.meta.dirname, "..");
  const result = build(root, !process.argv.includes("--xpi-only"));
  mkdirSync(join(root, "dist"), {recursive: true});
  for (const [suffix, data] of [[".xpi", result.xpi], ["-source.zip", result.source]]) {
    if (!data) continue;
    const path = join("dist", result.name + suffix);
    writeFileSync(join(root, path), data);
    console.log(path);
  }
}
