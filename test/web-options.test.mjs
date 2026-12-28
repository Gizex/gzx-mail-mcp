import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const manifestVersion=JSON.parse(readFileSync(new URL("../store/manifest.json",import.meta.url),"utf8")).version;
const html = new URL("../store/options.html",import.meta.url);
test("settings have complete English and Russian labels and no external installers", () => {
  const source = readFileSync(html,"utf8");
  const js = readFileSync(new URL("options.js",html),"utf8");
  for (const [,id] of js.matchAll(/byId\("([^"]+)"\)/g)) assert.ok(source.includes('id="'+id+'"'),id);
  for (const [,key] of source.matchAll(/data-label="([^"]+)"/g)) {
    assert.equal(js.split("\n    "+key+":").length,3,key);
  }
  assert.doesNotMatch(source+js,/setup\.cmd|\.zip|innerHTML/i);
});

// Run the full UI smoke test with GZX_TEST_PLAYWRIGHT set to a local Playwright installation.
test("first key, template, one-time token and revocation", {skip: !process.env.GZX_TEST_PLAYWRIGHT}, async t => {
  const {chromium} = createRequire(import.meta.url)(process.env.GZX_TEST_PLAYWRIGHT);
  const chrome = await chromium.launch({channel:"chrome",headless:true});
  t.after(()=>chrome.close());
  const page = await chrome.newPage();
  page.setDefaultTimeout(4000);
  const failures=[];
  page.on("pageerror",e=>failures.push(e.message));
  await page.addInitScript((manifestVersion) => {
    let grants, clients=[], change;
    Object.defineProperty(navigator,"clipboard",{value:{writeText:async text=>{ window.copied=text; }}});
    window.fakeStatus=(used, error="")=>{
      clients[0].lastUsed=used;
      window.serverError=error;
      change({clients:{}},"local");
    };
    window.browser={
      i18n:{getUILanguage:()=>"ru"},
      storage:{onChanged:{addListener(fn){change=fn;}},local:{
        get:async()=>({grants}),
        set:async data=>{grants=data.grants;if(!grants.full&&!grants.accountIds.length) clients=[];}
      }},
      accounts:{list:async()=>[{id:"1",name:"Team",type:"imap"}]},
      gzxCalendar:{listCalendars:async()=>[]},
      runtime:{
        getManifest:()=>({version:manifestVersion}),
        sendMessage:async msg=>{
          if(msg.type==="setGrants"){
            grants=msg.grants;
            if(!grants.full&&!grants.accountIds.length&&!grants.calendarIds.length) clients=[];
            return {ok:true};
          }
          if(msg.type==="createClient"){
            clients.push({name:msg.name,id:"1",lastUsed:0});
            return {id:"1",token:"example-test-key"};
          }
          if(msg.type==="revokeClient"){
            clients=clients.filter(c=>c.id!==msg.id);
            return {ok:true};
          }
          if(window.serverError==="missing") throw Error("Offline");
          if(window.serverError) return {url:"http://127.0.0.1:17831/mcp",connected:false,error:window.serverError,clients:structuredClone(clients)};
          return {url:"http://127.0.0.1:17831/mcp",connected:clients.length>0,error:clients.length?"":"clients",clients:structuredClone(clients)};
        }
      }
    };
  },manifestVersion);
  await page.goto(html.href);
  await page.waitForSelector("#accountIds input");
  assert.ok(await page.isDisabled("#create"));
  await page.check("#accountIds input");
  await page.click("#apply");
  await page.click("#create");
  await page.waitForSelector("#issued");
  assert.equal(await page.inputValue("#token"),"");
  assert.doesNotMatch(await page.textContent("#config"),/example-test-key/);
  await page.click("#windows summary");
  await page.click("#copySteps");
  const steps=await page.evaluate(()=>window.copied);
  assert.match(steps,/GZX_MAIL_TOKEN/);
  assert.match(steps,/bearer_token_env_var/);
  assert.doesNotMatch(steps,/example-test-key|setx|powershell/i);
  await page.click("#show");
  assert.equal(await page.inputValue("#token"),"example-test-key");
  await page.click("#done");
  assert.equal(await page.inputValue("#token"),"");
  await page.click("#language");
  assert.equal(await page.textContent("#status"),"Server running");
  assert.match(await page.textContent("#progress"), /Waiting for a successful/);
  await page.focus("#clients button");
  await page.evaluate(()=>window.fakeStatus(Date.now()));
  await page.waitForSelector('#progress[data-verified="true"]');
  assert.ok(await page.locator("#clients button:focus").count());
  assert.match(await page.textContent("#progress"), /successful tool call · Codex/);
  await verifySetup(page);
  await page.fill("#keyName","My client");
  await page.evaluate(()=>window.fakeStatus(Date.now(),"startup"));
  await page.waitForSelector("#retry");
  assert.ok(await page.locator("#keyName:focus").count());
  assert.equal(await page.inputValue("#keyName"),"My client");
  assert.equal(await page.getAttribute("#progress","data-verified"),"false");
  await page.evaluate(()=>window.fakeStatus(Date.now(),"missing"));
  await page.waitForFunction(()=>document.querySelector("#trouble").textContent.includes("cannot reach"));
  await page.evaluate(()=>window.fakeStatus(Date.now()));
  await page.waitForSelector('#progress[data-verified="true"]');
  await page.check("#full");
  assert.ok(await page.isVisible("#expanded"));
  assert.ok(await page.isDisabled("#apply"));
  await page.check("#accept");
  assert.ok(await page.isEnabled("#apply"));
  await page.check("#send");
  assert.ok(await page.isDisabled("#apply"));
  await page.check("#scoped");
  assert.ok(await page.isHidden("#expanded"));
  await page.click("#clients button");
  await page.waitForSelector("#clients li",{state:"detached"});
  await page.click("#create");
  await page.waitForSelector("#issued");
  await page.click("#revoke");
  await page.waitForSelector("#issued",{state:"hidden"});
  assert.ok(await page.isDisabled("#create"));
  assert.deepEqual(failures,[]);
});

async function verifySetup(page) {
  assert.ok(await page.isHidden("#setup"));
  await page.evaluate(()=>{
    window.setupCalls=[];
    window.browser.gzxSetup={
      preview:async (...args)=>{
        window.setupCalls.push(args);
        return {status:window.previewStatus||"ready",path:"test/config.json",backup:true,ticket:"test-ticket"};
      },
      install:async (...args)=>{
        window.setupCalls.push(args);
        return {status:window.installStatus||"installed",path:"test/config.json"};
      }
    };
  });
  const url="http://127.0.0.1:17831/mcp";
  const choose=async name=>page.check('[name="client"][value="'+name+'"]');
  const readTemplate=async()=>{
    await page.click("#copyConfig");
    const data=await page.evaluate(()=>window.copied);
    assert.doesNotMatch(data,/example-test-key/);
    return JSON.parse(data);
  };
  await choose("Cursor");
  const cursor=(await readTemplate()).mcpServers.gzx_mail;
  assert.deepEqual(cursor,{url,headers:{Authorization:"Bearer ${env:GZX_MAIL_CURSOR_TOKEN}"}});
  await page.click("#copyLink");
  const uri=new URL(await page.evaluate(()=>window.copied));
  assert.equal(uri.protocol,"cursor:");
  assert.equal(uri.host,"anysphere.cursor-deeplink");
  assert.equal(uri.pathname,"/mcp/install");
  assert.equal(uri.searchParams.get("name"),"gzx_mail");
  assert.deepEqual(JSON.parse(Buffer.from(uri.searchParams.get("config"),"base64")),cursor);
  await choose("VS Code");
  const vscode=await readTemplate();
  assert.deepEqual(vscode.servers.gzx_mail,{type:"http",url,headers:{Authorization:"Bearer ${input:gzx-mail-token}"}});
  assert.equal(vscode.inputs[0].password,true);
  assert.equal(vscode.inputs[0].id,"gzx-mail-token");
  assert.equal(vscode.inputs[0].type,"promptString");
  const vsLink=await page.getAttribute("#openClient","href");
  assert.ok(vsLink.startsWith("vscode:mcp/install?"));
  assert.deepEqual(JSON.parse(decodeURIComponent(vsLink.split("?")[1])),{name:"gzx_mail",...vscode.servers.gzx_mail,inputs:vscode.inputs});
  await choose("Claude Code");
  assert.equal(await page.getAttribute("#openClient","href"),null);
  assert.deepEqual((await readTemplate()).mcpServers.gzx_mail,{type:"http",url,headers:{Authorization:"Bearer ${GZX_MAIL_CLAUDE_TOKEN}"}});
  await page.click("#cli summary");
  await page.click("#copyCommand");
  assert.match(await page.evaluate(()=>window.copied),/claude mcp add .*'Authorization: Bearer \$\{GZX_MAIL_CLAUDE_TOKEN\}'$/);
  await choose("Gemini CLI");
  assert.match(await page.textContent("#auth"),/security.allowedEnvironmentVariables/);
  assert.deepEqual((await readTemplate()).mcpServers.gzx_mail,{httpUrl:url,headers:{Authorization:"Bearer ${GZX_MAIL_GEMINI_TOKEN}"}});
  await choose("OpenCode");
  const openCode=(await readTemplate()).mcp.servers.gzx_mail;
  assert.deepEqual(openCode,{type:"remote",url,oauth:false,headers:{Authorization:"Bearer {env:GZX_MAIL_OPENCODE_TOKEN}"}});
  await page.check("#legacy");
  assert.ok(await page.isHidden("#setup"));
  assert.deepEqual((await readTemplate()).mcp.gzx_mail,openCode);
  await choose("HTTP");
  assert.ok(await page.isHidden("#setup"));
  assert.deepEqual((await readTemplate()).mcpServers.gzx_mail,{type:"http",url,headers:{Authorization:"Bearer <token>"}});
  await choose("Codex");
  assert.match(await page.textContent("#command"),/--bearer-token-env-var GZX_MAIL_TOKEN$/);
  assert.deepEqual(await page.evaluate(()=>window.setupCalls),[]);
  await page.click("#preview");
  assert.equal(await page.textContent("#destination"),"test/config.json");
  assert.ok(await page.isVisible("#backup"));
  await page.click("#cancel");
  assert.ok(await page.isHidden("#install"));
  await page.click("#preview");
  await choose("VS Code");
  assert.ok(await page.isHidden("#install"));
  assert.deepEqual(await page.evaluate(()=>window.setupCalls),[["codex"],["codex"]]);
  await page.evaluate(()=>{window.installStatus="changed";});
  await page.click("#preview");
  await page.click("#install");
  assert.match(await page.textContent("#setupFeedback"),/changed/);
  assert.ok(await page.isHidden("#install"));
  await page.evaluate(()=>{window.installStatus="installed";});
  await page.click("#preview");
  await page.click("#install");
  assert.equal(await page.getAttribute("#setupFeedback","data-installed"),"true");
  assert.deepEqual(await page.evaluate(()=>window.setupCalls.slice(2)),[["vscode"],["vscode","test-ticket"],["vscode"],["vscode","test-ticket"]]);
  await choose("Cursor");
  for (const status of ["exists","unsupported","invalid","conflict","error"]) {
    await page.evaluate(value=>{window.previewStatus=value;},status);
    await page.click("#preview");
    assert.ok(await page.isHidden("#install"));
    assert.ok(await page.textContent("#setupFeedback"));
    assert.ok(await page.isVisible("#config"));
  }
  await choose("Codex");
}
