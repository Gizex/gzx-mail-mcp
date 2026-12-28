import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { outbound } from "../dist/outbound.js";

const from = "me@example.org", to = "alex@example.org", messageId = "Id@example.org";
const draft = {from, to, body:"Test", subject:"Hello"};
const reply = {folderPath:"original", messageId:"parent@example.org", body:"Thanks"};
const sha256 = "a".repeat(64);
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
    dryRunCompose:args=>({...report,...(args.originalAction && {
      original:{sha256,action:args.originalAction, author:to, to, cc:[], attachments:[]}})}),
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

test("read-only previews do not advertise or inspect local files", async () => {
  const previews = (send,write) => outbound(assert.fail,"",send,write).filter(e=>e.tool.name!=="mail_receipt");
  const attachments = [join(tmpdir(),"local.txt")];
  for (const {tool,run} of previews(false,false)) {
    assert.ok(!("attachments" in tool.inputSchema.properties));
    const input = tool.name==="mail_send"?draft:tool.name==="mail_reply"?reply:{...reply,to};
    await assert.rejects(run({...input,attachments}),/permission/);
  }
  for (const {tool} of [...previews(true,false),...previews(false,true)])
    assert.ok("attachments" in tool.inputSchema.properties);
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
    await assert.rejects(mail_reply({...reply,...submit,confirmedOriginalSha256:sha256}));
    assert.ok(!calls.some(c=>c.name==="replyToMessage"));
  }
  const {mail_reply} = await fixture(t);
  await assert.rejects(mail_reply({...reply,from:to}),/original account/);
});

test("native reply targets only the original author and verifies both copies", async t=>{
  const {mail_reply,calls} = await fixture(t);
  const result = await mail_reply({...reply,...submit,confirmedOriginalSha256:sha256});
  assert.equal(result.deliveryVerified,true);
  assert.deepEqual(calls.find(c=>c.name==="replyToMessage").args,
    {...reply,expectedOriginalSha256:sha256,to,from:"id1",replyAll:false,isHtml:false,includeSignature:false,skipReview:true});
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
  await assert.rejects(mail_reply({...reply,...submit,confirmedOriginalSha256:sha256}),/Duplicate/);
  assert.ok(!calls.some(c=>c.name==="replyToMessage"));
});

test("HTML and signature choices survive preflight and submission, active content is refused", async t=>{
  const {mail_send,calls}=await fixture(t,{dryRunCompose:()=>({...report,isHtml:true})});
  const formatted={...draft,isHtml:true,includeSignature:true,body:'<p><b>Hello</b> <a href="https://example.org">link</a></p>'};
  for(const body of ['<img src="file:///foo">','<script>1</script>', '<p style="color:red">hi</p>', '<a href="javascript:1">x</a>'])
    await assert.rejects(mail_send({...formatted,body,...submit}),/Unsupported HTML/);
  await mail_send({...formatted,...submit});
  assert.deepEqual(calls.find(c=>c.name==="sendMail").args,
    {...formatted,from:identity.id,skipReview:true});
});

test("reply-all and redirected replies require the exact reviewed envelope, no native recipient expansion", async t=>{
  const redirected="team@example.org", cc=["bob@example.org","cal@example.org"];
  for(const replyAll of [false,true]) {
    const copies=replyAll ? cc : [];
    const args={...reply,replyAll};
    const {mail_reply,calls}=await fixture(t,{dryRunCompose:a=>({...report,
      recipients:{to:1,cc:copies.length,bcc:0},
      original:{sha256,action:a.originalAction,author:to,to:redirected,cc:copies,attachments:[]}})});
    const preview=await mail_reply(args);
    assert.deepEqual(preview.confirmedRecipients,[redirected,...copies]);
    assert.equal(preview.originalAuthor,to);
    await assert.rejects(mail_reply({...args,...submit}),/confirmedRecipients/);
    await assert.rejects(mail_reply({...args,...submit,confirmedRecipients:[to]}),/confirmedRecipients/);
    const result=await mail_reply({...args,...submit,confirmedOriginalSha256:preview.confirmedOriginalSha256,confirmedRecipients:preview.confirmedRecipients});
    assert.equal(result.status,"submitted");
    const sent=calls.filter(c=>c.name==="replyToMessage");
    assert.equal(sent.length,1);
    assert.equal(sent[0].args.replyAll,false);
    assert.equal(sent[0].args.to,redirected);
    assert.equal(sent[0].args.cc,copies.join(", ") || undefined);
  }
});

test("withheld, missing, conflicting and unverified originals cannot be replied to or forwarded",async t=>{
  for (const override of [
    {dryRunCompose:()=>report},
    {getMessageHeaders:()=>({...parent,encryptedContentWithheld:true})},
    {dryRunCompose:()=>({...report,wouldSucceed:false,blockers:["protected"]})},
    {dryRunCompose:()=>({...report,original:{sha256,action:"reply",author:from,to,cc:[],attachments:[]}})}
  ]){
    const {mail_reply,mail_forward,calls}=await fixture(t,override);
    await assert.rejects(mail_reply({...reply,...submit,confirmedOriginalSha256:sha256}));
    await assert.rejects(mail_forward({...reply,...submit,to}));
    assert.ok(!calls.some(c=>["forwardMessage","replyToMessage"].includes(c.name)));
  }
});

test("forward checks original attachment names separately from added files and shares the send ledger",async t=>{
  const attachments=[join(tmpdir(),"extra.txt")], originalAttachments=[{name:"source.pdf",size:null}];
  const {mail_forward,mail_send,calls}=await fixture(t,{
    dryRunCompose:a=>a.originalAction ? {...report,attachments:[{name:"extra.txt",size:5}],
      original:{sha256,action:"forward",attachments:originalAttachments}} : report,
    forwardMessage:()=>({success:true,message:"Forward sent with 2 attachment(s)",messageId})
  });
  const args={...reply,to,attachments};
  const preview=await mail_forward(args);
  assert.deepEqual(preview.originalAttachments,originalAttachments);
  for(const confirmedAttachments of [undefined,[],["other.txt"]])
    await assert.rejects(mail_forward({...args,...submit,confirmedAttachments}),/confirmedAttachments/);
  const result=await mail_forward({...args,...submit,confirmedOriginalSha256:preview.confirmedOriginalSha256,confirmedAttachments:preview.confirmedAttachments});
  assert.equal(result.status,"submitted");
  const sends=calls.filter(c=>c.name==="forwardMessage");
  assert.equal(sends.length,1);
  assert.deepEqual(sends[0].args.expectedOriginalAttachments,["source.pdf"]);
  assert.equal(sends[0].args.expectedOriginalSha256,sha256);
  assert.deepEqual(sends[0].args.attachments,attachments);
  await assert.rejects(mail_send({...draft,...submit}),/Duplicate/);
});

test("missing or stale source confirmation cannot submit or reserve the UUID",async t=>{
  for(const name of ["mail_reply","mail_forward"]) {
    const f=await fixture(t,{forwardMessage:()=>({success:true,message:"Forward sent with 0 attachment(s)",messageId})});
    const input=name==="mail_reply" ? reply : {...reply,to};
    const preview=await f[name](input);
    assert.equal(preview.confirmedOriginalSha256,sha256);
    for(const confirmedOriginalSha256 of [undefined,"b".repeat(64)])
      await assert.rejects(f[name]({...input,...submit,confirmedOriginalSha256}),/confirmedOriginalSha256/);
    assert.ok(!f.calls.some(c=>["replyToMessage","forwardMessage"].includes(c.name)));
    const result=await f[name]({...input,...submit,confirmedOriginalSha256:preview.confirmedOriginalSha256});
    assert.equal(result.status,"submitted");
  }
});

test("delivery distinguishes Junk from Inbox and rejects unrelated copies",async t=>{
  for(const match of [true,false]){
    const {mail_receipt}=await fixture(t,{
      listFolders:()=>[{accountId:"work",path:"sent",type:"sent"},{accountId:"home",path:"in",type:"inbox"},{accountId:"home",path:"spam",type:"junk"}],
      getMessageHeaders:({folderPath})=>folderPath==="sent" || (match && folderPath==="spam") ? header : {...header,recipients:"other@example.org"}
    });
    const result=await mail_receipt({from,to,messageId});
    assert.equal(result.inboxVerified,false);
    assert.equal(result.junkVerified,match);
    assert.equal(result.deliveryVerified,match);
  }
});
