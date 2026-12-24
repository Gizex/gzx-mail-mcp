import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {health, insights, messageLink} from "../dist/insights.js";

const source = path => readFileSync("extension/mcp_server/"+path,"utf8");
const section=(s,start,end)=>s.slice(s.indexOf(start),s.indexOf(end,s.indexOf(start)));
const api=source("api.js");
const folders=source("parts/folders.inc");
const search=source("parts/search.inc");
const read=source("parts/read.inc");

// Run the actual Experiment synchronization and search code against a provider
// that emits FolderLoaded, changes local counts, but supplies no update URL.
function fixture() {
  const listeners=new Set();
  let total=5, enabled=true;
  const folder={URI:"owl://fixture/Inbox",server:{type:"owl"},flags:0,
    getTotalMessages:()=>total,getNumUnread:()=>1,
    updateFolder(){
      total++;
      for(const l of listeners) l.onFolderEvent(folder,"FolderLoaded");
    }};
  const Services={io:{offline:false},tm:{dispatchToMainThread:queueMicrotask}};
  const env={Services, ChromeUtils:{generateQI:()=>()=>{}},
    Ci:{nsIFolderListener:{},nsMsgFolderFlags:{}},MailServices:{mailSession:{
      AddFolderListener:l=>listeners.add(l),RemoveFolderListener:l=>listeners.delete(l)
    }},
    isToolEnabled:name=>name!=="refreshFolder" || enabled,isFolderAccessible:()=>true,
    getAccessibleFolder:()=>({folder}),refreshImapFolderSync:()=>{},
    SEARCH_TIME_BUDGET_MS:20000,MAX_SEARCH_RESULTS_CAP:500,SEARCH_SYNC_TIMEOUT_MS:5000,
    searchTimeExpired:()=>false,scanFolderCooperatively:async()=>({complete:true}),
    finishSearchResults:(...args)=>args[6].folderRefresh};
  const backend=new Function(...Object.keys(env),[
    section(api,"// BEGIN BOUNDED REFRESH HELPERS","function refreshTimer"),
    "function refreshTimer(ms, cb){const id=setTimeout(cb,ms);return {cancel:()=>clearTimeout(id)}}",
    section(api,"async function waitForRefresh","// END BOUNDED REFRESH HELPERS"),
    section(folders,"// BEGIN REFRESH FOLDER TOOL","// END REFRESH FOLDER TOOL"),
    section(search,"// BEGIN MESSAGE SEARCH","// END MESSAGE SEARCH"),
    "return {refreshFolder, searchMessages, folderFreshness};"
  ].join("\n"))(...Object.values(env));
  const call=async(name,args)=>{
    if(name==="listAccounts") return [{id:"a",type:"owl",identities:[{id:"id",email:"user@example.org"}]}];
    if(name==="listFolders") return [{path:folder.URI,type:"inbox",accountId:"a",totalMessages:total,
      unreadMessages:1,offline:Services.io.offline}];
    assert.equal(name,"refreshFolder");
    return backend.refreshFolder(args.folderPath,args.timeoutMs);
  };
  return {backend,call,folder,Services,listeners,disable:()=>{enabled=false;}};
}

test("Owl FolderLoaded changes local counts without proving a server sync",async()=>{
  const f=fixture();
  const [result]=await health(f.call,"a",f.folder.URI);
  assert.equal(result.status,"loaded");
  assert.equal(result.totalBefore,5);
  assert.equal(result.totalAfter,6);
  assert.equal(result.netMessageDelta,1);
  assert.equal(result.providerConfirmed,false);
  assert.equal(result.freshness,"unconfirmed");
  assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  assert.equal(f.listeners.size,0);
  const confirmed={status:"loaded",updateConfirmed:true};
  assert.equal(f.backend.folderFreshness(f.folder,confirmed).updateConfirmed,false);
  assert.equal(f.backend.folderFreshness({server:{type:"imap"}},confirmed).updateConfirmed,true);
  f.Services.io.offline=true;
  assert.equal((await health(f.call,"a"))[0].freshness,"offline");
  assert.equal(f.folder.getTotalMessages(),6);
  await assert.rejects(health(f.call,undefined,f.folder.URI));
});

test("scoped Owl search reports cache-only pages, offline and disabled refresh",async()=>{
  const f=fixture();
  const page=n=>f.backend.searchMessages("",f.folder.URI,null,null,20,n);
  assert.equal((await page(0)).status,"loaded");
  assert.equal((await page(20)).status,"cache");
  f.Services.io.offline=true;
  assert.equal((await page(0)).freshness,"offline");
  f.Services.io.offline=false;
  f.disable();
  assert.equal((await page(0)).status,"cache");
  assert.equal(f.folder.getTotalMessages(),6);
});

test("portable mid: links escape delimiters, preserve case and omit unsafe IDs",()=>{
  const link=new Function("ChromeUtils",section(read,"function thunderbirdMessageLink","function getMessage")+
    "return thunderbirdMessageLink;")({importESModule:()=>({MailUtils:{
      constructMidUriSpec:id=>"mid:"+encodeURIComponent(id).replaceAll("%40","@")
    }})});
  for(const id of ["hello@example.org","A%2Fb+(test)#x?@example.org"]){
    assert.equal(messageLink("<"+id+">"),link(id));
    assert.doesNotMatch(link(id),/[()#?]/);
    assert.equal(decodeURIComponent(link(id).slice(4)),id);
  }
  for(const id of ["missing", "a@b@c", "a\r\n@b","file://u@d","//u@d","\ud800@b"]){
    assert.equal(link(id),undefined);
    assert.equal(messageLink(id),undefined);
  }
});

test("FTS revalidates TTL, same-count header changes, withheld rows and revoked read access",async t=>{
  let now=1700000000000;
  t.mock.method(Date,"now",()=>now);
  let subject="Secret", withheld=false, enabled=true;
  const index=insights(async(name,args)=>{
    if(name==="listFolders") return [{path:"folder",accountId:"a",type:"inbox",totalMessages:2,unreadMessages:0}];
    assert.equal(args.offset,0);
    if(!enabled) throw new Error("denied");
    return {messages:[{id:"x@d",folderPath:"folder",subject:"other"},
      {id:"y@d",folderPath:"folder",subject,encryptedContentWithheld:withheld}],
      hasMore:false,folderRefresh:{status:"loaded",freshness:"unconfirmed"}};
  }).find(e=>e.tool.name==="mail_index");
  const run=()=>index.run({accountId:"a",query:"secret"});
  const first=await run();
  assert.equal(first.results[0].messageLink,"mid:y@d");
  assert.equal(first.freshness,"unconfirmed");
  assert.equal(Date.parse(first.expiresAt),now+60000);
  now+=59000;
  assert.equal((await run()).expiresAt,first.expiresAt);
  now+=1000;
  assert.equal(Date.parse((await run()).expiresAt),now+60000);
  subject="changed";
  assert.deepEqual((await run()).results,[]);
  subject="Secret";
  assert.equal((await run()).results.length,1);
  withheld=true;
  assert.deepEqual((await run()).results,[]);
  enabled=false;
  await assert.rejects(run());
});
