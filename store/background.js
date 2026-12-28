"use strict";
(() => {
  const port=17831, url="http://127.0.0.1:"+port+"/mcp";
  const storage=browser.storage.local, http=browser.gzxLoopback;
  let revision=0, connected=false, error="", discovery, timer, delay=1000, protocol;
  let changes=Promise.resolve(), starts=Promise.resolve();
  const lastUsed=new Map();
  function serialize(fn) {
    const next=changes.then(fn);
    changes=next.catch(()=>{});
    return next;
  }
  const hex=a=>Array.from(new Uint8Array(a),x=>x.toString(16).padStart(2,"0")).join("");
  async function readClients() {
    return (await storage.get("clients")).clients ?? [];
  }
  function used(id) {
    const now=Date.now();
    if(now-(lastUsed.get(id)||0)<60000) return;
    lastUsed.set(id,now);
    void serialize(async()=>{
      const clients=await readClients();
      const entry=clients.find(c=>c.id===id);
      if(entry){entry.lastUsed=now;await storage.set({clients});}
    }).catch(()=>{});
  }
  async function refreshScheduling(current) {
    const checkedAt=Date.now();
    let timeout,info=null;
    try {
      const send=action=>browser.runtime.sendMessage("sendlater3@kamens.us",{action});
      const answers=await Promise.race([Promise.all([send("getUUID"),send("getPreferences")]),
        new Promise(resolve=>{timeout=setTimeout(resolve,10000);})]);
      if(answers && Date.now()-checkedAt<10000) {
        const [uuid,prefs]=answers;
        info={uuid,checkedAt,sendDrafts:prefs?.sendDrafts,sendUnsentMsgs:prefs?.sendUnsentMsgs,checkTimePref:prefs?.checkTimePref};
      }
    } catch { /* Optional add-on absent. */ }
    finally { clearTimeout(timeout); }
    if(current===revision && connected) await browser.gzxFull.setSendLaterInfo(info);
  }
  const valid=ids=>Array.isArray(ids)&&ids.every(id=>typeof id==="string"&&id.length>0);
  function authorized(g) {
    return valid(g?.accountIds)&&valid(g.calendarIds)&&(g.full===true?
      !g.accountIds.length&&!g.calendarIds.length&&typeof g.write==="boolean"&&typeof g.send==="boolean":
      g.accountIds.length+g.calendarIds.length>0);
  }
  async function refreshKeys(clients) {
    if (!connected || !clients.length) return restart();
    const active=protocol;
    active.restrict(clients);
    try { await http.updateKeys(clients.map(({id,hash})=>({id,hash}))); }
    catch { return restart(); }
  }
  function restart() {
    const current=++revision;
    clearTimeout(timer);clearInterval(discovery);
    const alerts=protocol?.changed();
    protocol?.close();protocol=null;connected=false;error="";
    starts=starts.then(async()=>{
      await alerts;
      await http.stop();
      await browser.gzxFull.clear();
      if(current!==revision) return;
      const {grants}=await storage.get("grants");
      if(!authorized(grants)) {error="permissions";return;}
      const clients=await readClients();
      if(!clients.length){error="clients";return;}
      const full=grants.full===true,session=crypto.randomUUID();
      const sessions=new Map();
      function forClient(clientId) {
        const existing=sessions.get(clientId);
        if(existing) return existing;
        async function rpc(method,params) {
          if(current!==revision || !sessions.has(clientId)) throw Error("Access changed");
          if(method==="tools/list"){
            const {tools}=full?await browser.gzxFull.rpc(method,{},grants):{tools:[]};
            return {tools,session,full,write:full&&grants.write,send:full&&grants.send};
          }
          if(method!=="tools/call"||params.session!==session||(params.full===true)!==full) throw Error("Invalid session");
          const {name,arguments:args}=params;
          if(!args||typeof args!=="object"||Array.isArray(args)) throw Error("Invalid arguments");
          let data;
          if(name==="internal/saveDocument" && full && grants.write) data=await browser.gzxDocuments.save(args,grants);
          else if(full) return browser.gzxFull.rpc(method,{name,arguments:args},grants);
          else {
            const provider=[globalThis.GzxMail,globalThis.GzxCalendar].find(p=>p.names.includes(name));
            if(!provider) throw Error("Tool unavailable");
            data=await provider.call(name,args,grants);
          }
          return {content:[{type:"text",text:JSON.stringify(data)}]};
        }
        const core=globalThis.createMailCore(rpc);
        const handler=mailProtocol(core,(id,msg)=>http.notify(id,msg),used,full);
        sessions.set(clientId,handler);
        return handler;
      }
      for (const client of clients) forClient(client.id);
      if (full) await browser.gzxFull.rpc("tools/list",{},grants);
      if(current!==revision) return;
      protocol={
        handle:req=>sessions.get(req.clientId)?.handle(req) ?? {status:403},
        changed:()=>Promise.allSettled([...sessions.keys()].map(id=>http.notify(id,{jsonrpc:"2.0",method:"notifications/tools/list_changed"}))),
        close(){for(const h of sessions.values()) h.close();sessions.clear();},
        restrict(next){
          for(const [id,h] of sessions) if(!next.some(c=>c.id===id)) {
            h.close();sessions.delete(id);lastUsed.delete(id);
          }
          for(const c of next) forClient(c.id);
        }
      };
      await http.start(port,clients.map(({id,hash})=>({id,hash})));
      if(current!==revision) return;
      connected=true;delay=1000;
      if(full&&grants.write&&grants.send){
        const refresh=()=>refreshScheduling(current).catch(()=>{});
        void refresh();discovery=setInterval(refresh,60000);
      }
    }).catch(async e=>{
      if(current!==revision) return;
      error="startup";
      console.error("GZX startup failed",e.name,e.message?.slice(0,160));
      protocol?.close();protocol=null;
      await http?.stop().catch(()=>{});
      if(current===revision){timer=setTimeout(restart,delay);delay=Math.min(60000,delay*2);}
    });
    return starts;
  }
  http.onRequest.addListener(async request=>{
    const active=protocol;
    try {
      const result=connected&&active?await active.handle(request):{status:503};
      if(active===protocol) await http.respond(request.requestId,result.status,result.body??null);
    } catch { await http.respond(request.requestId,500,null).catch(()=>{}); }
  });
  browser.runtime.onInstalled.addListener(({reason,previousVersion})=>{
    if(reason==="install"||reason==="update"&&/^0\.[0-6]\./.test(previousVersion??"")) browser.runtime.openOptionsPage();
  });
  // Settings always go through setGrants. Also invalidate when Thunderbird
  // clears or restores extension storage outside the options page.
  let revisionOfGrants;
  browser.storage.onChanged.addListener((changes,area)=>{
    if(area!=="local"||!changes.grants) return;
    const encoded=JSON.stringify(changes.grants.newValue);
    if(revisionOfGrants && revisionOfGrants===encoded) return;
    revisionOfGrants=encoded;
    void restart();
  });
  browser.runtime.onMessage.addListener(async (msg,sender)=>{
    if(sender.id!==browser.runtime.id||sender.url!==browser.runtime.getURL("options.html")) return;
    if(msg?.type==="setGrants") return serialize(async()=>{
      const grants=msg.grants;
      if(!valid(grants?.accountIds)||!valid(grants.calendarIds)) throw Error("Invalid permissions");
      const revoke=!grants.full&&!grants.accountIds.length&&!grants.calendarIds.length;
      if(!revoke&&!authorized(grants)) throw Error("Invalid permissions");
      const prior=revisionOfGrants;
      revisionOfGrants=JSON.stringify(grants);
      try { await storage.set(revoke?{grants,clients:[]}:{grants}); }
      catch (e) { revisionOfGrants=prior; throw e; }
      if(revoke) lastUsed.clear();
      await restart();
      return {ok:true};
    });
    if(msg?.type==="createClient") return serialize(async()=>{
      if(!authorized((await storage.get("grants")).grants)) throw Error("Select permissions first");
      const name=String(msg.name??"").trim();
      const clients=await readClients();
      if(!name||name.length>80||clients.length>=32) throw Error("Invalid client");
      const id=crypto.randomUUID(),token=hex(crypto.getRandomValues(new Uint8Array(32)));
      const hash=hex(await crypto.subtle.digest("SHA-256",new TextEncoder().encode(token)));
      clients.push({name,id,hash,lastUsed:0});
      await storage.set({clients});
      await refreshKeys(clients);
      return {id,token};
    });
    if(msg?.type==="revokeClient") return serialize(async()=>{
      const clients=(await readClients()).filter(c=>c.id!==msg.id);
      await storage.set({clients});
      await refreshKeys(clients);return {ok:true};
    });
    if(msg?.type==="retry") await restart();
    await starts;
    return {connected,error,url,clients:(await readClients()).map(({id,name,lastUsed})=>({id,name,lastUsed}))};
  });
  void restart();
})();
