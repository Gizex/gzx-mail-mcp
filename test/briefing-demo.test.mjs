// Offline walkthrough. Run after npm run bundle with node --test test/briefing-demo.test.mjs.
import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import vm from "node:vm";

const period = {accountId:"demo", startDate:"2026-01-01T00:00:00Z", endDate:"2026-01-08T00:00:00Z"};
const me = "me@example.org";
const peer = "alex@example.org";
const mail = [
  ["inbox", "budget", "Can you confirm the budget?"],
  ["sent", "answer", "Approved.", {references:"<budget@example.org>"}],
  ["inbox", "copy", "Can you review this?", {recipients:"team@example.org", ccList:me}],
  ["inbox", "report", "Пришлите отчёт?"],
  ["sent", "venue", "Can you confirm the venue?"]
].map(([folderPath, key, body, extra], index) => ({
  id:key+"@example.org", folderPath, subject:key, body,
  date:new Date(Date.UTC(2026, 0, index+1, 12)).toISOString(),
  author:folderPath==="sent" ? me : peer, recipients:folderPath==="sent" ? peer : me, ...extra
}));

// Substitute only the Thunderbird provider. Run the extension's bundled core and JSON-RPC handler.
function client(t, {offline=false, missingSent=false}={}) {
  const realm = vm.createContext({TextEncoder, TextDecoder, crypto, atob, btoa, URL, structuredClone,
    setTimeout, clearTimeout, Response, Request, Blob, ReadableStream},
    {codeGeneration:{strings:false, wasm:false}});
  for (const path of ["dist/mail-core.js", "store/protocol.js"]) {
    vm.runInContext(readFileSync(path, "utf8"), realm, {filename:path});
  }
  const grant = {session:crypto.randomUUID(), full:false, tools:[]};
  const calls = [];
  const folders = missingSent ? ["inbox"] : ["inbox","sent"];
  function read(name, args) {
    const rows = mail.filter(m => m.folderPath===args.folderPath);
    switch (name) {
      case "listAccounts": return [{id:"demo", identities:[{email:me}]}];
      case "listFolders": return folders.map(type => ({accountId:"demo", type, path:type}));
      case "searchMessages": return {
        messages:rows.reverse(), hasMore:false,
        folderRefresh:offline ? {freshness:"offline", updateConfirmed:false} : {updateConfirmed:true}
      };
      case "batchGetMessageHeaders": return {headers:Object.fromEntries(rows.map(m => [m.id,m]))};
      case "getMessages": return {messages:args.messages.map((ref,index) => ({
        ...ref, index, body:mail.find(m => m.folderPath===ref.folderPath && m.id===ref.messageId).body
      }))};
      default: throw Error("Unexpected provider call: "+name);
    }
  }
  const core = realm.createMailCore(async (method, params) => {
    if (method==="tools/list") return grant;
    calls.push(params.name);
    const data = read(params.name, params.arguments);
    return {content:[{type:"text", text:JSON.stringify(data)}]};
  });
  const protocol = realm.mailProtocol(core, ()=>{}, ()=>{}, false);
  t.after(()=>protocol.close());
  let id = 0;
  async function request(method, params) {
    const body = {jsonrpc:"2.0", id:++id, method, params};
    const reply = await protocol.handle({clientId:"offline-demo", body});
    assert.equal(reply.status, 200);
    assert.equal(reply.body.id, body.id);
    assert.ok(!reply.body.error, JSON.stringify(reply.body.error));
    return reply.body.result;
  }
  const call = (name, args=period) => request("tools/call", {name, arguments:args});
  async function report(name) {
    const result = await call(name);
    assert.ok(!result.isError, result.content[0].text);
    return JSON.parse(result.content[0].text);
  }
  return {calls, request, call, report};
}

test("Inbox and Sent • report needs my reply, venue awaits theirs", async t => {
  const {report} = client(t);
  const summary = await report("mail_briefing");
  assert.equal(summary.counts.observed, 5);
  assert.equal(summary.partial, false);
  assert.equal(summary.providerConfirmed, true);
  assert.deepEqual(summary.items.map(m => m.messageId).sort(), ["report@example.org","venue@example.org"]);
  for (const [tool, key] of [["mail_unanswered","report"], ["mail_waiting","venue"]]) {
    const {items} = await report(tool);
    assert.deepEqual(items.map(m => m.messageLink), ["mid:"+key+"@example.org"]);
    t.diagnostic(tool+" → "+items[0].messageLink);
  }
});

test("Offline • cached evidence survives, freshness is unconfirmed", async t => {
  const summary = await client(t, {offline:true}).report("mail_briefing");
  assert.equal(summary.providerConfirmed, false);
  assert.equal(summary.partial, false);
  assert.equal(summary.counts.candidates, 2);
  assert.match(summary.warnings.join(" "), /offline/);
});

test("Missing Sent • the budget reply is invisible, so the answer is partial", async t => {
  const summary = await client(t, {missingSent:true}).report("mail_unanswered");
  assert.equal(summary.partial, true);
  assert.match(summary.warnings.join(" "), /Incomplete Inbox\/Sent coverage/);
  assert.ok(summary.items.some(m => m.messageId==="budget@example.org"));
});

test("Selected sources • sending is absent and a direct request never reaches the provider", async t => {
  const {calls, request, call} = client(t);
  const {tools} = await request("tools/list", {});
  assert.ok(tools.some(tool => tool.name==="mail_briefing"));
  assert.ok(!tools.some(tool => tool.name==="sendMail"));
  const result = await call("sendMail", {to:peer, subject:"Demo", body:"Synthetic"});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /disabled tool/);
  assert.deepEqual(calls, []);
});
