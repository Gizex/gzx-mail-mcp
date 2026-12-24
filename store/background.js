// One native connection per grant revision. Revocation drops in-flight responses too.
(() => {
  const host = "io.github.gizex.gzx_mail";
  let port, connected = false, timer, revision = 0, delay = 1000;
  const valid = ids => Array.isArray(ids) && ids.every(id => typeof id === "string" && id.length > 0);

  async function connect() {
    const current = ++revision;
    clearTimeout(timer);
    connected = false;
    port?.disconnect();
    port = null;
    const {grants} = await browser.storage.local.get("grants");
    if (current !== revision || !valid(grants?.accountIds) || !valid(grants.calendarIds) ||
        !(grants.accountIds.length || grants.calendarIds.length)) return;
    function retry() {
      if (current !== revision) return;
      connected = false;
      port = null;
      clearTimeout(timer);
      timer = setTimeout(connect, delay);
      delay = Math.min(60000, delay * 2);
    }
    try { port = browser.runtime.connectNative(host); }
    catch { retry(); return; }
    const active = port;
    active.onDisconnect.addListener(retry);
    timer = setTimeout(() => {
      if (active === port && !connected) { active.disconnect(); retry(); }
    }, 10000);
    active.onMessage.addListener(async request => {
      if (active !== port) return;
      if (request?.type === "ready" && request.protocol === 1) {
        clearTimeout(timer);
        connected = true;
        delay = 1000;
        return;
      }
      if (!connected || !request?.id) return;
      const {id, method, params} = request;
      try {
        if (method !== "tools/call" || params?.protocol !== 1) throw Error();
        const {name, arguments:args} = params;
        const provider = [globalThis.GzxMail,globalThis.GzxCalendar].find(p => p.names.includes(name));
        if (!provider || !args || typeof args !== "object" || Array.isArray(args)) throw Error();
        const value = await provider.call(name,args,grants);
        const text = JSON.stringify(value);
        if (active === port && current === revision)
          active.postMessage({id,result:{content:[{type:"text",text}]}});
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
    if (msg?.type === "retry" && !connected) await connect();
    return {connected};
  });
  void connect();
})();
