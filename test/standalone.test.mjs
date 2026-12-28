import {test} from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {webcrypto as crypto} from "node:crypto";

const manifestVersion=JSON.parse(readFileSync(new URL("../store/manifest.json",import.meta.url),"utf8")).version;
function setup(){
  const event=()=>({addListener(fn){this.fire=fn;}});
  const state={},replies=[],installed=event(),messages=event(),changed=event();
  const calls={stops:0,starts:0,keys:[],notified:[]};
  const http={onRequest:event(),
    async stop(){calls.stops++;calls.keys=[];},
    async start(port,keys){assert.equal(port,17831);calls.starts++;calls.keys=keys;},
    async notify(id,frame){calls.notified.push([id,frame.method]);},
    async updateKeys(keys){calls.keys=keys;},
    async respond(requestId,status,body){replies.push({requestId,status,body});}
  };
  const browser={runtime:{id:"addon",getURL:x=>x,getManifest:()=>({version:manifestVersion}),onInstalled:installed,onMessage:messages},
    storage:{local:{async get(k){return {[k]:structuredClone(state[k])};},async set(data){
      Object.assign(state,structuredClone(data));
      if(data.grants)changed.fire({grants:{newValue:data.grants}},"local");
    }},onChanged:changed},gzxLoopback:http,gzxFull:{async clear(){}}};
  const sandbox=vm.createContext({browser,crypto,TextEncoder,TextDecoder,console,URL,clearInterval,setInterval,clearTimeout,setTimeout,
    GzxMail:{names:["listAccounts"],call:async(_,args,g)=>g.accountIds}});
  for(const file of ["dist/mail-core.js","store/protocol.js","store/background.js"])
    vm.runInContext(readFileSync(file,"utf8"),sandbox);
  const msg=(type,args={},url="options.html")=>messages.fire({type,...args},{id:"addon",url});
  async function ask(clientId,method,params={},id=1){
    await http.onRequest.fire({requestId:"r",clientId,body:{jsonrpc:"2.0",id:id===false?undefined:id,method,params}});
    return replies.pop();
  }
  return {msg,ask,state,calls};
}

test("Standalone settings issue keys once, rotate independently and atomically revoke all grants",async()=>{
  const {msg,ask,state,calls}=setup();
  const empty={accountIds:[],calendarIds:[]};
  assert.equal(await msg("createClient",{name:"invalid"},"foreign.html"),undefined);
  await assert.rejects(msg("createClient",{name:"early"}));
  await msg("setGrants",{grants:{...empty,accountIds:["a"]}});
  assert.equal((await msg("status")).error,"clients");
  const first=await msg("createClient",{name:"First"});
  assert.equal((await msg("status")).connected,true);
  assert.match(first.token,/^[a-f0-9]{64}$/);
  assert.ok(!JSON.stringify(state).includes(first.token));
  assert.ok(!JSON.stringify(await msg("status")).includes(state.clients[0].hash));
  const second=await msg("createClient",{name:"Second"});
  assert.equal(calls.starts,1);
  assert.equal((await ask(first.id,"initialize")).body.result.serverInfo.version,JSON.parse(readFileSync(new URL("../package.json",import.meta.url),"utf8")).version);
  assert.equal((await ask(first.id,"resources/list")).body.result.resources.length,0);
  assert.equal((await ask(first.id,"notifications/initialized",{},false)).status,202);
  assert.equal((await ask(first.id,"tools/call",{name:"listAccounts"})).body.result.content[0].text,'["a"]');
  await msg("revokeClient",{id:first.id});
  assert.equal(calls.starts,1);
  assert.equal((await ask(first.id,"tools/list")).status,403);
  assert.ok((await ask(second.id,"tools/list")).body.result.tools.length>0);
  await msg("setGrants",{grants:empty});
  assert.equal(calls.keys.length,0);
  assert.equal(state.clients.length,0);
  assert.ok(calls.notified.some(([id,name])=>id===second.id&&name==="notifications/tools/list_changed"));
  await msg("setGrants",{grants:{...empty,accountIds:["b"]}});
  assert.equal((await msg("status")).connected,false);
});

test("cancellation isolates clients and request IDs, stops on close and respects the HTTP deadline",async()=>{
  const sandbox=vm.createContext({});
  vm.runInContext(readFileSync("store/protocol.js","utf8"),sandbox);
  const used=[], gates=[];
  const make=()=>sandbox.mailProtocol({async call(name,args,active){
    const gate=Promise.withResolvers();
    gates.push({active,release:gate.resolve});
    await gate.promise;
    return {};
  }},()=>{},id=>used.push(id),true);
  const first=make(), second=make();
  const run=(handler,clientId,id,deadline)=>handler.handle({clientId,deadline,
    body:{jsonrpc:"2.0",id,method:"tools/call",params:{name:"sendMail"}}});
  const cancel=(clientId,requestId)=>first.handle({clientId,
    body:{jsonrpc:"2.0",method:"notifications/cancelled",params:{requestId}}});
  const a=run(first,"a",1), b=run(second,"b",1), c=run(first,"a","1");
  assert.equal((await run(first,"a",1)).body.error.code,-32600);
  await cancel("b",1);
  assert.ok(gates[0].active());
  assert.equal((await cancel("a",1)).status,202);
  assert.deepEqual(gates.map(g=>g.active()),[false,true,true]);
  second.close();
  assert.equal(gates[1].active(),false);
  const expired=run(first,"a",2,Date.now()-1);
  assert.equal(gates[3].active(),false);
  gates.forEach(g=>g.release());
  assert.deepEqual((await Promise.all([a,b,c,expired])).map(x=>x.body.error?.code),[-32000,-32000,undefined,-32000]);
  assert.deepEqual(used,["a"]);
  const next=run(first,"a",1);
  gates.at(-1).release();
  assert.ok((await next).body.result);
});
