import test from "node:test";
import assert from "node:assert/strict";
import { workflows } from "../dist/workflows.js";

const folders = [
  {accountId:"a",path:"in",type:"inbox"}, {accountId:"a",path:"out",type:"sent"},
  {accountId:"b",path:"other",type:"inbox"}
];
const item = (id,day,references="") => ({id,subject:"Project",date:"2026-02-0"+day+"T11:00:00Z",
  references, inReplyTo:"",threadId:0,author:"Tester",preview:"Summary"});
const data = {
  in:[item("A",1),item("C",3)],
  out:[item("B",2,"<A>")],
  other:[item("A",4)]
};
const bodies = {A:"Ready?", B:"Пришлю завтра. Подтвердите срок?\n-- \nСделаю сегодня.",
  C:"Подскажите статус?\nOn Tuesday Bob wrote:\nI will call tomorrow."};
async function backend(name,{folderPath:path,messages,offset,includeSubfolders,bodyFormat}) {
  switch (name) {
    case "listAccounts": return ["a","b"].map(id=>({id,identities:[{email:id+"@example.org"}]}));
    case "listFolders": return folders;
    case "searchMessages":
      assert.equal(offset,0);
      assert.equal(includeSubfolders,false);
      return {messages:data[path].map(row=>({...row,folderPath:path})),hasMore:false};
    case "batchGetMessageHeaders": return {headers:Object.fromEntries(data[path].map(row=>[row.id,row]))};
    case "getMessages":
      assert.equal(bodyFormat,"text");
      return {messages:messages.map((ref,index)=>({...ref,index,body:bodies[ref.messageId]}))};
    case "searchByThread": return {thread:data[path],truncated:false};
    default: throw new Error("Unexpected call");
  }
}
const run = (name,args,call=backend) => workflows(call).find(w=>w.tool.name===name).run(args);

test("search scopes exact folders, rejects foreign folders, caps merged results",async()=>{
  const result = await run("mail_search",{query:"",limit:2});
  assert.deepEqual(result.messages.map(m=>m.folderPath),["other","in"]);
  assert.ok(result.untrusted && result.hasMore && result.nextCursor);
  assert.equal(result.partial,false);
  assert.deepEqual(result.warnings,[]);
  await assert.rejects(run("mail_search",{accountId:"a",folderPath:"other",query:""}));
  await assert.rejects(run("mail_search",{query:"mid:A",searchBody:true}));
  const exact = await run("mail_search",{accountId:"a",folder:"sent",query:""});
  assert.deepEqual(exact.messages.map(m=>m.messageId),["B"]);
});

test("thread separates same-subject candidates and keeps the exact anchor",async()=>{
  const args = {accountId:"a",folderPath:"in",messageId:"<A>"};
  const result = await run("mail_thread",args);
  assert.deepEqual(result.messages.map(m=>m.messageId),["A","B"]);
  assert.deepEqual(result.related.map(m=>m.messageId),["C"]);
  assert.deepEqual(result.messages[1].references,["A"]);
  const capped = await run("mail_thread",{...args,limit:1});
  assert.equal(capped.messages[0].messageId,"A");
  assert.equal(capped.partial,false);
  assert.ok(capped.hasMore && capped.nextOffset===1);
  assert.deepEqual(capped.warnings,[]);
});

test("digest isolates identical IDs across accounts, ignores quotes and signatures",async()=>{
  const result = await run("inbox_digest",{});
  const [other,incoming,sent] = result.conversations;
  assert.equal(other.latest.accountId,"b");
  assert.equal(other.observedMessages,1);
  assert.equal(incoming.possibleUnanswered,"waiting_for_me");
  assert.deepEqual(incoming.latest.signals.commitments,[]);
  assert.deepEqual(incoming.latest.signals.deadlines,[]);
  assert.equal(sent.observedMessages,2);
  assert.equal(sent.possibleUnanswered,"waiting_for_them");
  assert.deepEqual(sent.latest.signals.commitments,["Пришлю завтра."]);
  assert.ok(sent.latest.signals.deadlines.includes("Пришлю завтра."));
  assert.equal((await run("inbox_digest",{accountId:"a"})).partial,false);
});

test("partial failures surface without leaking errors or mixing body references",async()=>{
  const result = await run("inbox_digest",{accountId:"a"},async(name,args)=>{
    if (args.folderPath==="out") throw new Error("sensitive error");
    if (name==="getMessages") return {messages:[{index:0,folderPath:"other",messageId:"C",body:"sensitive body"}]};
    return backend(name,args);
  });
  assert.ok(result.partial);
  assert.match(result.warnings.join(" "),/sent search failed/);
  assert.equal(result.conversations[0].latest.source,"preview");
  assert.doesNotMatch(JSON.stringify(result),/sensitive/);
});

test("backend truncation is partial even during ordinary pagination with confirmed freshness",async()=>{
  const result=await run("mail_search",{accountId:"a",folder:"inbox",query:"",limit:1},async(name,args)=>{
    if (name==="searchMessages") return {messages:[{...item("C",3),folderPath:"in"}],
      hasMore:true,truncated:true,folderRefresh:{updateConfirmed:true}};
    return backend(name,args);
  });
  assert.ok(result.partial && result.hasMore && result.providerConfirmed);
  assert.match(result.warnings.join(" "),/incomplete search/);
  const thread=await run("mail_thread",{accountId:"a",folderPath:"in",messageId:"A",limit:1},async(name,args)=>{
    if (name==="searchByThread") return {thread:data.in,truncated:true};
    return backend(name,args);
  });
  assert.ok(thread.partial && thread.hasMore);
});

test("a later encrypted body refusal suppresses previously cached previews",async()=>{
  const result = await run("inbox_digest",{accountId:"a"},async(name,args)=>{
    if (name==="getMessages") return {messages:args.messages.map((ref,index)=>({
      ...ref,index,encryptedContentWithheld:true,body:"protected"
    }))};
    return backend(name,args);
  });
  assert.ok(result.partial);
  assert.doesNotMatch(JSON.stringify(result),/Project|Summary|protected/);
});
