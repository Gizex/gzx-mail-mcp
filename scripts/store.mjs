import {readFileSync, mkdirSync, writeFileSync, readdirSync} from "node:fs";
import {Script} from "node:vm";
import {archive} from "./package.mjs";
import {buildExperiment} from "./experiment.mjs";

const contents = new Map(), source = new Map();
function include(path) {
  const bytes = path.endsWith(".png") ? readFileSync(path) :
    Buffer.from(readFileSync(path,"utf8").replace(/\r\n?/g,"\n"));
  source.set(path,bytes);
  return bytes;
}
for (const name of ["manifest.json","background.js","mail.js","calendar.js","calendar/api.js",
    "calendar/schema.json","full-schema.json","options.html","options.css","options.js"]) {
  const data = include("store/"+name);
  if (name.endsWith(".js")) new Script(data.toString(),{filename:name});
  if (name.endsWith(".json")) JSON.parse(data.toString());
  contents.set(name,data);
}
new Script(["mail.js","calendar.js","background.js"].map(n=>contents.get(n).toString()).join("\n;\n"));
for (const size of [32,64,128]) contents.set("icons/"+size+".png",include("extension/icons/"+size+".png"));
contents.set("LICENSE",include("LICENSE"));
contents.set("UPSTREAM-LICENSE",include("extension/LICENSE"));
for (const path of ["scripts/package.mjs","scripts/store.mjs","scripts/experiment.mjs","extension/mcp_server/api.js",
    "extension/exchange-tools.inc","extension/exchange.js","extension/permissions.js","extension/exchange-dispatch.inc","extension/full-native.inc"]) include(path);
for (const part of readdirSync("extension/mcp_server/parts")) {
  if (/^[a-z]+\.inc$/.test(part)) include("extension/mcp_server/parts/"+part);
}
const full = buildExperiment().replace(/\r\n?/g,"\n");
new Script(full,{filename:"full.js"});
if (/new HttpServer|httpd\.sys\.mjs\?|^\/\/ @include/m.test(full)) throw Error("Unexpected legacy transport or unresolved include");
contents.set("full.js",Buffer.from(full));
const version = JSON.parse(contents.get("manifest.json")).version;
source.set("README.md",Buffer.from("# GZX Mail MCP "+version+"\n\nUse Node.js 22.18.0. No npm install is required. Run from this folder\n\n    node scripts/store.mjs\n\nCompare dist/store/GZX-Mail-MCP.xpi with the submission. The packager combines privileged Thunderbird API fragments into full.js and leaves the other scripts readable. No minification. Companion source is separate at https://github.com/Gizex/gzx-mail-mcp/tree/v"+version+"\n"));
mkdirSync("dist/store",{recursive:true});
writeFileSync("dist/store/GZX-Mail-MCP.xpi",archive(contents));
writeFileSync("dist/store/GZX-Mail-Source.zip",archive(source));
console.log("Built GZX Mail MCP",version);
