import {build} from "esbuild";
import {copyFile} from "node:fs/promises";
import {resolve} from "node:path";

await build({
  entryPoints:["src/web-core.ts"],
  outfile:"dist/mail-core.js",
  format:"iife", platform:"browser", target:"firefox140",
  bundle:true, minify:false, charset:"utf8", legalComments:"inline",
  plugins:[{
    name:"thunderbird-platform",
    setup(builder) {
      builder.onResolve({filter:/^\.\/platform\.js$/},args=>
        args.resolveDir===resolve("src") ? {path:resolve("src/web-platform.ts")} : undefined);
    }
  }]
});
await copyFile("node_modules/pdfjs-dist/build/pdf.worker.mjs","dist/pdf.worker.mjs");
