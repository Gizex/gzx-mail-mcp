import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outbound } from "../dist/outbound.js";

const from = "me@example.org", to = "alex@example.org", messageId = "Id@example.org";
const draft = {from, to, body:"Test", subject:"Hello"};
const reply = {folderPath:"original", messageId:"parent@example.org", body:"Thanks"};
const submit = {dryRun:false, requestId:crypto.randomUUID()};
const identity = {id:"id1", email:from};
const accounts = [{id:"work", type:"owl", identities:[identity]},
  {id:"home", type:"imap", identities:[{id:"id2", email:to}]}];
const report = {wouldSucceed:true, mode:"direct-send", resolvedIdentity:identity, isHtml:false,
  recipients:{to:1,cc:0,bcc:0}, blockers:[], warnings:[], attachments:[]};
const header = {id:messageId, author:"Me <me@example.org>", recipients:to};
const parent = {id:reply.messageId, author:"Alex <alex@example.org>", subject:"Hello"};

async function fixture(t, overrides = {}, allow = true) {
  const dir = await mkdtemp(join(tmpdir(),"gzx-outbound-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  const calls = [];
  const methods = {
    listAccounts:()=>accounts,
    listFolders:()=>[{accountId:"work", path:"original", type:"inbox"},
      {accountId:"work", path:"sent", type:"sent"}, {accountId:"home", path:"received", type:"inbox"}],
    getMessageHeaders:args=>args.folderPath==="original" ? parent : header,
    refreshFolder:()=>({success:true}),
    dryRunCompose:()=>report,
    sendMail:()=>({success:true, message:"Message sent", messageId:"<Id@example.org>"}),
    replyToMessage:()=>({success:true, message:"Reply sent", messageId}),
    ...overrides
  };
  const entries = outbound(async (name,args)=>{
    calls.push({name,args});
    return methods[name](args);
  },dir,allow);
  return {calls,...Object.fromEntries(entries.map(e=>[e.tool.name,e.run]))};
}

test("preview only by default, validate request and permission before submitting", async t=>{
  for (const allow of [false,true]) {
    const {mail_send,mail_reply,calls} = await fixture(t,{},allow);
    assert.equal((await mail_send(draft)).status,"preview");
    assert.equal((await mail_reply(reply)).from,from);
    for (const patch of [{dryRun:false},{cc:to},{to:to+","+from},{from:"unknown@example.org"},
      {attachments:["relative.txt"]},...(!allow?[submit]:[])])
      await assert.rejects(mail_send({...draft,...patch}));
    assert.ok(!calls.some(c=>["sendMail","replyToMessage"].includes(c.name)));
  }
});

test("reject ambiguous identity, wrong account, ambiguous author and unexpected copies", async t=>{
  const more = {...accounts[0], identities:[identity,{id:"alias",email:"alias@example.org"}]};
  for (const override of [
    {listAccounts:()=>[...accounts,accounts[0]]},
    {listAccounts:()=>[more]},
    {getMessageHeaders:()=>({...parent,author:from+", "+parent.author})},
    {dryRunCompose:()=>({...report,recipients:{to:1,cc:0,bcc:1}})},
    {dryRunCompose:()=>({...report,resolvedIdentity:accounts[1].identities[0]})}
  ]) {
    const {mail_reply,calls} = await fixture(t,override);
    await assert.rejects(mail_reply({...reply,...submit}));
    assert.ok(!calls.some(c=>c.name==="replyToMessage"));
  }
  const {mail_reply} = await fixture(t);
  await assert.rejects(mail_reply({...reply,from:to}),/original account/);
});

test("native reply targets only the original author and verifies both copies", async t=>{
  const {mail_reply,calls} = await fixture(t);
  const result = await mail_reply({...reply,...submit});
  assert.equal(result.deliveryVerified,true);
  assert.deepEqual(calls.find(c=>c.name==="replyToMessage").args,
    {...reply,to,from:"id1",replyAll:false,isHtml:false,includeSignature:false,skipReview:true});
  assert.deepEqual(calls.filter(c=>c.name==="getMessageHeaders").slice(1).map(c=>c.args),
    [{folderPath:"sent",messageId},{folderPath:"received",messageId}]);
});

test("send preserves validated attachments and normalizes bracketed RFC ID", async t=>{
  const attachments = [join(tmpdir(),"test.txt")];
  const {mail_send,calls} = await fixture(t,{dryRunCompose:()=>({...report,attachments:[{name:"test.txt",size:3}]})});
  const result = await mail_send({...draft,attachments,...submit});
  assert.equal(result.messageId,messageId);
  assert.equal(result.deliveryVerified,true);
  assert.deepEqual(calls.find(c=>c.name==="sendMail").args.attachments,attachments);
});

test("receipt requires exact case-sensitive ID and matching sender and recipient", async t=>{
  for (const patch of [{id:messageId.toLowerCase()},{author:to},{recipients:from}]) {
    const {mail_receipt} = await fixture(t,{getMessageHeaders:args=>args.folderPath==="received" ?
      {...header,...patch} : header});
    const r = await mail_receipt({from,to,messageId});
    assert.equal(r.sentVerified,true);
    assert.equal(r.deliveryVerified,false);
  }
});

test("inconclusive verification never causes submission to fail or retry", async t=>{
  for (const override of [{sendMail:()=>({success:true,message:"Message sent"})},
    {refreshFolder:()=>{throw Error("unavailable");}}]) {
    const {mail_send,calls} = await fixture(t,override);
    const result = await mail_send({...draft,...submit});
    assert.equal(result.status,"submitted");
    assert.equal(result.deliveryVerified,false);
    assert.equal(calls.filter(c=>c.name==="sendMail").length,1);
  }
});

test("lost response reserves UUID across send and reply", async t=>{
  const {mail_send,mail_reply,calls} = await fixture(t,{sendMail:()=>{throw Error("timeout");}});
  await assert.rejects(mail_send({...draft,...submit}),/unknown/);
  await assert.rejects(mail_reply({...reply,...submit}),/Duplicate/);
  assert.ok(!calls.some(c=>c.name==="replyToMessage"));
});
