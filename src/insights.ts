import { z } from "zod";
import { createHash } from "node:crypto";
import type { Entry } from "./catalog.js";
import { type Call, Refusal, list } from "./mail.js";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";

const folders = z.array(z.object({path:z.string(),type:z.string(),accountId:z.string(),
  totalMessages:z.number(),unreadMessages:z.number()}));
const scope = z.strictObject({accountId:z.string().min(1).optional()});
const query = z.strictObject({
  accountId:z.string().min(1), query:z.string().trim().min(1).max(160),
  folder:z.enum(["inbox","sent"]).default("inbox"), limit:z.int().min(1).max(50).default(10),
  rebuild:z.boolean().default(false)
});
const rows = z.array(z.object({id:z.string(),author:z.string().default(""),subject:z.string().default(""),
  preview:z.string().default(""),date:z.string().nullable().optional()}));

async function boxes(call:Call,id:string) {
  return folders.parse(await call("listFolders",{accountId:id})).filter(f=>f.accountId===id);
}
export async function health(call:Call,id?:string) {
  const accounts = (await list(call)).filter(a=>!id || a.id===id);
  if (!accounts.length) throw new Refusal("No accessible matching account.");
  return Promise.all(accounts.map(async a=>{
    try {
      const fs = await boxes(call,a.id);
      const inbox = fs.find(f=>f.type==="inbox");
      if (!inbox) throw new Error();
      const result = z.object({status:z.string(),updateConfirmed:z.boolean().optional()})
        .parse(await call("refreshFolder",{folderPath:inbox.path,timeoutMs:8000}));
      return {accountId:a.id,type:a.type,folders:fs.length,identityCount:a.identities.length,
        status:result.status,providerConfirmed:result.updateConfirmed===true};
    } catch {return {accountId:a.id,type:a.type,status:"unconfirmed"};}
  }));
}

// One bounded memory snapshot. Recheck account, folder and read rights for every query.
type Snapshot = {key:string,db:import("node:sqlite").DatabaseSync,expires:number,count:number};
export function insights(call:Call):Entry[] {
  let cache:Snapshot|undefined;
  async function search(input:z.infer<typeof query>) {
    const {accountId,folder,limit}=input;
    const match = (await boxes(call,accountId)).filter(f=>f.type===folder);
    if(match.length!==1) throw new Refusal("No unique folder.");
    const {path:folderPath,totalMessages,unreadMessages}=match[0];
    const key=JSON.stringify([accountId,folderPath,totalMessages,unreadMessages]);
    const terms=input.query.match(/[\p{L}\p{N}]+/gu)?.slice(0,12);
    if(!terms) throw new Refusal("Enter at least one search word.");
    const load = !cache || cache.key!==key || cache.expires<=Date.now() || input.rebuild;
    const recent=rows.parse(await call("searchMessages",{folderPath,query:"",includeSubfolders:false,
      maxResults:load?200:1,dedupByMessageId:false}));
    if(load) {
      const {DatabaseSync}=await import("node:sqlite");
      const db=new DatabaseSync(":memory:");
      db.exec("CREATE VIRTUAL TABLE messages USING fts5(id UNINDEXED,author,subject,preview,date UNINDEXED,tokenize='unicode61')");
      const insert=db.prepare("INSERT INTO messages VALUES(?,?,?,?,?)");
      for(const row of recent) insert.run(row.id,row.author.slice(0,500),row.subject.slice(0,1000),row.preview.slice(0,2048),row.date??null);
      cache?.db.close();
      const current = cache={key,db,expires:Date.now()+60000,count:recent.length};
      setTimeout(()=>{if(cache===current){cache.db.close(); cache=undefined;}},60000).unref();
    }
    if(!cache || cache.key!==key) throw new Refusal("Index changed, repeat the search.");
    const results=cache.db.prepare("SELECT id,author,subject,date FROM messages WHERE messages MATCH ? ORDER BY rank LIMIT ?")
      .all(terms.map(t=>'"'+t+'"*').join(" AND "),limit);
    return {folderPath,indexed:cache.count,totalMessages,scope:"Recent headers and available previews only",results};
  }
  function entry<S extends z.ZodObject>(name:string,description:string,schema:S,run:(args:z.infer<S>)=>Promise<unknown>):Entry {
    return {tool:{name,description,inputSchema:z.toJSONSchema(schema,{target:"draft-7"}) as Tool["inputSchema"],
      annotations:{readOnlyHint:true}},run:args=>run(schema.parse(args))};
  }
  return [entry("mail_health","Refresh inboxes and report provider confirmation per account.",scope,i=>health(call,i.accountId)),
    entry("mail_index","Fast prefix search via in-memory FTS5 of up to 200 recent headers/previews. Expires after 60 seconds. Use mail_search for history.",query,search)];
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
