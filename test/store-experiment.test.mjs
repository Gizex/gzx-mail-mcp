import test from "node:test";
import assert from "node:assert/strict";
import {runInNewContext} from "node:vm";
import {buildExperiment} from "../scripts/experiment.mjs";
import {entries} from "../dist/catalog.js";

const source = buildExperiment();
const read = {full:true}, write = {...read,write:true}, send = {...read,send:true}, full = {...write,send:true};
function fixture(script=source,env={}) {
  const identity = {key:"id1",email:"user@example.test",fullName:"User"};
  const account = {key:"a",incomingServer:{type:"owl",prettyName:"Work"},identities:[identity],defaultIdentity:identity};
  const sandbox = {
    ExtensionCommon:{ExtensionAPI:class{}},Cu:{importGlobalProperties(){}},
    ChromeUtils:{importESModule(){return {MailServices:{accounts:{accounts:[account]}}};}},
    Ci:{},Services:{prefs:new Proxy({},{get(){throw Error("Unexpected preference read");}})},...env
  };
  const api = runInNewContext(script+";new gzxFull().getAPI().gzxFull",sandbox);
  return {
    api,
    async list(grants) {return (await api.rpc("tools/list",{},grants)).tools;},
    async call(grants,name,args={}) {
      const result = await api.rpc("tools/call",{name,arguments:args},grants);
      return JSON.parse(result.content[0].text);
    }
  };
}

test("native full-profile catalog agrees with server gates and never starts the legacy listener",async()=>{
  assert.doesNotMatch(source,/HttpServer|setSubstitution|extensions\.gzx-mail-mcp|__tbMcp|connectionInfo|httpd\.sys\.mjs/i);
  const {list,call,api}=fixture();
  for(const denied of [null,{}, {full:"true"}, {send:true,write:true}]) {
    await assert.rejects(list(denied));
    await assert.rejects(call(denied,"listAccounts",{full:true}));
  }
  await assert.rejects(api.rpc("unknown",{},full));
  const catalog=await list(full);
  assert.equal(catalog.length,58);
  for(const scope of [read,write,send,full]){
    const enabled=Array.from(await list(scope),t=>t.name);
    const expected=entries(catalog,scope,async()=>{},"").map(e=>e.tool.name);
    assert.deepEqual(enabled,expected);
    assert(!enabled.includes("displayMessage"));
  }
  const accounts=await call(read,"listAccounts");
  assert.equal(accounts[0].type,"owl");
  assert.equal(accounts[0].identities[0].id,"id1");
});

test("native full-profile RPC denies ungranted writes, notifications, export and interaction",async()=>{
  const {call}=fixture();
  const ref={messageId:"a@example.test",folderPath:"inbox"};
  for(const name of ["deleteEvent","respondToInvitation","applyFilters","updateFilter","updateEvent"]){
    for(const scope of [read,send,write])await assert.rejects(call(scope,name),/Not permitted/);
  }
  for(const name of ["sendMail","replyToMessage","forwardMessage"])
    await assert.rejects(call(write,name,{skipReview:true}),/Not permitted/);
  await assert.rejects(call(send,"createContact"),/Not permitted/);
  await assert.rejects(call(full,"displayMessage",ref),/Not permitted/);
  await assert.rejects(call(full,"__proto__"),/Not permitted/);
  await assert.rejects(call(full,"listAccounts",{write:true}),/Invalid or unauthorized/);
  await assert.rejects(call(read,"getMessage",{...ref,saveAttachments:"true"}),/Invalid or unauthorized/);
  await assert.rejects(call(send,"getMessages",{messages:[ref],saveAttachments:true}),/Invalid or unauthorized/);
  await assert.rejects(call(write,"saveDraft",{sendAt:"2030-11-06T11:00:00Z"}),/Invalid or unauthorized/);
  await assert.rejects(call(write,"createEvent",{title:"Test",startDate:"2030-11-06T11:00:00Z",
    skipReview:true,attendees:[{email:"person@example.test"}]}),/Invalid or unauthorized/);
  const draft={to:"a@example.test",subject:"title",body:"text"};
  assert.match((await call(full,"sendMail",draft)).error,/Headless/);
  assert.match((await call(full,"sendMail",{...draft,skipReview:true,from:"wrong"})).error,/identity/);
});

test("clearing full-profile permission discards an in-flight result",async()=>{
  const {api,call}=fixture();
  const pending=call(full,"listAccounts");
  await api.clear();
  await assert.rejects(pending,/revoked/);
});

test("read-only dryRunCompose accepts inline data but blocks file paths before inspection",async()=>{
  const draft={to:"a@example.test",subject:"title",body:"text"};
  const inline={name:"example.txt",base64:"YWJj"};
  // Stop at the compose boundary. Never touch a real path in this test.
  const {list,call}=fixture(source.replace("return dryRunCompose(args);","return { attachments: args.attachments };"));
  const [preview]=entries((await list(read)).filter(t=>t.name==="dryRunCompose"),read,
    (name,args)=>call(read,name,args),"");
  assert.equal(preview.tool.inputSchema.properties.attachments.items.type,"object");
  for(const attachments of [["/local/example.txt"],[inline,"/local/example.txt"],'["/local/example.txt"]']){
    await assert.rejects(preview.run({...draft,attachments}),/permission/);
    await assert.rejects(call(read,"dryRunCompose",{...draft,attachments,skipReview:true}),/Invalid or unauthorized/);
  }
  assert.deepEqual(await preview.run({...draft,attachments:[inline]}),{attachments:[inline]});
  for(const grants of [write,send]){
    const [allowed]=entries((await list(grants)).filter(t=>t.name==="dryRunCompose"),grants,
      (name,args)=>call(grants,name,args),"");
    assert.ok(allowed.tool.inputSchema.properties.attachments.items.oneOf.some(b=>b.type==="string"));
    const attachments=["/local/example.txt"];
    assert.deepEqual(await allowed.run({...draft,attachments}),{attachments});
  }
});

test("MIME source follows the native encryption gate even without write or send",async()=>{
  const ref={messageId:"fixture@example.test",folderPath:"inbox"};
  const message={messageId:ref.messageId,subject:"private",getUint32Property:()=>0};
  const mock={msgHdr:message};
  // Replace just Thunderbird I/O. Exercise the real dispatch, classification,
  // privacy guard, batch recheck, and response serialization in the built code.
  const script=source.replace("return async (method, params) => {",[
    "findMessage=async()=>mock;",
    "readCompleteRawMessage=async()=>mock.raw;",
    "getUserTags=()=>[];",
    "return async (method, params) => {"
  ].join("\n"));
  const {call}=fixture(script,{mock,Ci:{nsITimer:{}},
    Cc:{"@mozilla.org/timer;1":{createInstance:()=>({initWithCallback(){},cancel(){}})}}});
  const readRaw=()=>call(read,"getMessage",{...ref,rawSource:true});
  const header="Message-ID: <fixture@example.test>\r\nContent-Type: ";
  mock.raw=header+"text/plain\r\n\r\nordinary\r\n";
  assert.equal((await readRaw()).rawSource,mock.raw);
  for (const content of ["application/pkcs7-mime\r\n\r\nopaque","text/plain\r\n\r\n-----BEGIN PGP MESSAGE-----",
    "multipart/encrypted; boundary=x\r\n\r\nopaque","text/plain\r\n\r\nbroken\rline"]) {
    mock.raw=header+content+"\r\n";
    const row=await readRaw();
    assert.equal(row.encryptedContentWithheld,true);
    assert.equal(row.rawSource,undefined);
    assert.doesNotMatch(row.body,/Enable/);
    const batch=await call(full,"getMessages",{messages:[ref],rawSource:true});
    assert.equal(batch.messages[0].encryptedContentWithheld,true);
    assert.equal(batch.messages[0].rawSource,undefined);
  }
});
