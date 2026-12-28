import { decode } from "tiff";
declare const browser:{runtime:{getURL(path:string):string}};
interface Options{ocr:string;language:string}
interface Row{truncated?:boolean;ocrUsed?:boolean}
const MAX=16000000;
function bounds(w:number,h:number){
  if(!Number.isInteger(w)||!Number.isInteger(h)||w<=0||h<=0||w*h>MAX)throw Error();
}
async function recognize(canvas:HTMLCanvasElement,opts:Options,until:number) {
  bounds(canvas.width,canvas.height);
  if(Date.now()>until)throw Error();
  const pixels=canvas.getContext("2d")!.getImageData(0,0,canvas.width,canvas.height);
  // In offline mode Thunderbird allows extension pages, but not their
  // workers, to fetch bundled binary assets. Transfer buffers, never URLs.
  const lang=opts.language==="ru"?"rus":"eng";
  const asset=async (file:string)=>{
    const response=await fetch(browser.runtime.getURL("documents/"+file));
    if(!response.ok)throw Error();
    return response.arrayBuffer();
  };
  const [modelData,wasmBinary]=await Promise.all([asset(lang+".traineddata.gz"),asset("tesseract-core-lstm.wasm")]);
  const worker=new Worker(browser.runtime.getURL("documents/ocr.js"));
  let timer;
  try{
    return await new Promise<string>((resolve,reject)=>{
      timer=setTimeout(()=>reject(Error()),Math.min(40000,until-Date.now()));
      worker.onmessage=e=>typeof e.data==="string"?resolve(e.data):reject(Error());
      worker.onerror=()=>reject(Error());
      worker.postMessage({pixels,lang,modelData,wasmBinary},[pixels.data.buffer,modelData,wasmBinary]);
    });
  } finally{clearTimeout(timer);worker.terminate();}
}

export async function* scan(data:Uint8Array<ArrayBuffer>,ext:string,opts:Options,row:Row,until:number) {
  if(opts.ocr==="off")throw Error();
  row.ocrUsed=true;
  const canvas=document.createElement("canvas"),ctx=canvas.getContext("2d")!;
  if(ext==="tif"||ext==="tiff"){
    const v=new DataView(data.buffer),le=v.getUint8(0)===73;
    let off=v.getUint32(4,le);
    for(let i=0;off;i++){
      if(i===10){row.truncated=true;break;}
      const fields=v.getUint16(off,le);
      if(fields>256)throw Error();
      // Avoid attacker-controlled allocations and recursive EXIF/GPS subdirectories.
      let values=0;
      for(let j=0;j<fields;j++){
        const start=off+2+j*12,tag=v.getUint16(start,le);
        const count=v.getUint32(start+4,le);
        if(tag===0x8769 || tag===0x8825 || (values+=count)>65536)throw Error();
      }
      off=v.getUint32(off+2+fields*12,le);
      const [meta]=decode(data,{pages:[i],ignoreImageData:true});
      bounds(meta.width,meta.height);
      // The decoder cannot bound decompressed strips for compressed TIFF.
      if(![1,3,4].includes(meta.samplesPerPixel)||meta.size>MAX || meta.tiled ||
          ![1,8].includes(meta.bitsPerSample) || meta.compression!==1 || meta.type===3)throw Error();
      const [img]=decode(data,{pages:[i]});
      const rgba=ctx.createImageData(img.width,img.height),channels=img.samplesPerPixel;
      if(img.data.length!==img.size*channels || img.data.BYTES_PER_ELEMENT!==1)throw Error();
      for(let p=0;p<img.size;p++){
        for(let c=0;c<3;c++)rgba.data[p*4+c]=img.data[p*channels+(channels===1?0:c)];
        rgba.data[p*4+3]=255;
      }
      canvas.width=img.width;canvas.height=img.height;
      ctx.putImageData(rgba,0,0);
      yield await recognize(canvas,opts,until);
    }
    return;
  }
  const view=new DataView(data.buffer);
  if(ext==="png"){
    if(view.getUint32(0)!==0x89504e47)throw Error();
    bounds(view.getUint32(16),view.getUint32(20));
  }else{
    if(view.getUint16(0)!==0xffd8)throw Error();
    let p=2;
    while(true){
      if(data[p]!==255)throw Error();
      const marker=data[p+1],len=view.getUint16(p+2);
      if([192,193,194].includes(marker)){bounds(view.getUint16(p+5),view.getUint16(p+7));break;}
      if(marker===218||len<2)throw Error();
      p+=2+len;
    }
  }
  const bitmap=await createImageBitmap(new Blob([data],{type:ext==="png"?"image/png":"image/jpeg"}));
  try{
    bounds(bitmap.width,bitmap.height);
    canvas.width=bitmap.width;canvas.height=bitmap.height;
    ctx.fillStyle="white";ctx.fillRect(0,0,canvas.width,canvas.height);ctx.drawImage(bitmap,0,0);
  } finally{bitmap.close();}
  yield await recognize(canvas,opts,until);
}

export async function* pages(data:Uint8Array<ArrayBuffer>,opts:Options,row:Row,until:number){
  const pdf=await import(browser.runtime.getURL("pdf.mjs"));
  pdf.GlobalWorkerOptions.workerSrc=browser.runtime.getURL("pdf.worker.mjs");
  const task=pdf.getDocument({data,isEvalSupported:false,useWasm:false,disableFontFace:true,
    // PDF.js also resolves its JS-only CCITT/JBIG2 and JPEG 2000 decoders here.
    wasmUrl:browser.runtime.getURL("pdf-decoders/"),
    useWorkerFetch:false,maxImageSize:MAX,stopAtErrors:true});
  const timer=setTimeout(()=>void task.destroy(),Math.max(1,until-Date.now()));
  try{
    const doc=await task.promise;
    if(doc.numPages>40)row.truncated=true;
    for(let n=1;n<=Math.min(doc.numPages,40);n++){
      const page=await doc.getPage(n);
      let text="";
      if(opts.ocr!=="always"){
        const content=await page.getTextContent();
        for(const item of content.items){
          if(typeof item.str==="string")text+=item.str+(item.hasEOL?"\n":"");
          if(text.length>60000)break;
        }
      }
      if(!text.trim()&&opts.ocr!=="off"){
        if(n>10){row.truncated=true;break;}
        row.ocrUsed=true;
        const vp=page.getViewport({scale:1});
        const viewport=page.getViewport({scale:Math.min(2.5,2800/Math.max(vp.width,vp.height))});
        const canvas=document.createElement("canvas");
        bounds(Math.ceil(viewport.width),Math.ceil(viewport.height));
        canvas.width=Math.ceil(viewport.width);canvas.height=Math.ceil(viewport.height);
        await page.render({canvas,viewport}).promise;
        text=await recognize(canvas,opts,until);
      }
      page.cleanup();
      yield text;
    }
  } finally{clearTimeout(timer);await task.destroy();}
}
