import { isAbsolute } from "node:path";
import { z } from "zod";
import type { Entry } from "./catalog.js";
import { type Call, list, mail, Refusal, reserve } from "./mail.js";

const messageId = z.string().max(998).regex(/^[^<>\s@\x00-\x1f\x7f]+@[^<>\s@\x00-\x1f\x7f]+$/);
const controls = {
  dryRun: z.boolean().default(true),
  requestId: z.uuid().optional().describe("Unique UUID per authorized submission. Required with dryRun=false.")
};
const compose = mail.omit({accountId:true, identityId:true}).extend({
  ...controls, attachments: z.array(z.string().refine(isAbsolute)).max(20).optional()
});
const reply = z.strictObject({
  ...controls, folderPath: z.string().min(1), messageId, body: mail.shape.body, from: z.email().optional()
});
const receipt = z.strictObject({from:z.email(), to:z.email(), messageId});
const folders = z.array(z.object({accountId:z.string(), path:z.string().min(1), type:z.string()}));
type Accounts = Awaited<ReturnType<typeof list>>;

function identities(accounts: Accounts, email: string) {
  return accounts.flatMap(account => account.identities
    .filter(i => i.email.toLowerCase() === email.toLowerCase())
    .map(i => ({...i, accountId:account.id})));
}
function sender(accounts: Accounts, email: string) {
  const matches = identities(accounts, email);
  if (matches.length !== 1 || !matches[0].id ||
      accounts.flatMap(a => a.identities).filter(i => i.id === matches[0].id).length !== 1)
    throw new Refusal("Expected one accessible identity matching the sender email.");
  return matches[0];
}

// Accept one bare mailbox or an unambiguous display name and angle address.
function mailbox(value: string) {
  const match = /^(?:"[^"\\\r\n]*"|[^<>,;:@\r\n"]*)\s*<([^<>]+)>$/.exec(value.trim());
  const email = z.email().safeParse(match ? match[1] : value.trim());
  if (!email.success) throw new Refusal("Expected one unambiguous mailbox.");
  return email.data;
}

async function verify(call: Call, accounts: Accounts, input: z.infer<typeof receipt>) {
  const source = sender(accounts, input.from);
  const destinations = identities(accounts, input.to);
  async function check(accountId: string, type: "sent" | "inbox") {
    try {
      const matches = folders.parse(await call("listFolders", {accountId}))
        .filter(f => f.accountId === accountId && f.type === type);
      if (matches.length !== 1) return false;
      const folderPath = matches[0].path;
      await call("refreshFolder", {folderPath, timeoutMs:5000});
      const row = z.object({id:z.string(), author:z.string(), recipients:z.string()})
        .parse(await call("getMessageHeaders", {folderPath, messageId:input.messageId}));
      return row.id === input.messageId && mailbox(row.author).toLowerCase() === input.from.toLowerCase()
        && mailbox(row.recipients).toLowerCase() === input.to.toLowerCase();
    } catch {
      // Missing, inaccessible or not yet indexed. Never turn a read failure into a send retry.
      return false;
    }
  }
  const sentVerified = await check(source.accountId, "sent");
  const inboxVerified = destinations.length === 1 && await check(destinations[0].accountId, "inbox");
  return {...input, sentVerified, inboxVerified, deliveryVerified:sentVerified && inboxVerified};
}

async function original(call: Call, accounts: Accounts, input: z.infer<typeof reply>) {
  const {folderPath, messageId} = input;
  const matches = folders.parse(await call("listFolders", {folderPath})).filter(f => f.path === folderPath);
  const account = matches.length === 1 && accounts.find(a => a.id === matches[0].accountId);
  if (!account || (!input.from && account.identities.length !== 1))
    throw new Refusal("Expected one original account. Specify from if it has multiple identities.");
  const identity = sender(accounts, input.from ?? account.identities[0].email);
  if (identity.accountId !== account.id || !z.email().safeParse(identity.email).success)
    throw new Refusal("Reply sender must belong to the original account.");
  const header = z.object({id:z.literal(messageId), author:z.string(), subject:z.string()})
    .parse(await call("getMessageHeaders", {folderPath, messageId}));
  return {identity, to:mailbox(header.author), subject:"Re: " + header.subject};
}

export function outbound(call: Call, ledger: string, allowSend: boolean): Entry[] {
  async function submit(input: z.infer<typeof compose> | z.infer<typeof reply>) {
    if (!input.dryRun && (!allowSend || !input.requestId))
      throw new Refusal("Sending requires send permission and a unique UUID requestId.");
    const accounts = await list(call);
    const {identity, to, subject} = "messageId" in input ? await original(call, accounts, input) :
      {identity:sender(accounts, input.from), to:input.to, subject:input.subject};
    const args = {from:identity.id, to, body:input.body, isHtml:false, includeSignature:false, skipReview:true};
    const draft = {...args, subject, ...("attachments" in input && {attachments:input.attachments})};
    // dryRunCompose checks the envelope and automatic copies. Reply quoting is native at send time.
    const report = z.object({
      wouldSucceed:z.literal(true), mode:z.literal("direct-send"), isHtml:z.literal(false),
      resolvedIdentity:z.object({id:z.literal(identity.id), email:z.literal(identity.email)}),
      recipients:z.object({to:z.literal(1), cc:z.literal(0), bcc:z.literal(0)}),
      blockers:z.tuple([]), warnings:z.tuple([]),
      attachments:z.array(z.object({name:z.string(), size:z.number()})).length(draft.attachments?.length ?? 0)
    }).safeParse(await call("dryRunCompose", draft));
    if (!report.success) throw new Refusal("Preflight refused. Check identity, automatic copies and attachments.");
    const envelope = {from:identity.email, to};
    if (input.dryRun) return {status:"preview", ...envelope, subject, attachments:report.data.attachments, allowSend};
    await reserve(input.requestId!, ledger);
    let result;
    try {
      const response = "messageId" in input ?
        await call("replyToMessage", {...args, folderPath:input.folderPath, messageId:input.messageId, replyAll:false}) :
        await call("sendMail", draft);
      result = z.object({success:z.literal(true), error:z.undefined().optional(),
        message:z.literal("messageId" in input ? "Reply sent" : "Message sent"), messageId:z.unknown().optional()
      }).parse(response);
    } catch {
      throw new Refusal("Outcome unknown. Do not resend. Check Sent, Outbox and recipient.");
    }
    const id = messageId.safeParse(typeof result.messageId === "string" ?
      result.messageId.replace(/^<([^<>]+)>$/, "$1") : result.messageId);
    const evidence = id.success ? await verify(call, accounts, {...envelope, messageId:id.data}) :
      {...envelope, sentVerified:false, inboxVerified:false, deliveryVerified:false};
    return {status:"submitted", requestId:input.requestId, ...evidence};
  }

  function entry<T extends z.ZodObject>(name:string, description:string, schema:T,
      run:(input:z.infer<T>) => Promise<unknown>, readOnlyHint:boolean): Entry {
    const inputSchema = z.toJSONSchema(schema, {target:"draft-7", io:"input"}) as Entry["tool"]["inputSchema"];
    return {tool:{name, description, inputSchema, annotations:{readOnlyHint, destructiveHint:!readOnlyHint, openWorldHint:true}},
      run:async args => run(schema.parse(args))};
  }
  const policy = allowSend ? "Preview by default. Only submit with explicit authorization, dryRun=false and a unique requestId. Never retry an uncertain send." : "Preview only.";
  return [
    entry("mail_send", "Plain text from one exact email to one address. Attachments require absolute paths. " + policy, compose, submit, !allowSend),
    entry("mail_reply", "Quote the original and reply only to its From address, ignoring Reply-To. Uses original account. Preview checks envelope only. " + policy, reply, submit, !allowSend),
    entry("mail_receipt", "Check Sent and accessible local Inbox by exact unbracketed RFC Message-ID, From and To. False is inconclusive.",
      receipt, async input => verify(call, await list(call), input), true)
  ];
}
