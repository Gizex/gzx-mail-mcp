import { z } from "zod";
import { createHash } from "./platform.js";
import type { Entry } from "./catalog.js";
import { type Call, Refusal, list } from "./mail.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

// TB 162 MailUtils.openMidUri decodes the suffix exactly once. Escape Markdown
// delimiters too, never concatenate a folder URI, username or external URL.
export function messageLink(value:string):string|undefined {
  const id=value.startsWith("<") && value.endsWith(">") ? value.slice(1,-1) : value;
  if(id.length>998 || !/^[^<>@:\s\x00-\x1f\x7f]+@[^<>@:\s\x00-\x1f\x7f]+$/u.test(id) ||
      id.startsWith("//") || /[\ud800-\udfff]/u.test(id)) return;
  return "mid:"+encodeURIComponent(id).replaceAll("%40","@")
    .replace(/[!'()*]/g,c=>"%"+c.charCodeAt(0).toString(16).toUpperCase());
}

const folders = z.array(z.object({path:z.string(),type:z.string(),accountId:z.string(),
  totalMessages:z.number(),unreadMessages:z.number(),offline:z.boolean().optional()}));
const scope = z.strictObject({accountId:z.string().min(1).optional(),
  folderPath:z.string().min(1).max(2048).optional().describe("Exact folder from listFolders. Requires accountId.")});
const query = z.strictObject({
  accountId:z.string().min(1), query:z.string().trim().min(1).max(160),
  folder:z.enum(["inbox","sent"]).default("inbox"), limit:z.int().min(1).max(50).default(10),
  rebuild:z.boolean().default(false)
});
const rows = z.array(z.object({id:z.string(),author:z.string().default(""),subject:z.string().default(""),
  folderPath:z.string().optional(),encryptedContentWithheld:z.boolean().optional(),
  preview:z.string().default(""),date:z.string().nullable().optional()})).max(200);
const refresh = z.object({status:z.string(),updateConfirmed:z.boolean().optional(),
  checkedAt:z.iso.datetime().optional(),localStore:z.boolean().optional(),
  freshness:z.enum(["local","confirmed","offline","unconfirmed"]).optional(),
  totalBefore:z.number().nullish(),totalAfter:z.number().nullish(),unreadBefore:z.number().nullish(),
  unreadAfter:z.number().nullish(),netMessageDelta:z.number().nullish(),elapsedMs:z.number().optional()});
const page = z.object({messages:rows, hasMore:z.boolean(), truncated:z.boolean().optional(),
  folderRefresh:refresh.optional()});

async function boxes(call:Call,id:string) {
  return folders.parse(await call("listFolders",{accountId:id})).filter(f=>f.accountId===id);
}
export async function health(call:Call,id?:string,folderPath?:string) {
  if(folderPath && !id) throw new Refusal("Provide accountId for an exact folder check.");
  const accounts = (await list(call)).filter(a=>!id || a.id===id);
  if (!accounts.length) throw new Refusal("No accessible matching account.");
  return Promise.all(accounts.map(async a=>{
    try {
      const fs = await boxes(call,a.id);
      const match = fs.filter(f=>folderPath ? f.path===folderPath : f.type==="inbox");
      if(match.length!==1) throw new Error();
      const folder=match[0];
      const info={accountId:a.id,type:a.type,folders:fs.length,identityCount:a.identities.length,
        folder:folder.type};
      if(folder.offline && !["none","pop3","rss"].includes(a.type))
        return {...info,status:"offline",freshness:"offline",providerConfirmed:false,
          checkedAt:new Date().toISOString(),totalBefore:folder.totalMessages,unreadBefore:folder.unreadMessages};
      const result = refresh.parse(await call("refreshFolder",{folderPath:folder.path,timeoutMs:8000}));
      const providerConfirmed=a.type==="imap" && result.status==="loaded" &&
        result.updateConfirmed===true && !result.localStore && (!result.freshness || result.freshness==="confirmed");
      const freshness=result.freshness==="offline" ? "offline" : result.localStore ? "local" :
        providerConfirmed ? "confirmed" : "unconfirmed";
      return {...info,...result,checkedAt:result.checkedAt ?? new Date().toISOString(),
        freshness,providerConfirmed,updateConfirmed:providerConfirmed};
    } catch {return {accountId:a.id,type:a.type,status:"unconfirmed",freshness:"unknown",
      checkedAt:new Date().toISOString(),providerConfirmed:false};}
  }));
}

// Fold combining marks before tokenization on both sides of the index.
function words(value:string) {
  return value.toLowerCase().normalize("NFD").replace(/\p{M}/gu,"").match(/[\p{L}\p{N}]+/gu) ?? [];
}

// A 200-row corpus fits in memory. Rank Unicode word prefixes with BM25,
// returning only matching headers. Never index withheld content.
function prefixIndex(messages:z.infer<typeof rows>) {
  const docs=messages.map(({id,author,subject,date,preview})=>{
    const header={id,author:author.slice(0,500),subject:subject.slice(0,1000),date:date??null};
    const text=[header.author,header.subject,preview.slice(0,2048)].join(" ");
    return {header,words:words(text)};
  });
  const mean=docs.reduce((n,d)=>n+d.words.length,0)/docs.length || 1;
  return (terms:string[],limit:number)=>{
    const scores=docs.map(()=>0);
    for (const term of terms) {
      const counts=docs.map(d=>d.words.reduce((n,w)=>n+Number(w.startsWith(term)),0));
      const matched=counts.filter(Boolean).length;
      const weight=Math.max(1e-6,Math.log((docs.length-matched+0.5)/(matched+0.5)));
      counts.forEach((n,i)=>{
        if(!n) scores[i]=-Infinity;
        else scores[i]+=weight*2.2*n/(n+1.2*(0.25+0.75*docs[i].words.length/mean));
      });
    }
    return docs.map((d,i)=>({header:d.header,score:scores[i]})).filter(d=>d.score>0)
      .sort((a,b)=>b.score-a.score).slice(0,limit).map(d=>d.header);
  };
}

// One bounded memory snapshot. Recheck account, folder and read rights for every query.
type Snapshot = {key:string,search:ReturnType<typeof prefixIndex>,expires:number,count:number,timer:NodeJS.Timeout};
export function insights(call:Call):Entry[] {
  let cache:Snapshot|undefined;
  function discard() {
    if (!cache) return;
    clearTimeout(cache.timer);
    cache=undefined;
  }
  async function search(input:z.infer<typeof query>) {
    const {accountId,folder,limit}=input;
    const match = (await boxes(call,accountId)).filter(f=>f.type===folder);
    if(match.length!==1) throw new Refusal("No unique folder.");
    const {path:folderPath,totalMessages,unreadMessages}=match[0];
    const terms=words(input.query).slice(0,12);
    if(!terms.length) throw new Refusal("Enter at least one search word.");
    // Counts alone miss same-size replacements and privacy setting changes.
    // Revalidate the exact bounded input before reusing any cached preview.
    const raw=await call("searchMessages",{folderPath,query:"",includeSubfolders:false,
      maxResults:200,offset:0,dedupByMessageId:false});
    const current=Array.isArray(raw) ? {messages:rows.parse(raw),hasMore:raw.length<totalMessages,
      truncated:false,folderRefresh:undefined} : page.parse(raw);
    const recent=current.messages.filter(r=>!r.encryptedContentWithheld && (!r.folderPath || r.folderPath===folderPath));
    const key=createHash("sha256").update(JSON.stringify([accountId,folderPath,totalMessages,unreadMessages,recent])).digest("hex");
    if(!cache || cache.key!==key || cache.expires<=Date.now() || input.rebuild) {
      discard();
      const timer=setTimeout(discard,60000);
      timer.unref?.();
      cache={key,search:prefixIndex(recent),expires:Date.now()+60000,count:recent.length,timer};
    }
    if(!cache || cache.key!==key) throw new Refusal("Index changed, repeat the search.");
    const results=cache.search(terms,limit+1);
    return {folderPath,indexed:cache.count,totalMessages,scope:"Recent headers and available previews only",
      truncated:!!current.truncated || current.hasMore || results.length>limit,
      excluded:current.messages.length-recent.length, freshness:current.folderRefresh?.freshness ?? "unknown",
      checkedAt:current.folderRefresh?.checkedAt ?? new Date().toISOString(),
      expiresAt:new Date(cache.expires).toISOString(),
      results:results.slice(0,limit).map(row=>({...row,messageLink:messageLink(String(row.id))}))};
  }
  function entry<S extends z.ZodObject>(name:string,description:string,schema:S,run:(args:z.infer<S>)=>Promise<unknown>):Entry {
    return {tool:{name,description,inputSchema:z.toJSONSchema(schema,{target:"draft-7", io:"input"}) as Tool["inputSchema"],
      annotations:{readOnlyHint:true}},run:args=>run(schema.parse(args))};
  }
  return [entry("mail_health","Refresh inboxes or one accountId + folderPath. checkedAt is the time of observation. Owl load events and count changes cannot confirm Exchange freshness.",scope,i=>health(call,i.accountId,i.folderPath)),
    entry("mail_index","Ranked prefix search in memory of up to 200 recent headers/previews. Rechecks input on each query. Expires after 60 seconds. Use mail_search for history.",query,async args=>{
      try {return await search(args);} catch(error) {discard(); throw error;}
    })];
}

export async function snapshot(call:Call,kind:string) {
  if(kind==="mail") {
    return Promise.all((await list(call)).map(async a=>({
      accountId:a.id,inboxes:(await boxes(call,a.id)).filter(f=>f.type==="inbox")
        .map(f=>({total:f.totalMessages,unread:f.unreadMessages}))
    })));
  }
  const now=new Date();
  now.setUTCHours(0,0,0,0);
  const events=z.array(z.unknown()).parse(await call("listEvents",{startDate:now.toISOString(),
    endDate:new Date(now.valueOf()+7*86400000).toISOString(),maxResults:500}));
  return {count:events.length,revision:createHash("sha256").update(JSON.stringify(events)).digest("hex")};
}
