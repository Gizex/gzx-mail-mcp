import {readFileSync, mkdirSync, writeFileSync} from "node:fs";
import {Script} from "node:vm";
import {archive} from "./package.mjs";

const contents = new Map();
for (const name of ["manifest.json","background.js","mail.js","calendar.js","calendar/api.js",
    "calendar/schema.json","options.html","options.css","options.js"]) {
  const data = readFileSync("store/"+name,"utf8").replace(/\r\n?/g,"\n");
  if (name.endsWith(".js")) new Script(data,{filename:name});
  if (name.endsWith(".json")) JSON.parse(data);
  contents.set(name,Buffer.from(data));
}
new Script(["mail.js","calendar.js","background.js"].map(n=>contents.get(n).toString()).join("\n;\n"));
for (const size of [32,64,128]) contents.set("icons/"+size+".png",readFileSync("extension/icons/"+size+".png"));
contents.set("LICENSE",readFileSync("LICENSE"));
const out = "dist/store/GZX-Mail-Reader.xpi";
mkdirSync("dist/store",{recursive:true});
writeFileSync(out,archive(contents));
console.log(out);
