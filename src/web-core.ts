import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { scoped } from "./scoped.js";
import { workflows } from "./workflows.js";
import { agenda } from "./agenda.js";
import { entries } from "./catalog.js";
import { type Call, Refusal } from "./mail.js";
import { helpersFor } from "./helpers.js";
import { outbound } from "./outbound.js";
import { insights, snapshot } from "./insights.js";
import { documents } from "./web-documents.js";

z.config({jitless:true});

type Rpc=(method:string,params:Record<string,unknown>)=>Promise<any>;
const tool=z.custom<Tool>(t=>!!t && typeof t==="object" && "name" in t && typeof t.name==="string" && "inputSchema" in t);
const catalog=z.discriminatedUnion("full",[
  z.object({session:z.uuid(),full:z.literal(false),tools:z.array(tool).max(0)}),
  z.object({session:z.uuid(),full:z.literal(true),tools:z.array(tool).min(1),write:z.boolean(),send:z.boolean()})
]);
const resources=["mail","calendar"].map(name=>({name,uri:"gzx://changes/"+name,mimeType:"application/json",
  description:name==="mail"?"Inbox counts per account":"Upcoming seven days, event count and revision"}));

function createSession(rpc:Rpc,access:z.infer<typeof catalog>) {
  const call:Call=async(name,args)=>{
    if ((!access.full || !access.write) && (args.saveAttachments || name==="internal/saveDocument"))
      throw new Refusal("File exports require write access.");
    const result=await rpc("tools/call",{protocol:1,session:access.session,full:access.full,name,arguments:args});
    if(result.isError || result.content?.[0]?.type!=="text") throw Error("Invalid response");
    const data=JSON.parse(result.content[0].text);
    if(data?.error) throw Error("Extension refused operation");
    return result.content.length>1 ? {...data,inlineContent:result.content.slice(1)} : data;
  };
  // Ledger location is determined by the privileged API, never by the client.
  const ledger="";
  if (!access.full) return {access,call,tools:scoped(call)};
  const tools=[...agenda(call),...outbound(call,ledger,access.send,access.write),...workflows(call),
    ...insights(call),...documents(call,access.write),...helpersFor(call,ledger,access.send).values(),
    ...entries(access.tools,access,call,ledger)];
  return {access,call,tools};
}

function createMailCore(rpc:Rpc) {
  let current:ReturnType<typeof createSession>|undefined;
  async function live() {
    const access=catalog.parse(await rpc("tools/list",{protocol:1}));
    if (!current || current.access.session!==access.session) current=createSession(rpc,access);
    return current;
  }
  return {
    async list() { return (await live()).tools.map(entry=>entry.tool); },
    async call(name:string,args:Record<string,unknown>={},active?:()=>boolean) {
      function check() {
        if(active && !active()) throw new Refusal("Request cancelled or timed out. Verify any changes before retrying.");
      }
      try {
        check();
        const {access,tools}=await live();
        check();
        let entry=tools.find(t=>t.tool.name===name);
        if(!entry || !args || Array.isArray(args) || typeof args!=="object" || (!access.full && args.searchBody!==undefined))
          throw new Refusal("Unknown or disabled tool. Check Thunderbird permissions.");
        // Bind the guard to this invocation, never to shared client state. Keep
        // read-only sessions so calendar cursors and the mail index survive.
        if(active && entry.tool.annotations?.readOnlyHint!==true) {
          const guarded:Rpc=async(method,params)=>{
            check();
            const result=await rpc(method,params);
            check();
            return result;
          };
          entry=createSession(guarded,access).tools.find(t=>t.tool.name===name)!;
        }
        const value=await entry.run(args);
        check();
        return {content:[{type:"text",text:JSON.stringify(value)}],_meta:{untrusted:true}};
      } catch(error) {
        const text=error instanceof Refusal ? error.message :
          "Check arguments and Thunderbird permissions. Verify changes before retrying.";
        return {isError:true,content:[{type:"text",text}]};
      }
    },
    resources:()=>resources,
    async read(uri:string) {
      const resource=resources.find(r=>r.uri===uri);
      if(!resource) throw new Refusal("Unknown resource");
      const {access,call}=await live();
      if(!access.full) throw new Refusal("Change subscriptions require full profile access.");
      return JSON.stringify(await snapshot(call,resource.name));
    }
  };
}

Object.assign(globalThis,{createMailCore});
