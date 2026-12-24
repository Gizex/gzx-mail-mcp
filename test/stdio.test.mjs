import test from "node:test";
import assert from "node:assert/strict";
import { resolve } from "node:path";
import {Client} from "@modelcontextprotocol/sdk/client/index.js";
import {StdioClientTransport} from "@modelcontextprotocol/sdk/client/stdio.js";
test("stdio negotiates, hides send by default and redacts upstream errors",async t=>{
  const client = new Client({name:"offline",version:"1"});
  t.after(()=>client.close());
  await client.connect(new StdioClientTransport({command:process.execPath,args:["dist/index.js"],
    env:{GZX_BRIDGE:resolve("test/mock.mjs"),GZX_ALLOW_SEND:"0"}}));
  assert.equal(client.getServerVersion().name,"gzx-mail-mcp");
  assert.equal((await client.listTools()).tools.some(t=>t.name==="gzx_owl_send"),false);
  const result = await client.callTool({name:"gzx_accounts",arguments:{}});
  assert.equal(result.content[0].text,"[]");
  const error = await client.callTool({name:"gzx_find_receipt",arguments:{accountId:"work",folder:"sent",subject:"Test"}});
  assert.equal(error.isError,true);
  assert.doesNotMatch(JSON.stringify(error),/secret-fake/);
});
