import { version } from "../dist/transport.js";
import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import { createServer } from "node:http";
import { mkdtemp, writeFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { randomBytes } from "node:crypto";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
test("stdio negotiates, hides send by default and redacts upstream errors",async t=>{
  const client = new Client({name:"offline",version:"1"});
  const dir = await mkdtemp(resolve(tmpdir(), "gzx-mock-"));
  const file = resolve(dir,"connection.json");
  const token = randomBytes(32).toString("hex");
  const server = createServer(async (req,res)=>{
    if (req.headers.authorization !== "Bearer " + token) return res.writeHead(403).end();
    let body = "";
    for await (const chunk of req) body += chunk;
    const {id,method,params} = JSON.parse(body);
    const result = method === "tools/list" ?
      {tools:["sendMail","listAccounts","displayMessage"].map(name=>({name,inputSchema:{type:"object"}}))} :
      {content:[{type:"text",text:params.name==="listAccounts"?"[]":"secret-fake-token"}],isError:params.name!=="listAccounts"};
    res.end(JSON.stringify({jsonrpc:"2.0",id,result}));
  });
  await new Promise(done=>server.listen(0,"127.0.0.1",done));
  t.after(async ()=>{ server.close(); await rm(dir,{recursive:true,force:true}); });
  await writeFile(file,JSON.stringify({product:"gzx-mail-mcp",version,port:server.address().port,token}),{mode:0o600});
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/index.js"],
    env:{GZX_CONNECTION_FILE:file,GZX_ALLOW_SEND:"0"}}));
  assert.equal(client.getServerVersion().name,"gzx-mail-mcp");
  const names = (await client.listTools()).tools.map(t=>t.name);
  assert.ok(names.includes("listAccounts"));
  assert.ok(!names.some(n=>["sendMail","displayMessage","gzx_owl_send"].includes(n)));
  assert.ok(names.includes("mail_search") && !names.includes("gzx_accounts"));
  assert.equal((await client.listResources()).resources.length,2);
  const result = await client.callTool({name:"listAccounts",arguments:{}});
  assert.equal(result.content[0].text,"[]");
  const error = await client.callTool({name:"mail_index",arguments:{accountId:"work",query:"Test"}});
  assert.equal(error.isError,true);
  assert.doesNotMatch(JSON.stringify(error),/secret-fake/);
  await writeFile(file,JSON.stringify({product:"gzx-mail-mcp",version:"0.0.1",port:server.address().port,token}));
  const mismatch = await client.callTool({name:"mail_health",arguments:{}});
  assert.equal(mismatch.isError, true);
  assert.match(mismatch.content[0].text, /versions differ/);
  assert.ok(!JSON.stringify(mismatch).includes(token));
});
