import test from "node:test";
import assert from "node:assert/strict";
import { workflows } from "../dist/workflows.js";

const accountId="work";
const period={accountId,startDate:"2025-01-01T00:00:00+03:00",endDate:"2025-02-01T00:00:00+03:00"};
const me="me@example.org", colleague="colleague@example.org";
const msg=(id,day,body,extras={})=>({id:id+"@example.org",date:new Date(Date.UTC(2025,0,day)).toISOString(),
  body,author:colleague,recipients:me,subject:"Task",...extras});
const sent=(...args)=>({...msg(...args),author:me,recipients:colleague});
function fixture(input={}, overrides={}) {
  const fs={inbox:[],sent:[],...input};
  const calls=[];
  const call=async (name,args)=>{
    calls.push([name,args]);
    if (overrides[name]) return overrides[name](args);
    const {folderPath:path,maxResults,offset,query}=args;
    switch(name){
      case "listAccounts":return [{id:accountId,identities:[{email:me}]}];
      case "listFolders":return Object.keys(fs).map(type=>({accountId,type,path:type}));
      case "searchMessages": {
        const result=fs[path].filter(m=>!query || query==="subject:"+m.subject || query==="mid:<"+m.id+">")
          .sort((a,b)=>b.date.localeCompare(a.date));
        return {messages:result.slice(offset,offset+maxResults).map(m=>({...m,folderPath:path})),
          hasMore:result.length>offset+maxResults,folderRefresh:{updateConfirmed:true}};
      }
      case "searchByThread":return {thread:fs[path],truncated:false};
      case "batchGetMessageHeaders":return {headers:Object.fromEntries(fs[path].map(m=>[m.id,m]))};
      case "getMessages":
        assert.ok(args.messages.length<=5);
        return {messages:args.messages.map((ref,index)=>{
          const m=fs[ref.folderPath].find(m=>m.id===ref.messageId);
          return {...ref,index,body:args.bodyFormat==="markdown"?m.markdown:m.body};
        })};
      case "listCalendars":return [{id:"cal",disabled:false,supportsEvents:true}];
      case "listEvents":return [];
      default:throw new Error("Unexpected call "+name);
    }
  };
  const entries=workflows(call);
  return {calls,run:(name,args=period)=>entries.find(e=>e.tool.name===name).run(args)};
}

test("merged cursor pages preserve each mailbox position through ties and cross-page skips", async()=>{
  const inbox=Array.from({length:301},(_,i)=>msg("q"+i,i,""));
  const {run}=fixture({inbox,sent:[sent("tie",280,""),sent("another",45,"")]});
  const args={accountId,query:"",limit:80};
  const ids=[];
  let cursor;
  for(let i=0;i<6;i++){
    const result=await run("mail_search",{...args,cursor});
    assert.ok(result.providerConfirmed);
    assert.equal(result.partial,false);
    assert.deepEqual(result.warnings,[]);
    ids.push(...result.messages.map(m=>m.messageId));
    if (!result.hasMore) break;
    cursor=result.nextCursor;
  }
  assert.equal(ids.length,303);
  assert.equal(new Set(ids).size,303);
  assert.deepEqual((await run("mail_search",{...args,offset:210})).messages.map(m=>m.messageId),ids.slice(210,290));
  await assert.rejects(run("mail_search",{...args,cursor,folder:"sent"}));
  await assert.rejects(run("mail_search",{...args,cursor,offset:1}));
});

test("chronological thread pages support changed subjects in an explicit scan window", async()=>{
  const rows=Array.from({length:21},(_,i)=>msg("q"+i,i,"next",{references:"<shared@example.org>"}));
  const {run}=fixture({inbox:rows,sent:[sent("answer",22,"Yes",{subject:"Final",references:"<q20@example.org>"})]});
  const {startDate,endDate}=period;
  const args={accountId,messageId:rows[20].id,folderPath:"inbox",scanWindow:{startDate,endDate},limit:11};
  const first=await run("mail_thread",{...args,offset:0});
  assert.equal(first.nextOffset,11);
  assert.equal(first.partial,false);
  assert.deepEqual(first.warnings,[]);
  const second=await run("mail_thread",{...args,offset:first.nextOffset});
  assert.equal(second.hasMore,false);
  assert.equal(second.messages.at(-1).messageId,"answer@example.org");
  assert.equal(new Set([...first.messages,...second.messages].map(m=>m.messageId)).size,22);
});

test("review separates obligations from CC, self, quoted text, replies and notifications",async()=>{
  const {run,calls}=fixture({inbox:[
    msg("initial",2,"Where?"),
    msg("open",3,"Пришлите сводку завтра.\n> Пришлю к вечеру."),
    msg("thanks",5,"Thanks!",{references:"<promise@example.org>"}),
    msg("cc",6,"Please approve.",{recipients:colleague,ccList:me}),
    msg("j1",7,"Где задача?",{author:"Jira",subject:"Jira OPS-55"}),
    msg("j2",8,"Где задача?",{author:"Jira",subject:"Jira OPS-55"}),
    msg("g",8,"Merged",{author:"GitLab",subject:"!42"}),
    msg("private",9,"protected?",{encryptedContentWithheld:true,subject:"private subject"})
  ],sent:[
    sent("promise",3,"Проверю завтра.\nС уважением,\nОтправлю лишнее.",{references:"<initial@example.org>"}),
    sent("waiting",4,"Status?\nFrom: X\nI will call."),
    {...sent("self",5,"Hello?"),recipients:me}
  ]});
  const result=await run("mail_briefing",{...period,calendar:{startDate:period.startDate,endDate:period.endDate,timeZone:"UTC"}});
  assert.deepEqual(result.calendar.events,[]);
  assert.equal(result.notificationGroups.find(g=>g.kind==="Jira").count,2);
  assert.equal(result.notificationGroups.length,2);
  assert.equal(result.counts.withheld,1);
  assert.ok(result.partial);
  assert.doesNotMatch(JSON.stringify(result),/protected|private subject|лишнее|I will call/);
  assert.ok(calls.every(([n])=>!n.match(/send|update|save/i)));
  assert.deepEqual((await run("mail_unanswered")).items.map(i=>i.messageId),["j2@example.org","open@example.org"]);
  assert.deepEqual((await run("mail_waiting")).items.map(i=>i.messageId),["waiting@example.org"]);
  assert.deepEqual((await run("mail_followups")).items.map(i=>i.messageId),["waiting@example.org"]);
  const promises=await run("mail_commitments");
  assert.equal(promises.items.length,1);
  assert.equal(promises.items[0].latestInThread.messageId,"thanks@example.org");
  assert.equal(promises.items[0].messageLink,"mid:promise@example.org");
});

test("calendar failure keeps mail results and retries an HTML placeholder only as markdown", async()=>{
  const {run}=fixture({inbox:[msg("html",3,"To view this email message, open it in a program that understands HTML!",{
    markdown:"<email-content>Подскажите детали?</email-content>\n**От:** Someone\nPlease skip."
  })]}, {listEvents(){throw new Error("secret");}});
  const r=await run("mail_briefing",{...period,calendar:{startDate:period.startDate,endDate:period.endDate,timeZone:"UTC"}});
  assert.ok(r.partial);
  assert.doesNotMatch(JSON.stringify(r),/secret|skip|email-content/);
  assert.deepEqual(r.items[0].signals.requests,["Подскажите детали?"]);
});

test("reviews and digest exclude own visible accounts and aliases but preserve mixed To/Cc",async()=>{
  const personal="personal@example.org",alias="alias@example.org";
  const accounts=[{id:accountId,identities:[{email:me}]},
    {id:"other",identities:[{email:personal},{email:" ALIAS@EXAMPLE.ORG "}]}];
  const {run,calls}=fixture({
    inbox:[
      msg("fromSelf",1,"Status?",{author:'"Name, Self" <PERSONAL@example.org>'}),
      msg("foreign",2,"Where?",{author:personal+" <"+colleague+">"}),
      msg("ccOnly",3,"When?",{recipients:colleague,ccList:alias})
    ],
    sent:[
      {...sent("myself",4,"Status?"),recipients:personal,ccList:me},
      {...sent("alias",5,"Please answer."),recipients:'"Name, Self" <'+alias+'>'},
      {...sent("decoded",5,"Status?"),recipients:"Иванов, Иван <"+alias+">"},
      {...sent("mixed",6,"Status?"),recipients:colleague+", Last, First <"+personal+">"},
      {...sent("cc",7,"Status?"),recipients:alias,ccList:colleague},
      {...sent("display",8,"Status?"),recipients:personal+" <"+colleague+">"},
      {...sent("plus",9,"Status?"),recipients:"personal+unknown@example.org"}
    ]
  },{listAccounts:()=>accounts});
  for (const n of ["mail_waiting","mail_followups","mail_unanswered","mail_briefing","inbox_digest"]) {
    const r=await run(n,period);
    const ids=n==="inbox_digest" ? r.conversations.filter(c=>c.possibleUnanswered).map(c=>c.latest.messageId) :
      r.items.map(m=>m.messageId);
    const wanted=n==="mail_unanswered" ? ["foreign"] : ["plus","display","cc","mixed"];
    if (n==="inbox_digest" || n==="mail_briefing") wanted.push("foreign");
    assert.deepEqual(ids,wanted.map(id=>id+"@example.org"),n);
  }
  assert.ok(calls.filter(([name])=>name==="listFolders").every(([,a])=>a.accountId===accountId));
  assert.ok(calls.filter(([name])=>name==="searchMessages").every(([,a])=>a.fullRecipients===true));
  for (const [,a] of calls.filter(([name])=>name==="getMessages"))
    assert.ok(a.messages.every(m=>!["myself","alias","fromSelf"].some(id=>m.messageId===id+"@example.org")));
});

test("hidden addresses are not inferred, missing account identity information is reported",async()=>{
  const data={sent:[{...sent("check",3,"Can you help?"),recipients:"hidden@example.org"}]};
  const r=await fixture(data).run("mail_waiting");
  assert.equal(r.items.length,1);
  assert.equal(r.partial,false);
  for (const listAccounts of [
    ()=>{throw new Error("private detail");},
    ()=>[{id:"other",identities:[{email:"other@example.org"}]}]
  ]) {
    const result=await fixture(data,{listAccounts}).run("mail_waiting");
    assert.ok(result.partial);
    assert.equal(result.items.length,1);
    assert.doesNotMatch(JSON.stringify(result),/private detail|other@example.org/);
    assert.match(result.warnings.join(" "),/aliases/);
  }
});

test("large windows read additional pages and return verifiable candidate offsets", async()=>{
  const {run}=fixture({inbox:Array.from({length:201},(_,i)=>msg("msg"+i,i,"Reply?"))});
  const r=await run("mail_unanswered",{...period,limit:20});
  assert.equal(r.counts.bodies,201);
  assert.equal(r.nextOffset,20);
  assert.equal((await run("mail_unanswered",{...period,offset:200})).items[0].messageId,"msg0@example.org");
});

test("unconfirmed offline searches keep evidence and never claim fresh server data",async()=>{
  const {run}=fixture({}, {searchMessages:({folderPath})=>({
    messages:[{...msg("cached",1,""),folderPath}],hasMore:false,
    folderRefresh:{freshness:"offline",updateConfirmed:true}
  })});
  const r=await run("mail_search",{accountId,folder:"inbox",query:""});
  assert.equal(r.messages.length,1);
  assert.equal(r.providerConfirmed,false);
  assert.equal(r.partial,false);
  assert.match(r.warnings.join(" "),/offline/);
});

test("recheck protected messages on body fallback without reusing previous preview or subject",async()=>{
  const row=msg("secured",3,"",{preview:"secret preview?",subject:"secret subject"});
  const {run}=fixture({inbox:[row]}, {getMessages:({messages,bodyFormat})=>({messages:messages.map((r,index)=>({
    ...r,index,encryptedContentWithheld:bodyFormat==="markdown",
    body:bodyFormat==="text"?"To view this email message, open it in a program that understands HTML!":"secret body?"
  }))})});
  const r=await run("mail_briefing");
  assert.equal(r.counts.withheld,1);
  assert.doesNotMatch(JSON.stringify(r),/secret/);
  assert.deepEqual(r.items,[]);
});

test("followups exclude recent mail and boilerplate URL query strings",async()=>{
  const recent={...sent("now",4,"Can you check?"),date:new Date().toISOString()};
  const {run}=fixture({sent:[recent,sent("url",2,"https://example.org/?q=123")]});
  const input={...period,endDate:new Date().toISOString()};
  assert.equal((await run("mail_waiting",input)).items.length,1);
  assert.equal((await run("mail_followups",input)).items.length,0);
});
