"use strict";

// This parent API owns the sockets. No bearer or HTTP headers cross into
// the extension background page. The caller may grant or revoke individual
// client keys without interrupting unrelated requests and subscriptions.
var gzxLoopback = class extends ExtensionCommon.ExtensionAPI {
  getAPI(context) {
    const { setTimeout, clearTimeout, setInterval, clearInterval } =
      ChromeUtils.importESModule("resource://gre/modules/Timer.sys.mjs");
    const { NetUtil } = ChromeUtils.importESModule("resource://gre/modules/NetUtil.sys.mjs");
    const resources = Cc["@mozilla.org/network/protocol;1?name=resource"]
      .getService(Ci.nsISubstitutingProtocolHandler);
    const alias = "gzx-loopback-" + Services.uuid.generateUUID().toString().slice(1, -1);
    resources.setSubstitution(alias, context.extension.rootURI);
    let server, listener, heartbeat, disposed = false;
    let activeKeys = [];
    const pending = new Map(), streams = new Map();
    const reasons = {
      200:"OK", 202:"Accepted", 400:"Bad Request", 401:"Unauthorized",
      403:"Forbidden", 404:"Not Found", 405:"Method Not Allowed",
      406:"Not Acceptable", 413:"Payload Too Large", 415:"Unsupported Media Type",
      429:"Too Many Requests", 500:"Internal Server Error", 503:"Service Unavailable",
      504:"Gateway Timeout"
    };
    const header = (req,key) => req.hasHeader(key) ? req.getHeader(key) : "";
    function authenticate(req, keys) {
      const match = /^Bearer ([a-z0-9._~+/=-]{32,256})$/i.exec(header(req,"Authorization"));
      if (!match) return null;
      const hash = Cc["@mozilla.org/security/hash;1"].createInstance(Ci.nsICryptoHash);
      hash.init(hash.SHA256);
      hash.update(Uint8Array.from(match[1], c => c.charCodeAt(0)), match[1].length);
      const hex = Array.from(hash.finish(false), c => c.charCodeAt(0).toString(16).padStart(2,"0")).join("");
      let client = null;
      for (const {id,hash} of keys) {
        let diff = 0;
        for (let i=0; i<64; i++) diff |= hex.charCodeAt(i) ^ hash.charCodeAt(i);
        if (!diff) client = id;
      }
      return client;
    }
    function reply(res,status,body) {
      try {
        if (!Object.hasOwn(reasons,status)) status = 500;
        res.setStatusLine("1.1",status,reasons[status]);
        res.setHeader("Cache-Control","no-store",false);
        res.setHeader("X-Content-Type-Options","nosniff",false);
        if (status === 401) res.setHeader("WWW-Authenticate",'Bearer realm="Thunderbird MCP"',false);
        if (status === 405) res.setHeader("Allow","GET, POST",false);
        if (body != null && status !== 202) {
          res.setHeader("Content-Type","application/json; charset=utf-8",false);
          const json = JSON.stringify(body);
          // Avoid httpd's per-byte JS array allocation over a full large attachment.
          for (let i=0; i<json.length;) {
            let end = Math.min(i+65536,json.length);
            if (end < json.length && /[\uD800-\uDBFF]/.test(json[end-1])) end--;
            res.write(json.slice(i,end));
            i = end;
          }
        }
      } catch { /* The client can disconnect at any time. */ }
      finally { try { res.finish(); } catch {} }
    }
    function respond(id,status,body) {
      const job = pending.get(id);
      if (!job) return false;
      pending.delete(id);
      clearTimeout(job.timeout);
      reply(job.res,status,body);
      return true;
    }
    function closeStream(res) {
      streams.delete(res);
      try { res.finish(); } catch {}
    }
    function emit(res,data) {
      try {
        if (res._ended || res._connection?._closed) closeStream(res);
        else res.write(data);
      } catch { closeStream(res); }
    }
    function validateKeys(keys) {
      if (keys.length > 100 ||
          keys.some(k => !k.id || !/^[0-9a-f]{64}$/.test(k.hash)) ||
          new Set(keys.map(k=>k.hash)).size !== keys.length ||
          new Set(keys.map(k=>k.id)).size !== keys.length)
        throw Error("Invalid listener settings");
    }
    function stop() {
      activeKeys = [];
      const previous = server;
      server = null;
      clearInterval(heartbeat);
      heartbeat = null;
      for (const id of pending.keys()) respond(id,503);
      for (const res of streams.keys()) closeStream(res);
      if (previous) {
        previous.stop(() => {});
        // httpd's own stop() waits for connections with a partial request.
        for (const conn of Object.values(previous._connections)) {
          try { conn.close(); } catch {}
        }
      }
    }
    context.callOnClose({close() {
      disposed = true;
      listener = null;
      try { stop(); } finally { resources.setSubstitution(alias,null); }
    }});
    function serve(req,res,instance,port) {
      res.processAsync();
      try {
        if (server !== instance || !listener) return reply(res,503);
        if (header(req,"Host") !== "127.0.0.1:" + port || req.hasHeader("Origin"))
          return reply(res,403);
        if (req.path !== "/mcp" || req.queryString) return reply(res,404);
        const clientId = authenticate(req,activeKeys);
        if (!clientId) return reply(res,401);
        if (req.method === "GET") {
          if (!header(req,"Accept").toLowerCase().includes("text/event-stream")) return reply(res,406);
          if (streams.size >= 12) return reply(res,429);
          res.setStatusLine("1.1",200,"OK");
          res.setHeader("Content-Type","text/event-stream",false);
          res.setHeader("Cache-Control","no-store",false);
          streams.set(res,clientId);
          emit(res,": ready\n\n");
          return;
        }
        if (req.method !== "POST") return reply(res,405);
        // Keep a slot for a cancellation even when all regular slots are busy.
        if (pending.size >= 13) return reply(res,429);
        if (header(req,"Content-Type").split(";")[0].trim().toLowerCase() !== "application/json")
          return reply(res,415);
        const size = Number(header(req,"Content-Length"));
        if (!Number.isSafeInteger(size) || size < 1 || req.bodyInputStream.available() !== size)
          return reply(res,400);
        if (size > 32 * 1024 * 1024) return reply(res,413);
        let body;
        try {
          body = JSON.parse(NetUtil.readInputStreamToString(req.bodyInputStream,size,{charset:"UTF-8"}));
        } catch {
          return reply(res,400,{jsonrpc:"2.0",id:null,error:{code:-32700,message:"Parse error"}});
        }
        if (pending.size >= 12 && (body?.method!=="notifications/cancelled" || body.id!==undefined))
          return reply(res,429);
        const requestId = Services.uuid.generateUUID().toString();
        const deadline = Date.now()+149000;
        pending.set(requestId,{res,clientId,timeout:setTimeout(() => respond(requestId,504),150000)});
        try {
          Promise.resolve(listener.async({requestId,clientId,body,deadline})).catch(() => respond(requestId,503));
        } catch { respond(requestId,503); }
      } catch { reply(res,500); }
    }
    return {gzxLoopback:{
      onRequest: new ExtensionCommon.EventManager({
        context,name:"gzxLoopback.onRequest",
        register(fire) {
          if (listener) throw Error("Only one MCP dispatcher is supported");
          listener = fire;
          return () => { if (listener === fire) { listener = null; stop(); } };
        }
      }).api(),
      async start(port,keys) {
        stop();
        validateKeys(keys);
        if (disposed || port < 1024 || port > 65535)
          throw Error("Invalid listener settings");
        const {HttpServer} = ChromeUtils.importESModule("resource://" + alias + "/httpd.sys.mjs");
        const instance = new HttpServer();
        instance.registerPrefixHandler("/",(req,res) => serve(req,res,instance,port));
        // Reject excess sockets before body buffering. Bound pre-request time
        // even for clients that send only a request line and leave it open.
        const accept = instance.onSocketAccepted.bind(instance);
        instance.onSocketAccepted = (socket,transport) => {
          if (server !== instance || Object.keys(instance._connections).length >= 32) {
            transport.close(Components.results.NS_BINDING_ABORTED);
            return;
          }
          accept(socket,transport);
          const id = instance._connectionGen;
          setTimeout(() => {
            const conn = instance._connections[id];
            if (conn && !conn.request) try { conn.close(); } catch {}
          },15000);
        };
        instance.start(port); // IPv4 loopback only; never use startAll.
        activeKeys = keys;
        server = instance;
        heartbeat = setInterval(() => {
          for (const res of streams.keys()) emit(res,": keepalive\n\n");
        },20000);
        return true;
      },
      async updateKeys(keys) {
        if (disposed || !server) throw Error("Listener offline");
        validateKeys(keys);
        // Rotation of the digest for an existing id also ends old channels.
        const next = new Map(keys.map(k => [k.id,k.hash]));
        const revoked = new Set(activeKeys.filter(k => next.get(k.id) !== k.hash).map(k => k.id));
        activeKeys = keys;
        for (const [id,job] of pending) if (revoked.has(job.clientId)) respond(id,403);
        for (const [res,id] of streams) if (revoked.has(id)) closeStream(res);
        return true;
      },
      async hasStream(clientId) {
        for (const [res,id] of streams) {
          if (res._ended || res._connection?._closed) closeStream(res);
          else if (id === clientId) return true;
        }
        return false;
      },
      async stop() { stop(); },
      async respond(id,status,body) { return respond(id,status,body); },
      async notify(clientId,body) {
        const frame = "event: message\ndata: " + JSON.stringify(body) + "\n\n";
        for (const [res,id] of streams) if (id === clientId) emit(res,frame);
      }
    }};
  }
};
