import {readFileSync, mkdirSync, writeFileSync, readdirSync,existsSync} from "node:fs";
import {createHash} from "node:crypto";
import {Script} from "node:vm";
import {archive} from "./package.mjs";
import {buildExperiment} from "./experiment.mjs";
import "./bundle.mjs";

const contents=new Map(), source=new Map();
function include(path) {
  const bytes=path.endsWith(".png")?readFileSync(path):Buffer.from(readFileSync(path,"utf8").replace(/\r\n?/g,"\n"));
  source.set(path,bytes);
  return bytes;
}
for(const name of ["manifest.json","_locales/en/messages.json","_locales/ru/messages.json","background.js","protocol.js","mail.js","calendar.js","calendar/api.js",
    "calendar/schema.json","full-schema.json","options.html","options.css","options.js",
    ...["loopback","ledger","documents","setup"].flatMap(dir=>[dir+"/schema.json",dir+"/api.js"]),"documents/ocr.js"]) {
  const data=include("store/"+name);
  if(name.endsWith(".js")) new Script(data.toString(),{filename:name});
  if(name.endsWith(".json")) JSON.parse(data.toString());
  contents.set(name,data);
}
for(const size of [32,64,128]) contents.set("icons/"+size+".png",include("extension/icons/"+size+".png"));
contents.set("LICENSE",include("LICENSE"));
contents.set("UPSTREAM-LICENSE",include("extension/LICENSE"));
contents.set("httpd.sys.mjs",include("extension/httpd.sys.mjs"));
for(const path of ["scripts/package.mjs","scripts/store.mjs","scripts/experiment.mjs","scripts/bundle.mjs",
  "package.json","package-lock.json","tsconfig.json","extension/mcp_server/api.js",
  "extension/exchange-tools.inc","extension/exchange.js","extension/permissions.js","extension/exchange-dispatch.inc","extension/full-native.inc"]) include(path);
for(const part of readdirSync("extension/mcp_server/parts")) {
  if(/^[a-z]+\.inc$/.test(part)) include("extension/mcp_server/parts/"+part);
}
for(const name of readdirSync("src")) if(name.endsWith(".ts")) include("src/"+name);
contents.set("full.js",Buffer.from(buildExperiment().replace(/\r\n?/g,"\n")));
contents.set("mail-core.js",readFileSync("dist/mail-core.js"));
contents.set("pdf.mjs",readFileSync("node_modules/pdfjs-dist/build/pdf.mjs"));
contents.set("pdf.worker.mjs",readFileSync("dist/pdf.worker.mjs"));
for(const name of ["jbig2_nowasm_fallback.js","openjpeg_nowasm_fallback.js",
  "LICENSE_JBIG2","LICENSE_OPENJPEG","LICENSE_PDFJS_JBIG2","LICENSE_PDFJS_OPENJPEG"]) {
  contents.set("pdf-decoders/"+name,readFileSync("node_modules/pdfjs-dist/wasm/"+name));
}
for(const ext of ["js","wasm"]) {
  const name="tesseract-core-lstm."+ext;
  contents.set("documents/"+name,readFileSync("node_modules/tesseract.js-core/"+name));
}
for(const lang of ["eng","rus"]) {
  const name=lang+".traineddata.gz";
  contents.set("documents/"+name,readFileSync("node_modules/@tesseract.js-data/"+lang+"/4.0.0_best_int/"+name));
}
for(const dep of ["@noble/hashes","diff","fflate","pdfjs-dist","postal-mime","tesseract.js-core","tiff","zod","iobuffer","@tesseract.js-data/eng","@tesseract.js-data/rus"]) {
  const dir="node_modules/"+dep;
  if(!existsSync(dir)) continue;
  for(const name of readdirSync(dir).filter(n=>/^(license|notice|copying)(\..*)?$/i.test(n))) {
    contents.set("licenses/"+dep+"/"+name,readFileSync(dir+"/"+name));
  }
}
const manifest=JSON.parse(contents.get("manifest.json"));
if(manifest.version!==JSON.parse(source.get("package.json")).version) throw Error("Manifest version mismatch");
new Script(manifest.background.scripts.map(n=>contents.get(n).toString()).join("\n;\n"));
for (const path of ["docs/review.md","PRIVACY.md"]) include(path);
source.set("README.md",Buffer.from("# MCP Server for Thunderbird "+manifest.version+"\n\nUse Node.js 22.18+ and npm. Run npm ci --ignore-scripts then node scripts/store.mjs. Compare dist/store/GZX-Mail-MCP.xpi. Dependencies are pinned in package-lock.json. No runtime installation required. See docs/review.md for the manual test procedure.\n"));
mkdirSync("dist/store",{recursive:true});
writeFileSync("dist/store/GZX-Mail-MCP.xpi",archive(contents));
writeFileSync("dist/store/GZX-Mail-Source.zip",archive(source));
const hashes=["GZX-Mail-MCP.xpi","GZX-Mail-Source.zip"].map(name=>
  createHash("sha256").update(readFileSync("dist/store/"+name)).digest("hex")+"  "+name);
writeFileSync("dist/store/SHA256SUMS",hashes.join("\n")+"\n");
console.log("Built standalone Thunderbird MCP",manifest.version);
