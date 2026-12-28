import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import { z } from "zod";
import type { Entry } from "./catalog.js";
import { type Call, dispatch, list, mail, prepare, Refusal, send } from "./mail.js";

export function helpersFor(call: Call, ledger: string, allowSend: boolean) {
  const helpers = new Map<string, Entry>();
  function helper<T extends z.ZodObject>(name: string, description: string, schema: T,
      run: (input: z.infer<T>) => Promise<unknown>, readOnlyHint = true) {
    const inputSchema = z.toJSONSchema(schema, {target:"draft-7", io:"input"}) as Tool["inputSchema"];
    helpers.set(name, {
      tool: {name, description, inputSchema, annotations: {readOnlyHint, destructiveHint: !readOnlyHint}},
      run: args => run(schema.parse(args))
    });
  }
  helper("gzx_accounts", "List accessible accounts and identities.", z.strictObject({}), () => list(call));
  helper("gzx_owl_preflight", "Validate an explicit Owl identity and one plaintext recipient without sending.",
    mail, async input => {
      await prepare(call, input);
      return {ready: true, from: input.from, to: input.to};
    });
  if (allowSend) {
    helper("gzx_owl_send",
      "Send one authorized plain text message via Thunderbird compose without a window. Supply a unique UUID per intent. Never retry an uncertain submission with a new ID.",
      send, input => dispatch(call, input, ledger), false);
  }
  const lookup = z.strictObject({ accountId: z.string().min(1), folder: z.enum(["inbox","sent"]),
    subject: z.string().regex(/^[a-zA-Z0-9 _-]{1,160}$/) });
  helper("gzx_find_receipt",
    "Refresh Inbox or Sent and return exact simple-subject matches with indexed sender and message ID. An empty result is inconclusive.",
    lookup, async input => {
    const folders = z.array(z.object({accountId:z.string(), type:z.string(), path:z.string()}))
      .parse(await call("listFolders", {accountId: input.accountId}))
      .filter(f => f.accountId === input.accountId && f.type === input.folder);
    if (folders.length !== 1) throw new Refusal("No unique folder for this account.");
    const folderPath = folders[0].path;
    await call("refreshFolder", {folderPath, timeoutMs: 5000});
    const {messages:rows} = z.object({messages:z.array(z.object({subject:z.string(), author:z.string(), id:z.string()}))})
      .parse(await call("searchMessages", {folderPath, query: "subject:" + input.subject,
        includeSubfolders: false, dedupByMessageId: false, offset: 0, maxResults: 20}));
    return rows.filter(row => row.subject === input.subject);
  });
  return helpers;
}
