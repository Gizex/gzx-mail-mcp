import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { prepare, dispatch, send } from "../dist/mail.js";

const input = {accountId:"work", identityId:"id2", from:"me@example.org",
  to:"test@example.net", subject:"Hello", body:"Test", requestId:crypto.randomUUID()};
const account = {id:"work",type:"owl",identities:[{id:"id2",email:input.from}]};
const report = {wouldSucceed:true,mode:"direct-send",resolvedIdentity:account.identities[0],
  recipients:{to:1,cc:0,bcc:0},isHtml:false,blockers:[],warnings:[],attachments:[]};
function mock(accounts, dry, submit) {
  return async (name,args) => {
    if (name === "listAccounts") return accounts;
    assert.deepEqual(args, {from:"id2",to:input.to,subject:"Hello",body:"Test",
      skipReview:true,isHtml:false,includeSignature:false});
    if (name === "dryRunCompose") return dry;
    assert.equal(name,"sendMail");
    return submit();
  };
}
test("strict inputs", () => {
  for (const patch of [{subject:"x\r\nBcc: x"},{to:"a@b.com,c@d.com"},{cc:input.from},{requestId:"x"}])
    assert.equal(send.safeParse({...input,...patch}).success,false);
});
test("wrong provider, ambiguous sender, identity switch, extra copies or review mode", async () => {
  for (const accounts of [[],[account,account],[{...account,type:"imap"}],[{...account,id:"other"}]])
    await assert.rejects(prepare(mock(accounts,report),input),/Expected/);
  for (const patch of [{resolvedIdentity:{id:"other",email:input.from}},
    {recipients:{to:1,cc:0,bcc:1}}, {mode:"review-window"}, {wouldSucceed:false}])
    await assert.rejects(prepare(mock([account],{...report,...patch}),input),/Preflight/);
});
test("one attempt per UUID across races and lost replies", async t => {
  const dir = await mkdtemp(join(tmpdir(),"gzx-test-"));
  t.after(()=>rm(dir,{recursive:true,force:true}));
  let calls = 0;
  const call = mock([account], report, () => { calls++; return {success:true,message:"Message sent"}; });
  const race = await Promise.allSettled([dispatch(call,input,dir),dispatch(call,input,dir)]);
  assert.equal(race.filter(r=>r.value?.status==="submitted").length,1);
  const next = {...input,requestId:crypto.randomUUID()};
  await assert.rejects(dispatch(mock([account],report,()=>{calls++; throw Error("timeout");}),next,dir),/unknown/);
  await assert.rejects(dispatch(call,next,dir),/Duplicate/);
  assert.equal(calls,2);
});
