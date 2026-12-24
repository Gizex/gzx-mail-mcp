import test from "node:test";
import assert from "node:assert/strict";
import vm from "node:vm";
import {readFileSync} from "node:fs";
import {workflows} from "../dist/workflows.js";

const source = readFileSync(new URL("../store/mail.js",import.meta.url),"utf8");
function fixture() {
  const inbox = {id:"a://Inbox",accountId:"a",name:"Inbox",specialUse:["inbox"]};
  const sent = {...inbox,id:"a://Sent",specialUse:["sent"]};
  const denied = {...inbox,id:"b://Inbox",accountId:"b"};
  const virtual = {...inbox,id:"a://Virtual",isVirtual:true};
  const folders = [inbox,sent,denied,virtual];
  const rows = [1,2,3].map(id => ({id,folder:inbox,date:new Date("2026-12-0"+(4-id)+"T12:00:00Z"),
    author:"user@example.org",recipients:["me@example.org"],ccList:[],size:1024,
    subject:"Cached private subject",headerMessageId:id+"@local",read:false,flagged:true}));
  const part = {contentType:"text/plain",body:"Could you check?"};
  const root = {contentType:"message/rfc822",parts:[part],decryptionStatus:"none"};
  const attempts = [];
  const browser = {
    accounts:{list:async()=>["a","b"].map(id=>({id,identities:[{id,email:"me@example.org",signature:"secret"}]}))},
    folders:{get:async id=>folders.find(f=>f.id===id),query:async()=>folders,
      getFolderInfo:async()=>({totalMessageCount:3,unreadMessageCount:2})},
    messages:{
      list:async id=>id===inbox.id ? {messages:rows.slice(0,1),id:"more"} : {messages:[]},
      continueList:async()=>({messages:rows.slice(1)}), abortList:async()=>{},
      query:async q=>({messages:rows.filter(row=>row.headerMessageId===q.headerMessageId)}),
      get:async id=>rows.find(row=>row.id===id),
      getFull:async(id, options)=>{
        assert.equal(options.decrypt,false);
        attempts.push(id);
        return {...root,headers:{"message-id":["<"+id+"@local>"],subject:["Topic"],references:["<4@local>"]}};
      }
    },
    messengerUtilities:{convertToPlainText:async html=>html.replace(/<[^>]*>/g,"")}
  };
  const ctx = {browser,setTimeout,clearTimeout};
  vm.runInNewContext(source,ctx);
  const grants = {accountIds:["a"]};
  const call = (name,args={},scope=grants)=>ctx.GzxMail.call(name,args,scope);
  return {browser,rows,root,part,attempts,call,ref:{folderPath:inbox.id,messageId:"1@local"}};
}

test("store mail denies unknown grants, virtual folders, moved messages and ambiguous IDs",async()=>{
  const {call,rows,ref,attempts,browser}=fixture();
  await assert.rejects(call("listAccounts",{},{accountIds:[]}));
  const accounts=await call("listAccounts");
  assert.equal(accounts.length,1);
  assert.equal(accounts[0].identities[0].signature,undefined);
  assert.equal((await call("listFolders")).length,2);
  for (const folderPath of ["b://Inbox","a://Virtual","no"]) {
    await assert.rejects(call("getMessage",{...ref,folderPath}));
  }
  for (const option of ["saveAttachments","includeInlineImages","rawSource"]) {
    await assert.rejects(call("getMessage",{...ref,[option]:true}));
  }
  await assert.rejects(call("searchMessages",{...ref,searchBody:true}));
  rows.push({...rows[0]});
  await assert.rejects(call("getMessage",ref));
  rows.pop();
  await assert.rejects(call("getMessage",{...ref,folderPath:"a://Sent"}));
  assert.deepEqual(attempts,[]);
  browser.messages.get=async()=>({...rows[0],folder:{...rows[0].folder,accountId:"b"}});
  await assert.rejects(call("getMessage",ref));
});

test("store mail withholds encrypted, malformed, protected and unverifiable messages",async()=>{
  const {call,ref,root,part}=fixture();
  for (const status of ["skipped","fail","success",undefined]) {
    root.decryptionStatus=status;
    const item=await call("getMessage",ref);
    assert.equal(item.encryptedContentWithheld,true);
    assert.equal(item.subject,undefined);
    assert.equal(item.body,undefined);
    const page=await call("searchMessages",{folderPath:ref.folderPath,query:"subject:private"});
    assert.equal(page.messages.length,0);
  }
  root.decryptionStatus="none";
  for (const bad of [{contentType:"application/pkcs7-mime"},{contentType:"multipart/encrypted"},
    {contentType:"message/rfc822"},{...part,body:"-----BEGIN PGP MESSAGE-----"},{...part,headers:{"content-type":["text/plain; protected-headers=v1"]}}]) {
    root.parts=[{contentType:"multipart/mixed",parts:[part,bad]}];
    assert.equal((await call("getMessage",ref)).encryptedContentWithheld,true);
  }
});

test("store mail verifies original headers, pages, batches and text-only HTML output",async()=>{
  const {call,ref,root,attempts}=fixture();
  const page=await call("searchMessages",{folderPath:ref.folderPath,query:"from:user",maxResults:1,offset:1});
  assert.equal(page.hasMore,true);
  assert.equal(page.messages[0].subject,"Topic");
  assert.equal(page.messages[0].id,"2@local");
  const before=attempts.length;
  const args={folderPath:ref.folderPath,messageIds:["2@local"]};
  assert.equal((await call("batchGetMessageHeaders",args)).headers["2@local"].references,"<4@local>");
  assert.equal(attempts.length,before);
  await call("batchGetMessageHeaders",args);
  assert.equal(attempts.length,before+1);
  root.parts=[{contentType:"text/html",body:"<p>Question?</p>"}];
  const batch=await call("getMessages",{messages:[ref,{...ref,folderPath:"b://Inbox"}]});
  assert.equal(batch.messages[0].body,"Question?");
  assert.ok(batch.messages[1].error);
});

test("store mail works through the actual review and search helpers",async()=>{
  const {call}=fixture();
  const tools=workflows(call);
  const run=(name,args)=>tools.find(e=>e.tool.name===name).run(args);
  const result=await run("mail_search",{accountId:"a",query:"mid:<2@local>"});
  assert.equal(result.messages[0].messageId,"2@local");
  const digest=await run("inbox_digest",{accountId:"a"});
  assert.equal(digest.conversations[0].latest.excerpt,"Could you check?");
  assert.equal(digest.providerConfirmed,false);
});
