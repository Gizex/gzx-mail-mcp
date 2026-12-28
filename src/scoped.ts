import { z } from "zod";
import type { Tool } from "@modelcontextprotocol/sdk/types.js";
import type { Entry } from "./catalog.js";
import type { Call } from "./mail.js";
import { workflows } from "./workflows.js";
import { agenda } from "./agenda.js";

export function scoped(call:Call):Entry[] {
  function direct(name:string, description:string, shape:z.ZodRawShape={}):Entry {
    const schema=z.strictObject(shape);
    return {tool:{name,description,inputSchema:z.toJSONSchema(schema,{target:"draft-7", io:"input"}) as Tool["inputSchema"],
      annotations:{readOnlyHint:true,destructiveHint:false}},run:args=>call(name,schema.parse(args))};
  }
  const tools = [
    direct("listAccounts","List shared Thunderbird accounts and identities."),
    direct("listFolders","List shared folders and their exact paths.",{accountId:z.string().min(1).optional()}),
    direct("getMessage","Read one unencrypted message as text. Use identifiers from mail_search.",
      {messageId:z.string().min(1).max(998),folderPath:z.string().min(1).max(2048)}),
    direct("listCalendars","List shared calendars."),
    ...workflows(call), ...agenda(call).filter(e=>["calendar_agenda","calendar_prepare"].includes(e.tool.name))
  ];
  const search=tools.find(e=>e.tool.name==="mail_search")!.tool;
  delete search.inputSchema.properties!.searchBody;
  search.description="Search Inbox and Sent headers or one exact folderPath. Thunderbird may fetch messages to verify headers. Use from:, to:, cc:, subject:, mid: or empty query. Pass nextCursor as cursor with identical filters to continue.";
  return tools;
}
