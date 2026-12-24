import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

// Run the packaged preflight decision code with simulated Thunderbird services.
const source = readFileSync("extension/mcp_server/parts/outgoing.inc","utf8");
const previewCode = source.slice(source.indexOf("function dryRunCompose("),source.indexOf("// BEGIN DRAFT HELPERS"));
const author = "sender@example.org", me = "me@example.org", target = "help@example.org";
const sha256 = "a".repeat(64);
const args = {originalMessageId:"source@example.org",originalFolderPath:"inbox",skipReview:true,
  originalAction:"replyAll",to:author};
const headers = {from:[author], "reply-to":[target], to:[me+", bob@example.org"],
  cc:["BOB@example.org, "+author+", "+target+", alice@example.org"], bcc:["hidden@example.org"]};

function fixture(overrides={}) {
  const services = {
    findMessage:async()=>({msgHdr:{messageId:args.originalMessageId}}),
    getMessageReadAccessError:()=>null,
    getDirectSendOriginal:async()=>({headers, sha256, quoted:{body:"Private original"}}),
    getAccessibleAccounts:()=>[{identities:[{email:me}]}],
    MailServices:{headerParser:{parseEncodedHeaderW:value=>value.split(", ").map(email=>({email}))}},
    getForwardAttachmentDescs:()=>({descs:[{name:"report.pdf",size:18,url:"private://file"}]}),
    composeMail:(input,opts)=>{assert.ok(opts.dryRun);return {wouldSucceed:true,to:input.to,cc:input.cc};},
    ...overrides
  };
  return new Function(...Object.keys(services),previewCode+"\nreturn dryRunCompose;")(...Object.values(services));
}

test("extension reply-all removes duplicate, self, sender and hidden copies without returning message text", async()=>{
  const result=await fixture()(args);
  assert.equal(result.to,target);
  assert.equal(result.cc,"bob@example.org, alice@example.org");
  assert.deepEqual(result.original,{sha256,author,to:target,cc:["bob@example.org","alice@example.org"],action:"replyAll",attachments:[]});
  assert.doesNotMatch(JSON.stringify(result),/Private original|hidden/);
});

test("extension refuses ambiguous Reply-To, protected originals and revoked permissions",async()=>{
  for(const options of [
    {getDirectSendOriginal:async()=>({headers:{...headers,"reply-to":[target,author]}})},
    {getDirectSendOriginal:async()=>({headers:{...headers,"reply-to":[author+", "+target]}})},
    {getDirectSendOriginal:async()=>({error:"Protected original"})},
    {getMessageReadAccessError:name=>name==="getMessage" ? "No read access" : null},
    {findMessage:async()=>({msgHdr:{messageId:"different@example.org"}})}
  ]) {
    assert.equal((await fixture(options)(args)).wouldSucceed,false);
  }
});

test("extension forward exposes attachment metadata only",async()=>{
  const result=await fixture()({...args,originalAction:"forward"});
  assert.deepEqual(result.original,{sha256,action:"forward",attachments:[{name:"report.pdf",size:18}]});
  assert.doesNotMatch(JSON.stringify(result),/private/i);
});

test("direct-send size plan includes the signature, quote, local files and inherited original files",()=>{
  const planCode=source.slice(source.indexOf("function quotedSizePlan("),source.indexOf("function prepareCompose("));
  const {quotedSizePlan,checkAutomaticCopies}=new Function("buildDirectQuotedBody","customHeaderLines",planCode+
    "\nreturn {quotedSizePlan,checkAutomaticCopies};")(args=>args.body+" signed "+args.originalBody,()=>[]);
  const plan=quotedSizePlan({body:"Hello",to:target},{},false,{messageId:"source@example.org"},
    {quoted:{body:"original text"}},true,[{size:5}],[],[{size:123},{size:undefined}],1200);
  assert.equal(plan.body,"Hello signed original text");
  assert.equal(plan.inheritedRawBytes,1200);
  assert.equal(plan.attachments.length,3);
  assert.ok(plan.headers.includes(target));
  assert.doesNotThrow(()=>checkAutomaticCopies({doCc:false,doCcList:me}));
  assert.throws(()=>checkAutomaticCopies({doCc:true,doCcList:me}),/Automatic copies/);
  assert.throws(()=>checkAutomaticCopies({doBcc:true,doBccList:me}),/Automatic copies/);
});
