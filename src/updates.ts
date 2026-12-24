import type { Server } from "@modelcontextprotocol/sdk/server/index.js";
import {ListResourcesRequestSchema,ReadResourceRequestSchema,SubscribeRequestSchema,UnsubscribeRequestSchema,McpError,ErrorCode} from "@modelcontextprotocol/sdk/types.js";
import {snapshot} from "./insights.js";
import type {Call} from "./mail.js";

export function updates(server:Server,call:Call){
  const resources=["mail","calendar"].map(name=>({name,uri:"gzx://changes/"+name,mimeType:"application/json",
    description:name==="mail"?"Inbox counts per account":"Upcoming seven days, event count and revision"}));
  const subscriptions=new Map<string,NodeJS.Timeout>();
  async function read(uri:string){
    const resource=resources.find(r=>r.uri===uri);
    if(!resource) throw new McpError(ErrorCode.InvalidParams,"Unknown resource");
    try {return JSON.stringify(await snapshot(call,resource.name));}
    catch {throw new McpError(ErrorCode.InternalError,"GZX snapshot unavailable");}
  }
  server.setRequestHandler(ListResourcesRequestSchema,async()=>({resources}));
  server.setRequestHandler(ReadResourceRequestSchema,async({params:{uri}})=>({contents:[{uri,text:await read(uri),mimeType:"application/json"}]}));
  server.setRequestHandler(SubscribeRequestSchema,async({params:{uri}})=>{
    let previous=await read(uri),busy=false;
    clearInterval(subscriptions.get(uri));
    const timer=setInterval(async()=>{
      if(busy)return;
      busy=true;
      try{
        const current=await read(uri);
        if(current!==previous && subscriptions.get(uri)===timer){
          await server.sendResourceUpdated({uri});
          previous=current;
        }
      }catch{/* Retry read-only polling next interval. */}
      finally{busy=false;}
    },60000);
    subscriptions.set(uri,timer.unref());
    return {};
  });
  server.setRequestHandler(UnsubscribeRequestSchema,async({params:{uri}})=>{
    clearInterval(subscriptions.get(uri)); subscriptions.delete(uri);return {};
  });
  server.onclose=()=>{for(const t of subscriptions.values())clearInterval(t); subscriptions.clear();};
}
