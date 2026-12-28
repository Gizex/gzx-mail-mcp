import { isAbsolute } from "./platform.js";
import { z } from "zod";
import type { Entry } from "./catalog.js";
import { type Call, list, mail, Refusal, reserve } from "./mail.js";

const messageId = z.string().max(998).regex(/^[^<>\s@\x00-\x1f\x7f]+@[^<>\s@\x00-\x1f\x7f]+$/);
const controls = {
  dryRun: z.boolean().default(true),
  requestId: z.uuid().optional().describe("Unique UUID per authorized submission. Required with dryRun=false.")
};
const options = {
  ...controls, attachments: z.array(z.string().refine(isAbsolute)).max(20).optional(),
  isHtml: z.boolean().default(false).describe("Simple formatting tags and HTTPS/mailto links only, no styles or embedded resources."),
  includeSignature: z.boolean().default(false).describe("Append the configured Thunderbird text or HTML signature when available.")
};
const compose = mail.omit({accountId:true, identityId:true}).extend(options);
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const source = { ...options, folderPath:z.string().min(1), messageId, from:z.email().optional(),
  confirmedOriginalSha256:digest.optional().describe("Required for submission. Copy from the reviewed original preview.") };
const reply = z.strictObject({
  ...source, body:mail.shape.body, replyAll:z.boolean().default(false),
  confirmedRecipients:z.array(z.email()).max(100).optional().describe("Exact preview recipients, To followed by Cc, in order.")
});
const filename = z.string().min(1).max(1024).regex(/^[^\x00-\x1f\x7f]+$/);
const forward = z.strictObject({
  ...source, to:z.email(), body:z.string().max(100000).default(""),
  confirmedAttachments:z.array(filename).optional().describe("Exact original attachment names in preview order.")
});
const originalFiles = z.array(z.object({name:filename, size:z.int().nonnegative().nullable()}));
const originalReply = z.object({author:z.email(), to:z.email(), cc:z.array(z.email()).max(99)});
type Original = z.infer<typeof reply> | z.infer<typeof forward>;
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
  async function check(accountId: string, type: "sent" | "inbox" | "junk") {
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
  const junkVerified = !inboxVerified && destinations.length === 1 && await check(destinations[0].accountId, "junk");
  return {...input, sentVerified, inboxVerified, junkVerified,
    deliveryVerified:sentVerified && (inboxVerified || junkVerified)};
}

async function original(call: Call, accounts: Accounts, input: Original) {
  const {folderPath, messageId} = input;
  const matches = folders.parse(await call("listFolders", {folderPath})).filter(f => f.path === folderPath);
  const account = matches.length === 1 && accounts.find(a => a.id === matches[0].accountId);
  if (!account || (!input.from && account.identities.length !== 1))
    throw new Refusal("Expected one original account. Specify from if it has multiple identities.");
  const identity = sender(accounts, input.from ?? account.identities[0].email);
  if (identity.accountId !== account.id || !z.email().safeParse(identity.email).success)
    throw new Refusal("Sender must belong to the original account.");
  const header = z.object({id:z.literal(messageId), author:z.string(), subject:z.string(),
    encryptedContentWithheld:z.literal(false).optional()})
    .parse(await call("getMessageHeaders", {folderPath, messageId}));
  if ("to" in input) return {identity, to:input.to, subject:"Fwd: " + header.subject};
  return {identity, to:mailbox(header.author), subject:"Re: " + header.subject.replace(/^Re:\s*/i, "")};
}

function checkHtml(body:string) {
  // The headless compose service must not fetch caller-controlled resources.
  const tag = /^<\/?(?:p|div|br|strong|b|i|em|u|s|pre|code|ul|ol|li|blockquote|table|thead|tbody|tr|td|th|hr)\s*\/?>$/i;
  const link = /^<a\s+href="(?:https:\/\/|mailto:)[^<>"\s\x00-\x1f]+">$|^<\/a>$/i;
  for (const item of body.match(/<[^<]*?(?:>|(?=<)|$)/g) ?? []) {
    if (!tag.test(item) && !link.test(item)) throw new Refusal("Unsupported HTML. Use simple formatting and HTTPS/mailto links only.");
  }
}

function confirm(expected:string[], supplied:string[]|undefined, required:boolean, field:string) {
  if ((required || supplied) && JSON.stringify(expected) !== JSON.stringify(supplied))
    throw new Refusal("Review the latest preview and provide " + field + " in the exact order shown.");
}

export function outbound(call: Call, ledger: string, allowSend: boolean, allowWrite = false): Entry[] {
  const localFiles = allowWrite || allowSend;
  async function submit(input: z.infer<typeof compose> | Original) {
    if (!localFiles && input.attachments)
      throw new Refusal("Local attachments require write or send permission.");
    if (!input.dryRun && (!allowSend || !input.requestId))
      throw new Refusal("Sending requires send permission and a unique UUID requestId.");
    if (input.isHtml) checkHtml(input.body);
    const accounts = await list(call);
    const {identity, to:initialTo, subject} = "messageId" in input ? await original(call, accounts, input) :
      {identity:sender(accounts, input.from), to:input.to, subject:input.subject};
    const action = !("messageId" in input) ? undefined : !("replyAll" in input) ? "forward" :
      input.replyAll ? "replyAll" : "reply";
    const args = {from:identity.id, body:input.body, isHtml:input.isHtml,
      includeSignature:input.includeSignature, skipReview:true,
      ...(input.attachments && {attachments:input.attachments})};
    const draft = {...args, to:initialTo, subject};
    const raw = await call("dryRunCompose", {...draft, ...("messageId" in input && {
      originalAction:action, originalMessageId:input.messageId, originalFolderPath:input.folderPath
    })});
    let to = initialTo, cc:string[] = [];
    let originalAttachments:z.infer<typeof originalFiles> = [];
    let confirmedOriginalSha256:string|undefined;
    if (action) {
      const preview = z.object({original:z.object({action:z.literal(action), sha256:digest, attachments:originalFiles}).passthrough()}).safeParse(raw);
      if (!preview.success) throw new Refusal("Cannot verify original. Check read permission, encryption, MIME and attachment restrictions.");
      originalAttachments = preview.data.original.attachments;
      confirmedOriginalSha256 = preview.data.original.sha256;
      if (action !== "forward") {
        const envelope = originalReply.parse(preview.data.original);
        if (envelope.author.toLowerCase() !== initialTo.toLowerCase() ||
            (action !== "replyAll" && envelope.cc.length) || originalAttachments.length)
          throw new Refusal("Original author or recipient plan changed.");
        ({to, cc} = envelope);
        const emails = [to, ...cc].map(address => address.toLowerCase());
        if (new Set(emails).size !== emails.length || cc.some(address => identities(accounts,address).length))
          throw new Refusal("Unexpected self copy or duplicate recipient.");
      }
    }
    const report = z.object({
      wouldSucceed:z.literal(true), mode:z.literal("direct-send"), isHtml:z.literal(input.isHtml),
      resolvedIdentity:z.object({id:z.literal(identity.id), email:z.literal(identity.email)}),
      recipients:z.object({to:z.literal(1), cc:z.literal(cc.length), bcc:z.literal(0)}),
      blockers:z.tuple([]), warnings:z.tuple([]),
      attachments:z.array(z.object({name:z.string(), size:z.number()})).length(draft.attachments?.length ?? 0)
    }).safeParse(raw);
    if (!report.success) throw new Refusal("Preflight refused. Check identity, automatic copies and attachments.");
    const envelope = {from:identity.email, to};
    const redirected = to.toLowerCase() !== initialTo.toLowerCase();
    const names = originalAttachments.map(a => a.name);
    if (input.dryRun) return {status:"preview", ...envelope, cc, subject, isHtml:input.isHtml,
      includeSignature:input.includeSignature, attachments:report.data.attachments, allowSend,
      ...(action && {quoteOriginal:true, action, confirmedOriginalSha256}), ...(redirected && {originalAuthor:initialTo}),
      ...((redirected || action === "replyAll") && {confirmedRecipients:[to,...cc]}),
      ...(action === "forward" && {originalAttachments, confirmedAttachments:names})};
    if ("replyAll" in input) confirm([to,...cc],input.confirmedRecipients,redirected || input.replyAll,"confirmedRecipients");
    else if ("messageId" in input) confirm(names,input.confirmedAttachments,names.length > 0,"confirmedAttachments");
    if ("messageId" in input && input.confirmedOriginalSha256 !== confirmedOriginalSha256)
      throw new Refusal("Missing or stale confirmedOriginalSha256. Review the original again before sending.");
    await reserve(input.requestId!, ledger);
    let result;
    try {
      // Always pass the exact checked envelope. Native replyAll could add unreviewed recipients.
      const response = !("messageId" in input) ? await call("sendMail", draft) :
        "replyAll" in input ? await call("replyToMessage", {...args, to, folderPath:input.folderPath,
          messageId:input.messageId, expectedOriginalSha256:confirmedOriginalSha256, replyAll:false, ...(cc.length && {cc:cc.join(", ")})}) :
        await call("forwardMessage", {...args, to, folderPath:input.folderPath,
          messageId:input.messageId, expectedOriginalSha256:confirmedOriginalSha256, expectedOriginalAttachments:names});
      result = z.object({success:z.literal(true), error:z.undefined().optional(),
        message:z.literal(action === "forward" ? "Forward sent with " + (names.length + report.data.attachments.length) +
          " attachment(s)" : action ? "Reply sent" : "Message sent"), messageId:z.unknown().optional()
      }).parse(response);
    } catch {
      throw new Refusal("Outcome unknown. Do not resend. Check Sent, Outbox and recipient.");
    }
    const id = messageId.safeParse(typeof result.messageId === "string" ?
      result.messageId.replace(/^<([^<>]+)>$/, "$1") : result.messageId);
    const evidence = id.success ? await verify(call, accounts, {...envelope, messageId:id.data}) :
      {...envelope, sentVerified:false, inboxVerified:false, junkVerified:false, deliveryVerified:false};
    return {status:"submitted", requestId:input.requestId, ...evidence, cc,
      ...(cc.length && {verificationScope:"Primary To only. Cc delivery unverified."})};
  }

  function entry<T extends z.ZodObject>(name:string, description:string, schema:T,
      run:(input:z.infer<T>) => Promise<unknown>, readOnlyHint:boolean): Entry {
    const inputSchema = z.toJSONSchema(schema, {target:"draft-7", io:"input"}) as Entry["tool"]["inputSchema"];
    if (!localFiles) delete inputSchema.properties?.attachments;
    return {tool:{name, description, inputSchema, annotations:{readOnlyHint, destructiveHint:!readOnlyHint, openWorldHint:true}},
      run:async args => run(schema.parse(args))};
  }
  const policy = allowSend ? "Preview by default. Only submit with explicit authorization, dryRun=false and a unique requestId. Never retry an uncertain send." : "Preview only.";
  return [
    entry("mail_send", "Send plain text or basic HTML from one exact email to one address. " + (localFiles ? "Attachments require absolute paths. " : "") + policy, compose, submit, !allowSend),
    entry("mail_reply", "Quote the original as text. Honor a single Reply-To. For redirected replies or replyAll, review To and Cc then supply confirmedRecipients from preview. " + policy, reply, submit, !allowSend),
    entry("mail_forward", "Forward original text and original files from the source account. Review originalAttachments then supply confirmedAttachments from preview. " + (localFiles ? "Use attachments to add extra files. " : "") + policy, forward, submit, !allowSend),
    entry("mail_receipt", "Check Sent, destination Inbox and then Junk by exact unbracketed RFC Message-ID, From and To. Report junkVerified separately. False is inconclusive. Never resend automatically.",
      receipt, async input => verify(call, await list(call), input), true)
  ];
}
