import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {documents} from "../dist/web-documents.js";
import tess from "tesseract.js-core/tesseract-core-lstm.js";

const sources=["old","new"].map(messageId=>({messageId,folderPath:"Inbox"}));
const mime=(bytes,filename="sample.pdf")=>"Content-Type: application/octet-stream\r\n"+
  'Content-Disposition: attachment; filename="'+filename+'"\r\nContent-Transfer-Encoding: base64\r\n\r\n'+
  Buffer.from(bytes).toString("base64")+"\r\n";
function pdf(text){
  const stream="BT /F1 20 Tf 20 20 Td ("+text+") Tj ET";
  const objects=[
    "<< /Type /Catalog /Pages 2 0 R >>",
    "<< /Type /Pages /Kids [3 0 R] /Count 1 >>",
    "<< /Type /Page /Parent 2 0 R /MediaBox [0 0 600 800] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>",
    "<< /Length "+stream.length+" >>\nstream\n"+stream+"\nendstream",
    "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>"
  ];
  let data="%PDF-1.4\n",xref="xref\n0 6\n0000000000 65535 f \n";
  for(const [i,obj] of objects.entries()){
    xref+=String(data.length).padStart(10,"0")+" 00000 n \n";
    data+=(i+1)+" 0 obj\n"+obj+"\nendobj\n";
  }
  return data+xref+"trailer\n<< /Size 6 /Root 1 0 R >>\nstartxref\n"+data.length+"\n%%EOF";
}
test("extension document save requires write grants and strict rules",async()=>{
  const reader=documents(assert.fail,false)[0];
  assert.ok(!reader.tool.inputSchema.properties.action.enum.includes("save"));
  const rules=[{category:"a",extensions:["pdf"]}];
  await assert.rejects(reader.run({action:"save",sources,rules}));
  const requested=[];
  const tool=documents(async(name,args)=>{
    if(name==="getMessage")return {rawSource:mime("abc","../../test.pdf")};
    assert.equal(name,"internal/saveDocument");
    requested.push(args);
    return {path:"test",alreadySaved:requested.length>1};
  },true)[0];
  await assert.rejects(tool.run({action:"save",sources,rules:[{...rules[0],category:"../up"}]}));
  const saved=await tool.run({action:"save",sources,rules});
  assert.equal(saved.documents[1].alreadySaved,true);
  assert.deepEqual(requested[0],{category:"a",extension:"pdf",data:"YWJj",sha256:"ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad"});
});

const graphics=await import("@napi-rs/canvas").catch(error=>{
  if(process.env.GITHUB_ACTIONS==="true") throw error;
  return null;
});
test("extension reads real MIME PDF, compares and searches text offline",{skip:!graphics},async()=>{
  for(const [name,method] of [["Promise.try",Promise.try],["Uint8Array.prototype.toHex",Uint8Array.prototype.toHex]]) {
    assert.equal(typeof method,"function",`PDF.js needs ${name}. Run the tests with Node.js 26 (see .nvmrc). Current version: ${process.version}`);
  }
  globalThis.DOMMatrix=graphics.DOMMatrix;
  globalThis.browser={runtime:{getURL:file=>new URL("../node_modules/pdfjs-dist/build/"+file,import.meta.url).href}};
  const tool=documents(async(_,args)=>({rawSource:mime(pdf("Version "+args.messageId))}),false)[0];
  const result=await tool.run({action:"search",sources,query:"NEW"});
  assert.deepEqual(result.documents.map(d=>d.hits),[[],["Version new"]]);
  const comparison=await tool.run({action:"compare",sources});
  assert.match(comparison.diff,/-Version old\n\+Version new/);
  const repeated=await tool.run({action:"read",sources:[sources[0],sources[0]]});
  assert.equal(repeated.documents[1].duplicateOf,0);
});

test("bundled OCR worker recognizes an English label without network",{skip:!graphics || process.platform!=="win32"},async()=>{
  const ctx=graphics.createCanvas(500,120).getContext("2d");
  ctx.fillStyle="white";ctx.fillRect(0,0,500,120);
  ctx.fillStyle="black";ctx.font="46px Arial";ctx.fillText("DOCUMENT 1234",10,72);
  const pixels=ctx.getImageData(0,0,500,120);
  let result;
  const self={postMessage:value=>{result=value;}};
  const modelData=readFileSync("node_modules/@tesseract.js-data/eng/4.0.0_best_int/eng.traineddata.gz");
  const wasmBinary=readFileSync("node_modules/tesseract.js-core/tesseract-core-lstm.wasm");
  vm.runInNewContext(readFileSync("store/documents/ocr.js","utf8"),{
    self,Response,DecompressionStream,TesseractCore:tess,
    importScripts:name=>assert.equal(name,"tesseract-core-lstm.js")
  });
  await self.onmessage({data:{pixels,lang:"eng",modelData,wasmBinary}});
  assert.match(result,/DOCUMENT 1234/);
});
