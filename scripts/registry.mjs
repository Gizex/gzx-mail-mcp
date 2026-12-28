import { createHash } from "node:crypto";
import { readFileSync, writeFileSync } from "node:fs";
import { unzipSync, strFromU8 } from "fflate";

const { version } = JSON.parse(readFileSync("package.json", "utf8"));
const archive = unzipSync(readFileSync("dist/store/GZX-Mail-MCP.xpi"), {
  filter: entry => entry.name === "manifest.json"
});
const manifest = JSON.parse(strFromU8(archive["manifest.json"]));
if (!/^1\.\d+\.\d+$/.test(version) || manifest.version !== version ||
    manifest.browser_specific_settings?.gecko?.id !== "gzx-mail-store@gizex.github.io") {
  throw Error("Build the matching standalone Thunderbird XPI first");
}

const url = "https://github.com/Gizex/gzx-mail-mcp";
const metadata = JSON.stringify({
  $schema: "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
  name: "io.github.Gizex/gzx-mail-mcp",
  title: "MCP Server for Thunderbird · GZX Mail",
  version,
  description: "Search mail and manage calendars with a local Thunderbird add-on. Supports Exchange via Owl.",
  repository: { url, source: "github" },
  websiteUrl: `${url}/blob/v${version}/docs/store.md`
}, null, 2) + "\n";
writeFileSync("dist/store/server.json", metadata);
console.log(createHash("sha256").update(metadata).digest("hex"), " dist/store/server.json");
