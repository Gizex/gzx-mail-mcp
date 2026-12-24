import { z } from "zod";
import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { createHash } from "node:crypto";

export type Call = (name: string, args: Record<string, unknown>) => Promise<unknown>;
export const mail = z.strictObject({
  accountId: z.string().min(1), identityId: z.string().min(1),
  from: z.email(), to: z.email(),
  subject: z.string().min(1).max(200).regex(/^[^\x00-\x1f\x7f]+$/),
  body: z.string().min(1).max(100000)
});
export const send = mail.extend({ requestId: z.uuid() });
const accounts = z.array(z.object({
  id: z.string(), type: z.string(),
  identities: z.array(z.object({ id: z.string(), email: z.string() }))
}));
export async function list(call: Call) {
  return accounts.parse(await call("listAccounts", {})).filter(a => a.identities.length);
}

export class Refusal extends Error {}
export async function prepare(call: Call, input: z.infer<typeof mail>) {
  const all = await list(call);
  const matches = all.flatMap(a => a.identities.map(i => ({a, i})))
    .filter(({i}) => i.id === input.identityId || i.email.toLowerCase() === input.from.toLowerCase());
  const selected = matches[0];
  if (matches.length !== 1 || selected.a.id !== input.accountId ||
      !["owl", "owl-ews", "owl-eas", "owl-graph"].includes(selected.a.type) ||
      selected.i.id !== input.identityId || selected.i.email !== input.from)
    throw new Refusal("Expected one exact Owl account / identity / email match.");
  const args = { from: input.identityId, to: input.to, subject: input.subject, body: input.body,
    isHtml: false, includeSignature: false, skipReview: true };
  const report = z.object({
    wouldSucceed: z.literal(true), mode: z.literal("direct-send"),
    resolvedIdentity: z.object({ id: z.literal(input.identityId), email: z.literal(input.from) }),
    recipients: z.object({to: z.literal(1), cc: z.literal(0), bcc: z.literal(0)}),
    isHtml: z.literal(false), blockers: z.tuple([]), warnings: z.tuple([]), attachments: z.tuple([])
  }).safeParse(await call("dryRunCompose", args));
  if (!report.success) throw new Refusal("Preflight refused. Check direct-send permission, identity and automatic copies.");
  return args;
}

export async function dispatch(call: Call, input: z.infer<typeof send>, dir: string) {
  const args = await prepare(call, input);
  await reserve(input.requestId, dir);
  try {
    const result = await call("sendMail", args);
    if (z.object({success: z.literal(true), message: z.literal("Message sent"), error: z.undefined().optional()}).safeParse(result).success)
      return {status: "submitted", deliveryVerified: false, requestId: input.requestId};
  } catch { /* A transport error may happen after submission. */ }
  throw new Refusal("Outcome unknown. Do not resend. Check Sent, Outbox and recipient.");
}

export async function reserve(requestId: string, dir: string) {
  await mkdir(dir, {recursive: true, mode: 0o700});
  const key = createHash("sha256").update(requestId.toLowerCase()).digest("hex");
  // Reserve before crossing the mutation boundary, even across local clients.
  try {
    const handle = await open(join(dir, key), "wx", 0o600);
    await handle.close();
  } catch {
    throw new Refusal("Duplicate request or unavailable ledger. Check Sent before retrying.");
  }
}
