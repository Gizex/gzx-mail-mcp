// Each native connection is bound to one revision of the user's grants.
(() => {
  const host = "io.github.gizex.gzx_mail";
  let port, connected = false, upgradeRequired = false, timer, discovery, revision = 0, delay = 1000;
  const valid = ids => Array.isArray(ids) && ids.every(id => typeof id === "string" && id.length > 0);

  async function refreshScheduling(current) {
    const checkedAt = Date.now();
    let timeout, info = null;
    try {
      const send = action => browser.runtime.sendMessage("sendlater3@kamens.us",{action});
      const answers = await Promise.race([
        Promise.all([send("getUUID"),send("getPreferences")]),
        new Promise(resolve => {timeout = setTimeout(resolve,10000);})
      ]);
      if (answers && Date.now() - checkedAt < 10000) {
        const [uuid,prefs] = answers;
        info = {uuid,checkedAt,sendDrafts:prefs?.sendDrafts,sendUnsentMsgs:prefs?.sendUnsentMsgs,
          checkTimePref:prefs?.checkTimePref};
      }
    } catch { /* Optional add-on absent. */ }
    finally { clearTimeout(timeout); }
    if (current === revision && connected) await browser.gzxFull.setSendLaterInfo(info);
  }

  function stop() {
    clearTimeout(timer);
    if (discovery) clearInterval(discovery);
    connected = false;
    const old = port;
    port = null;
    old?.disconnect();
  }
  async function clearDispatcher() {
    await browser.gzxFull?.clear();
  }
  async function connect() {
    const current = ++revision;
    stop();
    upgradeRequired = false;
    let grants;
    try {
      await clearDispatcher();
      ({grants} = await browser.storage.local.get("grants"));
    } catch {
      // A transient startup failure must not leave the bridge offline until
      // the next settings change. Never reuse grants from an earlier session.
      retry();
      return;
    }
    if (current !== revision || !valid(grants?.accountIds) || !valid(grants.calendarIds)) return;
    const full = grants.full === true;
    const scoped = grants.accountIds.length + grants.calendarIds.length > 0;
    if (full === scoped || (full && (typeof grants.write !== "boolean" || typeof grants.send !== "boolean"))) return;
    if (full && !browser.gzxFull) { retry(); return; }
    const session = crypto.randomUUID();
    function retry() {
      if (current !== revision) return;
      ++revision;
      const connectedBeforeStop = connected;
      stop();
      // Invalidate an active dispatcher immediately. Every new connection
      // also requires a successful clear before it can publish any tools.
      if (connectedBeforeStop) void clearDispatcher().catch(() => {});
      timer = setTimeout(connect, delay);
      delay = Math.min(60000, delay * 2);
    }
    try { port = browser.runtime.connectNative(host); }
    catch { retry(); return; }
    const active = port;
    active.onDisconnect.addListener(() => { if (active === port) { port = null; retry(); } });
    timer = setTimeout(retry,10000);
    active.onMessage.addListener(async request => {
      if (active !== port) return;
      if (request?.type === "ready" && request.protocol === 1 && !connected) {
        clearTimeout(timer);
        upgradeRequired = request.full !== true;
        if (upgradeRequired && full) { stop(); return; }
        connected = true;
        delay = 1000;
        if (full && grants.write && grants.send) {
          const refresh = () => refreshScheduling(current).catch(() => {});
          void refresh();
          discovery = setInterval(refresh,60000);
        }
        return;
      }
      if (!connected || !request?.id) return;
      const {id, method, params} = request;
      try {
        if (params?.protocol !== 1) throw Error();
        let result;
        if (method === "tools/list") {
          const {tools} = full ? await browser.gzxFull.rpc(method,{},grants) : {tools:[]};
          result = {tools,session,full,write:full && grants.write,send:full && grants.send};
        } else {
          if (method !== "tools/call" || (!upgradeRequired && params.session !== session) ||
              (params.full === true) !== full) throw Error();
          const {name,arguments:args} = params;
          if (!args || typeof args !== "object" || Array.isArray(args)) throw Error();
          if (full) {
            result = await browser.gzxFull.rpc(method,{name,arguments:args},grants);
          } else {
            const provider = [globalThis.GzxMail,globalThis.GzxCalendar].find(p => p.names.includes(name));
            if (!provider) throw Error();
            const text = JSON.stringify(await provider.call(name,args,grants));
            result = {content:[{type:"text",text}]};
          }
        }
        // Bound the serialized response before sending it. An oversized
        // native frame would otherwise disconnect unrelated requests.
        const payload = {id,result};
        const json = JSON.stringify(payload);
        const max = 64 * 1024 * 1024;
        if (json.length > max || (json.length > max / 3 && new TextEncoder().encode(json).length > max))
          throw Error("Response exceeds native frame limit");
        if (active === port && current === revision) active.postMessage(payload);
      } catch {
        if (active === port && current === revision) active.postMessage({id,error:"Request refused"});
      }
    });
  }
  browser.runtime.onInstalled.addListener(({reason}) => {
    if (reason === "install") browser.runtime.openOptionsPage();
  });
  browser.storage.onChanged.addListener((changes,area) => {
    if (area === "local" && changes.grants) void connect();
  });
  browser.runtime.onMessage.addListener(async msg => {
    if (msg?.type === "retry" && (!connected || upgradeRequired)) await connect();
    return {connected,upgradeRequired};
  });
  void connect();
})();
