import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

const read = file => readFileSync(new URL("../extension/" + file, import.meta.url), "utf8");
const setup = new Function("env", `
  const {MailServices,getAccessibleAccounts,getEnabledCalendars} = env;
  const cal={dtz:{jsDateToDateTime:d=>d}}, Ci={calIFreeBusyInterval:{BUSY_ALL:15}};
  const ChromeUtils={generateQI:()=>()=>{}};
  const isAddressBookAccessRestricted=()=>false,isPrivacyScopeRestricted=()=>false,PREF_ALLOW_ALL_CALENDARS="";
  const getContactCardProperty=(card,field)=>card[field]||"";
  const refreshTimer=()=>({cancel(){}});
  ${read("exchange.js")}
  return async function(name,args){switch(name){${read("exchange-dispatch.inc")}}}
`);
const args = { accountId:"account1", email:"room@example.org", startDate:"2026-01-01T00:00Z", endDate:"2026-01-02T00:00Z" };
function fixture() {
  const server = {key:"s1",type:"owl",getBoolValue:()=>false, rootFolder:{subFolders:[]}};
  const account = {key:"account1",defaultIdentity:{email:"owner@example.org"},incomingServer:server};
  const books=[], calendars=[];
  const call = setup({
    MailServices:{accounts:{accounts:[account],findServerByURI:uri=>uri.server},ab:{directories:books}},
    getAccessibleAccounts:()=>[account],
    getEnabledCalendars:()=>calendars,
  });
  return {server,books,calendars,call};
}

test("all Exchange schemas dispatch and reject inaccessible accounts", async () => {
  const tools = new Function("return ["+read("exchange-tools.inc")+"]")();
  assert.equal(tools.length,3);
  const {call}=fixture();
  for(const tool of tools) {
    assert.equal(tool.crud,"read");
    assert.ok((await call(tool.name,{...args,query:"room",accountId:"blocked"})).error);
  }
});

test("GAL uses one secure domain provider and fails closed on ambiguity", async () => {
  const {books,call,server}=fixture();
  let calls=0;
  const book={isRemote:true,isSecure:true,URI:"searchaddr://abc",dirName:"example.org GAL",
    search(_,query,listener) {
      calls++;
      assert.equal(query,"room");
      listener.onSearchFoundCard({displayName:"Room",primaryEmail:args.email});
      listener.onSearchFinished(0,false);
    }};
  books.push(book);
  const lookup=()=>call("searchExchangeDirectory",{accountId:args.accountId,query:"room"});
  const remote=await lookup();
  assert.equal(remote.results[0].email,args.email);
  assert.equal(remote.truncated,true);
  books.push({...book});
  assert.ok((await lookup()).error);
  server.getBoolValue=()=>true;
  server.getStringValue=()=>"local";
  books.push({UID:"local",childCards:[{displayName:"Room One"},{displayName:"Other"}]});
  assert.equal((await lookup()).results[0].name,"Room One");
  assert.equal(calls,1);
});

test("free/busy clips sparse results, preserves uncertainty and filters wrong account",async()=>{
  const {calendars,server,call}=fixture();
  let items=[], calls=0;
  const provider={getFreeBusyIntervals(address,start,end,mask,listener){
    calls++;
    assert.equal(address,"mailto:"+args.email);
    listener.onResult({status:0},items);
  }};
  const calendar={type:"owl",uri:{filePath:"/",server},wrappedJSObject:{mUncachedCalendar:{QueryInterface:()=>provider}}};
  calendars.push({...calendar,uri:{filePath:"/",server:{key:"s2"}}});
  const lookup=extra=>call("getExchangeFreeBusy",{...args,...extra});
  assert.ok((await lookup()).error);
  calendars.push(calendar);
  assert.ok((await lookup({email:"a@b.c?x=1"})).error);
  assert.ok((await lookup({endDate:"2026-03-03T00:00Z"})).error);
  assert.equal(calls,0);
  assert.equal((await lookup()).gaps,"unconfirmed");
  items=[{freeBusyType:4,interval:{start:{nativeTime:0},end:{nativeTime:Date.parse(args.endDate)*1000}}}];
  const result=await lookup();
  assert.equal(result.intervals[0].status,"outOfOffice");
  assert.equal(result.intervals[0].startDate,"2026-01-01T00:00:00.000Z");
  items=null;
  assert.ok((await lookup()).error);
});

test("only mounted shared roots are listed",async()=>{
  const {server,call}=fixture();
  server.rootFolder.subFolders=["Inbox","ImapOtherUser"].map(type=>({
    getStringProperty:k=>k==="FolderType"?type:args.email, URI:"owl://example/"+type,
  }));
  const {mailboxes}=await call("listExchangeSharedMailboxes",args);
  assert.equal(mailboxes.length,1);
  assert.equal(mailboxes[0].email,args.email);
});
