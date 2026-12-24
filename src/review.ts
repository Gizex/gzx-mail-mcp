import { z } from "zod";
import { type Call, Refusal } from "./mail.js";
import { conversations, reader, type Row, tool } from "./workflows.js";

const instant = z.iso.datetime({offset:true});
const window = {startDate:instant,endDate:instant};
const common = {
  accountId:z.string().min(1).max(128), ...window,
  offset:z.int().min(0).optional(), limit:z.int().min(1).max(100).optional()
};
const review = z.strictObject(common);
const followups = review.extend({minAgeHours:z.int().min(0).max(8760).optional()});
const briefing = review.extend({
  calendar:z.strictObject({...window,timeZone:z.string().min(1).max(128),
    calendarIds:z.array(z.string().min(1)).min(1).max(20).optional(),
    maxResults:z.int().min(1).max(100).optional()}).optional()
});
type Input = z.infer<typeof briefing> & {minAgeHours?:number};
type Mode = "unanswered"|"waiting"|"followups"|"commitments"|"briefing";
type Detail = Awaited<ReturnType<ReturnType<typeof reader>["details"]>>[number];

function notification(row:Row) {
  if (row.encryptedContentWithheld || row.folder.type==="sent") return;
  const s=row.subject.slice(0,400);
  if (/\bjira\b/i.test(row.author+" "+s)) return "Jira";
  if (/\bgitlab\b/i.test(row.author+" "+s)) return "GitLab";
  if (/(?:no[-_.]?reply|do[-_.]?not[-_.]?reply|mailer-daemon)@/i.test(row.author)) return "automated";
}

// Only visible Thunderbird identities are evidence. Never infer aliases from a
// domain, strip plus tags, or scan another account's folders for confirmation.
export async function visibleIdentities(call:Call, requested:string[], warnings:Set<string>) {
  const own = new Set<string>();
  const covered = new Set<string>();
  try {
    const accounts = z.array(z.object({id:z.string(),identities:z.array(z.object({email:z.string()}))}))
      .parse(await call("listAccounts",{}));
    for (const account of accounts) for (const identity of account.identities) {
      const address=identity.email.trim().toLowerCase();
      if (!address) continue;
      own.add(address);
      covered.add(account.id);
    }
  } catch { /* Classify by folder only when identities are unavailable. */ }
  if (requested.some(id=>!covered.has(id))) warnings.add("Cannot distinguish own aliases or CC recipients.");
  return own;
}

function addresses(header:string) {
  // Ignore address-like display names when a mailbox in angle brackets is present.
  return header.toLowerCase().replace(/"(?:[^"\\]|\\.)*"/g,"").split(/[,;]/)
    .map(part=>part.trim())
    // A MIME-decoded display name may contain an unquoted comma.
    .filter((part,i,parts)=>part && (part.includes("@") || !parts[i+1]?.includes("<")))
    .map(part=>part.match(/<([^<>]+)>$/)?.[1].trim() ?? part);
}

export function classify(row:Row, own:Set<string>) {
  const matches=(s:string)=>addresses(s).some(a=>own.has(a));
  if (row.folder.type==="sent") {
    const recipients = addresses(row.recipients+","+row.ccList);
    return recipients.length && recipients.every(r=>own.has(r)) ? "self" : "sent";
  }
  if (matches(row.author)) return "self";
  if (matches(row.recipients)) return "direct";
  if (matches(row.ccList)) return "cc";
  return "unknown";
}

function evidence(m:Detail) {
  return {messageId:m.messageId,messageLink:m.messageLink,folderPath:m.folderPath,date:m.date,
    subject:m.subject,author:m.author,recipients:m.recipients,source:m.source,
    signals:m.signals};
}

async function run(call:Call,mode:Mode,input:Input) {
  const {accountId,startDate,endDate,offset=0,limit=20}=input;
  if (Date.parse(endDate)<=Date.parse(startDate)) throw new Refusal("Use an increasing time range.");
  const {folders,scan,details,warnings,report}=reader(call);
  const scope=await folders({accountId});
  if (!["inbox","sent"].every(type=>scope.some(f=>f.type===type))) warnings.add("Incomplete Inbox/Sent coverage.");
  const own=await visibleIdentities(call,[accountId],warnings);
  // Bound work per invocation. Narrow dates on overflow. Never persist body evidence.
  const {rows}=await scan(scope,{query:"",startDate,endDate,fullRecipients:true},500,true,undefined,true);
  const ids=new Map<string,Row>();
  for (const row of rows) {
    const previous=ids.get(row.id);
    if (!previous || row.folder.type==="sent") ids.set(row.id,row);
    if (row.encryptedContentWithheld || previous?.encryptedContentWithheld)
      ids.get(row.id)!.encryptedContentWithheld=true;
  }
  const unique=[...ids.values()];
  const groups=conversations(unique);
  const directions=new Map(unique.map(row=>[row,classify(row,own)]));
  // Latest inbound/outbound turn only for requests. Earlier promises remain evidence
  // even when someone later acknowledges them. Do not treat bot threads as answers.
  const requests=new Set<Row>();
  const context=new Map<Row,Row>();
  for (const group of groups) {
    const people=group.filter(r=>directions.get(r)!=="self" && !notification(r));
    for (const row of people) {
      if ((directions.get(row)==="sent")!==(directions.get(people[0])==="sent")) break;
      requests.add(row);
    }
    for (const row of people) if (row!==people[0]) context.set(row,people[0]);
  }
  const selected=unique.filter(row=>{
    if (directions.get(row)==="self") return false;
    const sent=directions.get(row)==="sent";
    if (mode==="briefing") return true;
    if (mode==="commitments") return sent;
    if (mode==="unanswered") return !sent && (requests.has(row)||!!notification(row));
    return sent && requests.has(row);
  });
  const messages=await details(selected);
  const age=input.minAgeHours ?? 48;
  const now=Date.now();
  const items=[];
  const notifications=new Map<string,{kind:string,topic:string,count:number,latestId:string,folderPath:string}>();
  const seen=new Set<string>();
  for (const [i,m] of messages.entries()) {
    const row=selected[i];
    if (row.encryptedContentWithheld) continue;
    const direction=directions.get(row)!;
    const bot=notification(row);
    const reasons:string[]=[];
    if (bot) {
      const issue=bot==="Jira" ? m.subject?.match(/\b[A-Z][\dA-Z_]+-\d+\b/iu)?.[0] : undefined;
      const topic=issue || m.subject?.replace(/^(?:re:\s*)+/i,"") || m.messageId;
      const key=JSON.stringify([bot,topic,row.author]);
      const summary=notifications.get(key) ?? {kind:bot,topic,count:0,latestId:m.messageId,folderPath:m.folderPath};
      summary.count++;
      notifications.set(key,summary);
      const signature=JSON.stringify([key,m.excerpt,m.signals]);
      if (seen.has(signature)) continue;
      seen.add(signature);
      if (m.signals.requests.length) reasons.push("notification_request");
    } else if (requests.has(row) && m.signals.requests.length && direction!=="cc") {
      if (direction==="sent") {
        const elapsed=now-Date.parse(m.date ?? "");
        reasons.push("waiting");
        if (elapsed>=age*3600000) reasons.push("followup");
      } else reasons.push("unanswered");
    }
    if (direction==="sent" && m.signals.commitments.length) reasons.push("commitment");
    if (mode==="briefing" && m.signals.deadlines.length) reasons.push("deadline");
    const wanted=mode==="followups" ? "followup" : mode==="commitments" ? "commitment" : mode;
    if (!reasons.length || !(mode==="briefing" || reasons.includes(wanted) ||
        mode==="unanswered" && reasons.includes("notification_request"))) continue;
    const later=context.get(row);
    items.push({...evidence(m),direction,reasons,notification:bot,
      ...(later ? {latestInThread:{folderPath:later.folder.path,messageId:later.id,date:later.date}} : {})});
  }
  let calendar;
  if (input.calendar) {
    try {
      const {agenda}=await import("./agenda.js");
      const entry=agenda(call).find(e=>e.tool.name==="calendar_agenda")!;
      const result=await entry.run(input.calendar);
      const check=z.object({truncated:z.boolean(),possiblyIncomplete:z.array(z.string())}).parse(result);
      if (check.truncated || check.possiblyIncomplete.length) warnings.add("Calendar coverage incomplete.");
      calendar=result;
    } catch { warnings.add("Calendar unavailable. Check date range, time zone and permissions."); }
  }
  const hasMore=items.length>offset+limit;
  const noticeGroups=[...notifications.values()];
  if (mode==="briefing" && noticeGroups.length>20) warnings.add("Showing 20 newest notification groups.");
  return report({accountId,startDate,endDate,
    coverage:"Inbox and Sent within the window only. Heuristic candidates from the first 16000 characters. Check original threads, later replies and recipient lists. No action was taken.",
    counts:{observed:rows.length,unique:unique.length,conversations:groups.length,selected:selected.length,
      bodies:messages.filter(m=>m.source==="body").length,withheld:unique.filter(m=>m.encryptedContentWithheld).length,
      candidates:items.length},
    items:items.slice(offset,offset+limit),hasMore,...(hasMore ? {nextOffset:offset+limit} : {}),
    ...(mode==="briefing" ? {notificationGroups:noticeGroups.slice(0,20),calendar} : {}),
    ...(mode==="followups" ? {minAgeHours:age} : {})});
}

export function reviewTools(call:Call) {
  const help=" One account, ISO timestamps with offset. Up to 500 per folder. Check partial and hasMore. Verify candidates in context.";
  return [
    tool("mail_unanswered","Find incoming requests without an observed reply. Notification questions need verification."+help,review,args=>run(call,"unanswered",args)),
    tool("mail_waiting","Find outgoing requests without an observed reply."+help,review,args=>run(call,"waiting",args)),
    tool("mail_commitments","Find possible promises from Sent, including those with later thread activity."+help,review,args=>run(call,"commitments",args)),
    tool("mail_followups","Find outgoing requests waiting at least minAgeHours (default 48). Never sends reminders."+help,followups,args=>run(call,"followups",args)),
    tool("mail_briefing","Summarize request, promise and deadline evidence, group notifications, optionally merge an explicit calendar range (all enabled calendars by default)."+help,briefing,args=>run(call,"briefing",args))
  ];
}
