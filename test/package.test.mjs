import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import test from "node:test";
import { crc32 } from "node:zlib";
import { build } from "../scripts/package.mjs";

// Read our own stored ZIP entries, checking the independent central directory.
function unpack(buffer) {
  const end = buffer.length - 22;
  assert.equal(buffer.readUInt32LE(end), 0x06054b50);
  let pos = buffer.readUInt32LE(end + 16);
  const files = new Map();
  for (let i = 0; i < buffer.readUInt16LE(end + 10); i++) {
    assert.equal(buffer.readUInt32LE(pos), 0x02014b50);
    const offset = buffer.readUInt32LE(pos + 42);
    const length = buffer.readUInt16LE(pos + 28);
    const name = buffer.toString("ascii", pos + 46, pos + 46 + length);
    assert.match(name, /^[\w./-]+$/);
    assert.ok(!name.startsWith("/") && !name.includes("..") && !files.has(name));
    assert.equal(buffer.readUInt32LE(offset), 0x04034b50);
    const start = offset + 30 + length;
    assert.equal(buffer.toString("ascii", offset + 30, start), name);
    const data = buffer.subarray(start, start + buffer.readUInt32LE(pos + 24));
    assert.equal(crc32(data), buffer.readUInt32LE(pos + 16));
    files.set(name, data);
    pos += 46 + length;
  }
  assert.equal(pos, end);
  return files;
}

test("reviewer sources rebuild identical XPI offline with all binary icons intact", t => {
  const {name, xpi, source} = build(process.cwd());
  const files = unpack(xpi);
  const inputs = unpack(source);
  const manifest = JSON.parse(files.get("manifest.json"));
  assert.equal(manifest.version, JSON.parse(readFileSync("package.json")).version);
  assert.doesNotMatch(files.get("mcp_server/api.js").toString(), /^\/\/ @include /m);
  for (const icon of Object.values(manifest.icons)) {
    assert.deepEqual(files.get(icon), readFileSync(join("extension", icon)));
  }
  assert.ok(inputs.has("README.md") && inputs.has("package-lock.json"));
  const cwd = mkdtempSync(join(tmpdir(), "gzx-source-"));
  t.after(() => rmSync(cwd, {recursive:true, force:true}));
  for (const [path, data] of inputs) {
    assert.match(path, /^(extension\/|scripts\/package\.mjs$|README\.md$|package(-lock)?\.json$)/);
    const file = join(cwd, path);
    mkdirSync(dirname(file), {recursive:true});
    writeFileSync(file, data);
  }
  const options = {cwd, env: {...process.env, npm_config_offline:"true", npm_config_audit:"false"}};
  if (process.env.npm_execpath) {
    execFileSync(process.execPath, [process.env.npm_execpath, "ci"], options);
    execFileSync(process.execPath, [process.env.npm_execpath, "run", "build"], options);
  } else {
    execFileSync(process.execPath, ["scripts/package.mjs", "--xpi-only"], options);
  }
  assert.deepEqual(readFileSync(join(cwd, "dist", name + ".xpi")), xpi);
});
