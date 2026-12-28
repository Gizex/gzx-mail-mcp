"use strict";
// One isolated local WebAssembly job. No remote scripts, models or OCR services.
importScripts("tesseract-core-lstm.js");
self.onmessage=async ({data:{pixels,lang,modelData,wasmBinary}})=>{
  try{
    if(!["rus","eng"].includes(lang))throw Error();
    const {data,width,height}=pixels;
    if(!width || !height || width*height>16000000 || data.length!==4*width*height)throw Error();
    const model=new Response(modelData);
    const stream=model.body.pipeThrough(new DecompressionStream("gzip"));
    const tess=await TesseractCore({wasmBinary,print:()=>{},printErr:()=>{}});
    tess.FS.writeFile("/"+lang+".traineddata",new Uint8Array(await new Response(stream).arrayBuffer()));
    const api=new tess.TessBaseAPI();
    if(api.Init("/",lang,1)!==0)throw Error();
    api.SetPageSegMode(6);
    const ptr=tess._malloc(data.byteLength);
    if(!ptr)throw Error();
    tess.HEAPU8.set(data,ptr);
    api.SetImage(ptr,width,height,4,width*4);
    api.SetSourceResolution(200);
    const text=api.GetUTF8Text();
    self.postMessage(text.slice(0,60001));
  }catch{self.postMessage(null);}
};
