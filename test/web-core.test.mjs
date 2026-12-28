import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {createHash,webcrypto as crypto} from "node:crypto";
import vm from "node:vm";

const script=new vm.Script(readFileSync("dist/mail-core.js","utf8"));
function setup({onCall,onReserve}={}){
  const reserved=new Set(),calls=[];
  const browser={gzxLedger:{async reserve(key){
    await onReserve?.();
    if(reserved.has(key))return false;
    reserved.add(key);return true;
  }}};
  const realm=vm.createContext({
    browser,TextEncoder,TextDecoder,crypto,atob,btoa,URL,structuredClone,
    setTimeout,clearTimeout,Response,Request,Blob,ReadableStream
  },{codeGeneration:{strings:false,wasm:false}});
  script.runInContext(realm);
  const session=crypto.randomUUID();
  let grants={session,full:true,write:true,send:true,tools:[
    "listAccounts","listFolders","sendMail","getMessage","deleteMessages","unexpected"
  ].map(name=>({name,description:name,inputSchema:{type:"object",properties:{}}}))};
  const rpc=async(method,params)=>{
    assert.equal(params.protocol,1);
    if(method==="tools/list") return grants;
    assert.equal(method,"tools/call");
    assert.equal(params.session,grants.session);
    calls.push(params.name);
    await onCall?.(params.name);
    const result=({
      listAccounts:[{id:"a",type:"imap",identities:[{id:"id",email:"a@example.org"}]}],
      listFolders:[{accountId:"a",type:"inbox",path:"test",totalMessages:2,unreadMessages:1}],
      searchMessages:[{id:"1",subject:"Отчёт по почте"},{id:"2",subject:"Отчёт за год",encryptedContentWithheld:true}],
      sendMail:{success:true}
    })[params.name];
    return {content:[{type:"text",text:JSON.stringify(result)}]};
  };
  const make=()=>realm.createMailCore(rpc);
  return {core:make(),make,calls,reserved,change(next){grants={...grants,...next,session:crypto.randomUUID()};}};
}

test("standalone browser core supports scoped and full grants, resource reads and Unicode search",async()=>{
  const {core,change,calls}=setup();
  const names=async()=>Array.from(await core.list(),t=>t.name);
  const tools=await names();
  assert.equal(new Set(tools).size,tools.length);
  for(const name of ["listAccounts","mail_reply","mail_search","calendar_agenda","gzx_documents","sendMail","deleteMessages"])
    assert.ok(tools.includes(name),name);
  assert.ok(!tools.includes("unexpected"));
  assert.equal(core.resources().length,2);
  assert.equal(JSON.parse(await core.read("gzx://changes/mail"))[0].inboxes[0].unread,1);
  const result=await core.call("mail_index",{accountId:"a",query:"отч почт"});
  assert.deepEqual(JSON.parse(result.content[0].text).results.map(r=>r.id),["1"]);
  change({send:false,write:false});
  assert.ok(!(await names()).includes("sendMail"));
  assert.ok(!(await names()).includes("deleteMessages"));
  assert.ok((await core.call("getMessage",{saveAttachments:true})).isError);
  change({full:false,tools:[]});
  assert.ok(!(await names()).includes("gzx_documents"));
  assert.ok((await core.call("mail_search",{searchBody:true,query:"x"})).isError);
  assert.ok((await core.call("sendMail",{})).isError);
  await assert.rejects(core.read("gzx://changes/mail"));
  assert.ok(!calls.includes("sendMail"));
});

test("standalone sends reserve the same atomic key across independent cores",async()=>{
  const {core,make,calls,reserved}=setup();
  const requestId=crypto.randomUUID().toUpperCase();
  const args={requestId,from:"id",to:"a@example.org",subject:"Test",body:"Test"};
  const results=await Promise.all([core.call("sendMail",args),make().call("sendMail",args)]);
  assert.equal(results.filter(r=>r.isError).length,1);
  assert.equal(calls.filter(n=>n==="sendMail").length,1);
  assert.deepEqual([...reserved],[createHash("sha256").update(requestId.toLowerCase()).digest("hex")]);
});

test("cancellation during preflight or ledger reservation cannot dispatch a late send",async()=>{
  for(const phase of ["preflight","reservation"]){
    const entered=Promise.withResolvers(), resume=Promise.withResolvers();
    const pause=()=>{entered.resolve();return resume.promise;};
    const {core,calls,reserved}=setup(phase==="preflight"?{onCall:pause}:{onReserve:pause});
    let active=true;
    const args={requestId:crypto.randomUUID(),from:"id",to:"a@example.org",subject:"Test",body:"Test"};
    const operation=core.call("sendMail",args,()=>active);
    await entered.promise;
    active=false;
    resume.resolve();
    assert.ok((await operation).isError);
    assert.deepEqual(calls,["listAccounts"]);
    assert.equal(reserved.size,phase==="preflight"?0:1);
    assert.ok(!(await core.call("sendMail",{...args,requestId:crypto.randomUUID()},()=>true)).isError);
    assert.deepEqual(calls,["listAccounts","listAccounts","sendMail"]);
  }
});

test("an expired request cannot start a mutation",async()=>{
  const {core,calls}=setup();
  assert.ok((await core.call("deleteMessages",{},()=>false)).isError);
  assert.deepEqual(calls,[]);
});
test("MCP input schemas keep defaults optional for strict clients",async()=>{
  const {core,change}=setup();
  for (const write of [true,false]) {
    change({write,send:false});
    const tools=new Map((await core.list()).map(t=>[t.name,t.inputSchema]));
    for(const [name,fields] of [
      ["gzx_documents",["ocr","language"]],
      ["calendar_find_slot",["durationMinutes","stepMinutes","bufferMinutes","workStart","workEnd","includeWeekends","timeZone","maxResults"]],
      ["mail_search",["limit"]],
      ["mail_index",["folder","limit","rebuild"]]
    ]){
      const schema=tools.get(name);
      for(const field of fields){
        assert.ok(field in schema.properties,name+"."+field);
        assert.ok(!schema.required?.includes(field),name+"."+field+" has a default");
      }
    }
    assert.ok(tools.get("gzx_documents").required.includes("sources"));
  }
});
