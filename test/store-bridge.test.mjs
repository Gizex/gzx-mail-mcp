import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync, mkdtempSync, rmSync} from "node:fs";
import {tmpdir,endianness} from "node:os";
import {join} from "node:path";
import {spawn} from "node:child_process";
import {once} from "node:events";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";

test("Reader consent, stdio, native host, background and revocation",{timeout:20000},async t=>{
  const home=mkdtempSync(join(tmpdir(),"gzx-bridge-"));
  const env={...process.env,HOME:home,USERPROFILE:home,GZX_ALLOW_SEND:"1",GZX_MODE:"full"};
  const event=()=>({addListener(fn){this.run=fn;}});
  const changed=event(), messages=event();
  let grants, host, exited, ready, release, entered;
  const online=new Promise(resolve=>ready=resolve);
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
  t.after(async()=>{
    await client.close();
    host?.kill();
    await exited;
    rmSync(home,{recursive:true,force:true});
  });
  const browser={runtime,storage:{local:{get:async()=>({grants})},onChanged:changed},
    accounts:{list:async()=>["a","b"].map(id=>({id,identities:[]}))},
    gzxCalendar:{listCalendars:async()=>{entered();await new Promise(r=>release=r);return [{id:"secret"}];}}};
  const context=vm.createContext({browser,setTimeout,clearTimeout});
  for(const file of ["mail","calendar","background"])
    vm.runInContext(readFileSync("store/"+file+".js","utf8"),context);
  await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/store-server.js"],env}));
  const names=(await client.listTools()).tools.map(t=>t.name);
  assert.equal(names.length,14);
  assert(!names.includes("sendMail"));
  assert(!host);
  const invoke=name=>client.callTool({name,arguments:{}});
  assert((await invoke("listAccounts")).isError);
  grants={accountIds:["a"],calendarIds:["secret"]};
  changed.run({grants:{}},"local");
  await online;
  assert.equal((await messages.run({type:"status"})).connected,true);
  assert.deepEqual(JSON.parse((await invoke("listAccounts")).content[0].text),[{id:"a",identities:[]}]);
  const result=invoke("listCalendars");
  await reading;
  grants={accountIds:[],calendarIds:[]};
  changed.run({grants:{}},"local");
  release();
  assert((await result).isError);
  assert.equal((await messages.run({type:"status"})).connected,false);
});
