import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { homedir } from "node:os";
import { readFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { isAbsolute, join } from "node:path";
import { z } from "zod";
import { type Call, dispatch, list, mail, prepare, Refusal, send } from "./mail.js";

const info = {name: "gzx-mail-mcp", version: "0.1.0"};
const backend = new Client(info);
const server = new McpServer(info);
const ledger = join(homedir(), ".gzx-mail-mcp", "requests");
const call: Call = async (name, args) => {
  const result = await backend.callTool({name, arguments: args}, undefined,
    {timeout: name === "sendMail" ? 135000 : 20000});
  const content = result.content;
  if (result.isError || !Array.isArray(content) || content.length !== 1 ||
      content[0].type !== "text") throw new Error();
  const value = JSON.parse(content[0].text);
  if (value?.error) throw new Error();
  return value;
};

async function respond(run: () => Promise<unknown>) {
  try {
    return {content: [{type: "text" as const, text: JSON.stringify(await run())}]};
  } catch (err) {
    const text = err instanceof Refusal ? err.message : "Backend unavailable or unexpected response. Check Thunderbird and extension permissions.";
    return {isError: true, content: [{type: "text" as const, text}]};
  }
}

const read = {readOnlyHint: true};
server.registerTool("gzx_accounts", {description: "List accessible accounts and identities.", inputSchema: {}, annotations: read},
  () => respond(() => list(call)));
server.registerTool("gzx_owl_preflight", {
  description: "Validate an explicit Owl identity and one plaintext recipient without sending.",
  inputSchema: mail, annotations: read
}, input => respond(async () => {
  await prepare(call, input);
  return {ready: true, from: input.from, to: input.to};
}));
if (process.env.GZX_ALLOW_SEND === "1") {
  server.registerTool("gzx_owl_send", {
    description: "Send one authorized plain text message via Thunderbird compose without a window. Supply a unique UUID per intent. Never retry an uncertain submission with a new ID.",
    inputSchema: send, annotations: {readOnlyHint: false, destructiveHint: true, openWorldHint: true}
  }, input => respond(() => dispatch(call, input, ledger)));
}

const lookup = z.strictObject({ accountId: z.string().min(1), folder: z.enum(["inbox","sent"]),
  subject: z.string().regex(/^[a-zA-Z0-9 _-]{1,160}$/) });
server.registerTool("gzx_find_receipt", {
  description: "Refresh Inbox or Sent and return exact simple-subject matches with indexed sender and message ID. An empty result is inconclusive.",
  inputSchema: lookup, annotations: read
}, input => respond(async () => {
  const folders = z.array(z.object({accountId:z.string(), type:z.string(), path:z.string()}))
    .parse(await call("listFolders", {accountId: input.accountId}))
    .filter(f => f.accountId === input.accountId && f.type === input.folder);
  if (folders.length !== 1) throw new Refusal("No unique folder for this account.");
  const folderPath = folders[0].path;
  await call("refreshFolder", {folderPath, timeoutMs: 5000});
  const rows = z.array(z.object({subject:z.string(), author:z.string(), id:z.string()}))
    .parse(await call("searchMessages", {folderPath, query: "subject:" + input.subject,
      includeSubfolders: false, dedupByMessageId: false, maxResults: 20}));
  return rows.filter(row => row.subject === input.subject);
}));

async function main() {
  const bridge = process.env.GZX_BRIDGE;
  if (!bridge || !isAbsolute(bridge)) throw new Error();
  const connection = process.env.THUNDERBIRD_MCP_CONNECTION_FILE;
  if (process.env.GZX_ALLOW_SEND === "1") {
    if (!connection || !isAbsolute(connection)) throw new Error();
    const hash = createHash("sha256").update(await readFile(bridge)).digest("hex");
    if (hash !== "19d099d0cb99c85e4f0579e1c01cfceb9a193f6cb7fbf2ebdad9de9cbd1b7256") throw new Error();
  }
  await backend.connect(new StdioClientTransport({command: process.execPath, args: [bridge], stderr: "ignore",
    env: connection ? {THUNDERBIRD_MCP_CONNECTION_FILE: connection} : {}}));
  if (backend.getServerVersion()?.name !== "thunderbird-mcp") throw new Error();
  server.server.onclose = () => { void backend.close(); };
  await server.connect(new StdioServerTransport());
}
main().catch(async () => {
  console.error("GZX startup failed. Check GZX_BRIDGE, release checksum and THUNDERBIRD_MCP_CONNECTION_FILE.");
  await backend.close();
  process.exitCode = 1;
});
