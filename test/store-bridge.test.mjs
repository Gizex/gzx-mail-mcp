import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync, mkdtempSync, rmSync} from "node:fs";
import {tmpdir,endianness} from "node:os";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {webcrypto as crypto} from "node:crypto";
import {everyday} from "../dist/everyday.js";
import {ToolListChangedNotificationSchema} from "@modelcontextprotocol/sdk/types.js";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";

test("Startup errors back off, reread consent and ignore superseded retries", async () => {
  const event = () => ({addListener(fn){this.run=fn;}});
  const timers = new Map(), changed = event(), messages = event();
  let clears=0, reads=0, grants={accountIds:["a"],calendarIds:[]}, connections=0;
  const port={onMessage:event(),onDisconnect:event(),disconnect(){}};
  const browser={
    runtime:{onInstalled:event(),onMessage:messages,connectNative(){connections++;return port;}},
    storage:{onChanged:changed,local:{async get(){
      if (++reads===1) throw Error("storage unavailable");
      return {grants};
    }}},
    gzxFull:{async clear(){if (++clears===1) throw Error("experiment unavailable");}}
  };
  const tick=()=>new Promise(resolve=>setImmediate(resolve));
  const next=async ms=>{
    assert.deepEqual([...timers.values()],[ms]);
    const [fn]=timers.keys();
    timers.delete(fn);
    await fn();
    await tick();
  };
  vm.runInNewContext(readFileSync("test/fixtures/legacy-background.js","utf8"),{
    browser,crypto,setTimeout(fn,ms){timers.set(fn,ms);return fn;},clearTimeout(fn){timers.delete(fn);}
  });
  await tick();
  await next(1000);
  assert.equal(connections,0);
  await next(2000);
  assert.equal(connections,1);
  await port.onMessage.run({type:"ready",protocol:1,full:true});
  assert.equal((await messages.run({type:"status"})).connected,true);
  assert.equal(timers.size,0);
  port.onDisconnect.run();
  assert.deepEqual([...timers.values()],[1000]);
  grants=undefined;
  changed.run({grants:{}},"local");
  await tick();
  assert.equal(timers.size,0);
  assert.equal(connections,1);
  assert.equal((await messages.run({type:"status"})).connected,false);
});

test("Native consent, stdio, scope changes, Owl dispatch and revocation",{timeout:30000},async t=>{
  const home=mkdtempSync(join(tmpdir(),"gzx-bridge-"));
  const env={...process.env,HOME:home,USERPROFILE:home,GZX_ALLOW_SEND:"1",GZX_MODE:"full"};
  const event=()=>({addListener(fn){this.run=fn;}});
  const changed=event(), messages=event();
  let grants, host, exited, ready, release, entered;
  let online=new Promise(resolve=>ready=resolve);
  const reading=new Promise(resolve=>entered=resolve);
  const runtime={onMessage:messages,onInstalled:event(),connectNative(name){
    assert.equal(name,"io.github.gizex.gzx_mail");
    host=spawn(process.execPath,["dist/native.js","--host"],{env,windowsHide:true});
    exited=once(host,"exit");
    const little=endianness()==="LE";
    const port={onMessage:event(),onDisconnect:event(),disconnect(){host.stdin.end();},
      postMessage(msg){
        const data=Buffer.from(JSON.stringify(msg)),header=Buffer.alloc(4);
        if(little)header.writeUInt32LE(data.length);else header.writeUInt32BE(data.length);
        host.stdin.write(Buffer.concat([header,data]));
      }};
    let pending=Buffer.alloc(0);
    host.stdout.on("data",chunk=>{
      pending=Buffer.concat([pending,chunk]);
      while(pending.length>=4){
        const size=little?pending.readUInt32LE():pending.readUInt32BE();
        if(pending.length<size+4)return;
        const msg=JSON.parse(pending.subarray(4,size+4).toString());
        pending=pending.subarray(size+4);
        port.onMessage.run(msg);
        if(msg.type==="ready")ready();
      }
    });
    return port;
  }};
  const client=new Client({name:"fixture",version:"1"});
  let notified;
  client.setNotificationHandler(ToolListChangedNotificationSchema,()=>notified?.());
  const toolsChanged=new Promise(resolve=>notified=resolve);
  t.after(async()=>{
    grants=undefined;
    changed.run({grants:{}},"local");
    await client.close();
    host?.kill();
    await exited;
    rmSync(home,{recursive:true,force:true});
  });
  const calls=[];
  const identity={id:"id1",email:"user@example.org"};
  const browser={runtime,storage:{local:{get:async()=>({grants})},onChanged:changed},
    gzxFull:{clear:async()=>{},setSendLaterInfo:async()=>{},rpc:async(method,params)=>{
      if (method==="tools/list") return {tools:[...everyday,...["sendMail","listFolders","createContact"]
        .map(name=>({name,inputSchema:{type:"object"}}))]};
      calls.push(params.name);
      const values={
        listAccounts:[{id:"account1",type:"owl",identities:[identity]}],
        dryRunCompose:{wouldSucceed:true,mode:"direct-send",resolvedIdentity:identity,
          recipients:{to:1,cc:0,bcc:0},isHtml:false,blockers:[],warnings:[],attachments:[]},
        sendMail:{success:true,message:"Message sent"}
      };
      return {content:[{type:"text",text:JSON.stringify(values[params.name])}]};
    }},
    accounts:{list:async()=>["a","b"].map(id=>({id,identities:[]}))},
    gzxCalendar:{listCalendars:async()=>{entered();await new Promise(r=>release=r);return [{id:"secret"}];}}};
  const context=vm.createContext({browser,setTimeout,clearTimeout,setInterval,clearInterval,crypto});
  for(const file of ["mail","calendar","background"])
    vm.runInContext(readFileSync(file==="background"?"test/fixtures/legacy-background.js":"store/"+file+".js","utf8"),context);
  await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/store-server.js"],env}));
  const names=(await client.listTools()).tools.map(t=>t.name);
  assert.equal(names.length,14);
  assert(!names.includes("sendMail"));
  assert(!host);
  const invoke=name=>client.callTool({name,arguments:{}});
  assert.match((await invoke("listAccounts")).content[0].text,/update the add-on/);
  grants={accountIds:["a"],calendarIds:["secret"]};
  changed.run({grants:{}},"local");
  await online;
  await toolsChanged;
  assert.equal((await messages.run({type:"status"})).connected,true);
  assert.deepEqual(JSON.parse((await invoke("listAccounts")).content[0].text),[{id:"a",identities:[]}]);
  const result=invoke("listCalendars");
  await reading;
  grants={accountIds:[],calendarIds:[]};
  changed.run({grants:{}},"local");
  release();
  assert((await result).isError);
  assert.equal((await messages.run({type:"status"})).connected,false);
  async function select(write,send) {
    grants=undefined;
    changed.run({grants:{}},"local");
    await exited;
    online=new Promise(resolve=>ready=resolve);
    grants={accountIds:[],calendarIds:[],full:true,write,send};
    changed.run({grants:{}},"local");
    await online;
    return (await client.listTools()).tools.map(t=>t.name);
  }
  const readonly=await select(false,false);
  assert(readonly.includes("gzx_owl_preflight"));
  assert(!readonly.includes("gzx_owl_send") && !readonly.includes("saveDraft"));
  assert((await invoke("sendMail")).isError);
  assert.deepEqual(calls,[]);
  const writes=await select(true,false);
  assert(writes.includes("createContact") && !writes.includes("sendMail"));
  const all=await select(true,true);
  assert(all.includes("sendMail") && all.includes("gzx_owl_send") && all.includes("updateEvent"));
  async function toolsFor(extra) {
    const companion=new Client({name:"fixture",version:"1"});
    try {
      await companion.connect(new StdioClientTransport({command:process.execPath,args:["dist/store-server.js"],
        env:{...env,...extra}}));
      return (await companion.listTools()).tools.map(t=>t.name);
    } finally { await companion.close(); }
  }
  assert.equal((await toolsFor({GZX_MODE:"everyday"})).length,31);
  const restricted=await toolsFor({GZX_MCPB:"1",GZX_ALLOW_WRITE:"0",GZX_ALLOW_SEND:"0"});
  assert(!restricted.includes("sendMail") && !restricted.includes("saveDraft") && !restricted.includes("gzx_documents"));
  const enabled=await toolsFor({GZX_MCPB:"1",GZX_ALLOW_WRITE:"1",GZX_ALLOW_SEND:"1"});
  assert(enabled.includes("sendMail") && enabled.includes("saveDraft") && !enabled.includes("gzx_documents"));
  const send=()=>client.callTool({name:"gzx_owl_send",arguments:{
    accountId:"account1",identityId:identity.id,from:identity.email,to:"fixture@example.org",
    subject:"Fixture",body:"Not a real message",requestId:"9429ed75-52fa-42a8-8045-9894a99917bb"
  }});
  assert.equal(JSON.parse((await send()).content[0].text).status,"submitted");
  assert.deepEqual(calls,["listAccounts","dryRunCompose","sendMail"]);
  assert.match((await send()).content[0].text,/Duplicate request/);
  await select(false,false);
  assert((await send()).isError);
  assert.equal(calls.filter(name=>name==="sendMail").length,1);
});
