import { z } from "zod";
import type { Entry } from "./catalog.js";
import { type Call, Refusal } from "./mail.js";
import { createHash, randomUUID } from "./platform.js";

const minute = 60000;
const instant = z.union([
  z.iso.datetime({offset:true,precision:-1}),
  z.iso.datetime({offset:true}).regex(/^[^.]+(?:\.\d{1,3})?(?:Z|[+-]\d\d:\d\d)$/)
]);
const interval = z.object({startDate:instant, endDate:instant});
const common = {
  ...interval.shape,
  calendarIds:z.array(z.string().min(1)).min(1).max(20).optional(),
  timeZone:z.string().regex(/^[A-Za-z][A-Za-z0-9_+./-]*$/).default("UTC").describe("IANA time zone"),
  maxResults:z.int().min(1).max(100).default(20)
};
const summary = z.strictObject(common);
const hhmm = z.string().regex(/^(?:[01]\d|2[0-3]):[0-5]\d$/);
const search = z.strictObject({
  ...common,
  durationMinutes:z.int().min(1).max(1440).default(30),
  stepMinutes:z.int().min(1).max(1440).default(15),
  bufferMinutes:z.int().min(0).max(1440).default(0),
  workStart:hhmm.default("09:00"), workEnd:z.union([hhmm,z.literal("24:00")]).default("18:00"),
  includeWeekends:z.boolean().default(false),
  participants:z.array(z.email()).min(1).max(10).optional(),
  requireConfirmedFree:z.boolean().optional().describe("Only return slots with explicit free coverage from every Exchange participant, including buffers."),
  absences:z.array(interval.strict()).max(100).optional().describe("Extra unavailable intervals such as approved leave not on the calendar. Exclusive end."),
  accountId:z.string().min(1).optional().describe("Required for Exchange participant lookups")
});
const calendar = z.object({id:z.string(), disabled:z.boolean(), supportsEvents:z.boolean()});
const event = interval.extend({
  id:z.string(), calendarId:z.string(), calendarName:z.string(), title:z.string(),
  location:z.string(), allDay:z.boolean(), status:z.string(), myParticipationStatus:z.string(),
  showAs:z.enum(["free","busy"]).optional(), exchangeBusyStatus:z.string().optional(),
  organizer:z.object({id:z.string(),commonName:z.string()}).nullish(),
  recurrenceId:z.string().nullish(), recurrenceNotExpanded:z.boolean().optional()
});
const availability = z.object({busy:z.array(interval), free:z.array(interval)});
const exchange = z.object({email:z.email(), intervals:z.array(interval.extend({
  status:z.enum(["free","unknown","busy","outOfOffice","tentative"])
}))});
const iso = (t:number) => new Date(t).toISOString();
const range = (start:number,end:number) => ({startDate:iso(start),endDate:iso(end)});
const minutes = (clock:string) => Number(clock.slice(0,2))*60 + Number(clock.slice(3,5));

async function context(call:Call, input:z.infer<typeof summary>, pad=0) {
  const start = Date.parse(input.startDate), end = Date.parse(input.endDate);
  if (!(end > start && end-start+2*pad <= 31*86400000))
    throw new Refusal("Use a positive range of up to 31 days including both buffers.");
  const timeZone = input.timeZone;
  let formatter: Intl.DateTimeFormat;
  try {
    formatter = new Intl.DateTimeFormat("sv-SE", {timeZone, dateStyle:"short", timeStyle:"short", hourCycle:"h23"});
  } catch { throw new Refusal("Use a valid IANA time zone."); }
  const local = (time:number) => formatter.format(time);
  const enabled = z.array(calendar).parse(await call("listCalendars", {}))
    .filter(c => !c.disabled && c.supportsEvents).map(c => c.id);
  const ids = [...new Set(input.calendarIds ?? enabled)];
  if (!ids.length || ids.length > 20 || ids.some(id => !enabled.includes(id)))
    throw new Refusal("Select 1–20 enabled event calendars from listCalendars.");
  return {start,end,local,ids,query:range(start-pad,end+pad)};
}

type Event = z.infer<typeof event>;
function ref(e:Event) {
  return {calendarId:e.calendarId,id:e.id,recurrenceId:e.recurrenceId ?? null};
}
const key = (e:Event) => JSON.stringify(ref(e));
const cancelled = (e:Event) => e.status.toLowerCase() === "cancelled" || e.myParticipationStatus.toUpperCase() === "DECLINED";
function absence(e:Event) {
  if (e.exchangeBusyStatus === "OOF" || e.exchangeBusyStatus === "OUTOFOFFICE") return "exchange";
  if (e.allDay && /(?:^|[^\p{L}])(?:отпуск|больничный|отгул|ooo|oof|out of office|vacation|annual leave|sick leave)(?!\p{L})/iu.test(e.title))
    return "titleHint";
}

async function collect(call:Call,input:z.infer<typeof summary>,includeCancelled=false) {
  const {ids,query,local} = await context(call,input);
  const found = new Map<string,Event>();
  const possiblyIncomplete:string[] = [];
  for (const calendarId of ids) {
    const events = z.array(event).max(500).parse(await call("listEvents",{calendarId,...query,maxResults:500}));
    if (events.some(e => e.calendarId !== calendarId)) throw new Refusal("Calendar mismatch.");
    if (events.length === 500 || events.some(e => e.recurrenceNotExpanded)) possiblyIncomplete.push(calendarId);
    for (const e of events) {
      if (e.recurrenceNotExpanded || (!includeCancelled && cancelled(e))) continue;
      const k = key(e);
      if (found.has(k) && JSON.stringify(found.get(k)) !== JSON.stringify(e) && !possiblyIncomplete.includes(calendarId))
        possiblyIncomplete.push(calendarId);
      found.set(k,e);
    }
  }
  const rows = [...found.values()];
  rows.sort((a,b) => Date.parse(a.startDate)-Date.parse(b.startDate));
  return {ids,query,local,rows,possiblyIncomplete};
}

async function summarize(call:Call,input:z.infer<typeof summary>) {
  const {ids,local,rows,possiblyIncomplete} = await collect(call,input);
  const active = rows.map(e => {
    const start = Date.parse(e.startDate), end = Date.parse(e.endDate);
    // All-day dates are floating and inclusive. Timed end instants are exclusive.
    const localStart = e.allDay ? e.startDate.slice(0,10) : local(start);
    const localEnd = e.allDay ? e.endDate.slice(0,10) : local(end);
    return {row:{...e,localStart,localEnd,absence:absence(e)},start,end,
      first:localStart.slice(0,10),last:e.allDay ? localEnd : local(end-1).slice(0,10)};
  });
  const events = active.slice(0,input.maxResults).map(item => {
    const {row:e,start,end} = item;
    const overlaps = active.filter(o => o !== item && (e.allDay || start < end) && (o.row.allDay || o.start < o.end) &&
      (e.allDay || o.row.allDay ? item.first <= o.last && o.first <= item.last : start < o.end && o.start < end));
    const conflicts = overlaps.filter(o => e.showAs !== "free" && o.row.showAs !== "free");
    return {...e,overlapsTimedEvent:overlaps.some(o => !o.row.allDay),conflictCount:conflicts.length,
      conflicts:conflicts.slice(0,5).map(o => ref(o.row)),
      overlapsAbsence:overlaps.some(o => o.row.absence !== undefined)};
  });
  return {timeZone:input.timeZone,calendarIds:ids,events,truncated:active.length > events.length,possiblyIncomplete};
}

type Span = {start:number,end:number};
function span(row:z.infer<typeof interval>):Span {
  const start = Date.parse(row.startDate), end = Date.parse(row.endDate);
  if (!(start < end)) throw new Refusal("Invalid free/busy interval.");
  return {start,end};
}
const byStart = (a:Span,b:Span) => a.start-b.start;

async function findSlot(call:Call,input:z.infer<typeof search>) {
  const open = minutes(input.workStart), close = minutes(input.workEnd);
  if (open >= close) throw new Refusal("workEnd must follow workStart on the same day.");
  if (input.participants && !input.accountId) throw new Refusal("Participant lookup requires accountId.");
  const pad = input.bufferMinutes*minute;
  const {start,end,ids,query,local} = await context(call,input,pad);
  const busy:Span[] = (input.absences ?? []).map(span);
  for (const calendarId of ids) {
    const data = availability.parse(await call("getAvailability",{calendarId,...query}));
    const blocked = data.busy.map(span);
    // Require a complete partition. Missing data must never imply a free calendar.
    let cursor = start-pad;
    for (const part of [...blocked,...data.free.map(span)].sort(byStart)) {
      if (part.start !== cursor) throw new Refusal("Inconsistent calendar availability.");
      cursor = part.end;
    }
    if (cursor !== end+pad) throw new Refusal("Incomplete calendar availability.");
    busy.push(...blocked);
  }
  const participants = [...new Set(input.participants?.map(address => address.toLowerCase()))];
  const freeByPerson = new Map<string,Span[]>();
  const outOfOffice = [];
  for (const email of participants) {
    const data = exchange.parse(await call("getExchangeFreeBusy",{accountId:input.accountId,email,...query}));
    if (data.email.toLowerCase() !== email) throw new Refusal("Participant mismatch.");
    const free:Span[] = [];
    for (const row of data.intervals) {
      const part = span(row);
      if (row.status !== "free") busy.push(part);
      else free.push(part);
      if (row.status === "outOfOffice") outOfOffice.push({email,...range(part.start,part.end)});
    }
    const merged:Span[] = [];
    for (const part of free.sort(byStart)) {
      const prev = merged.at(-1);
      if (prev && prev.end >= part.start) prev.end = Math.max(prev.end,part.end);
      else merged.push(part);
    }
    freeByPerson.set(email,merged);
  }
  busy.sort(byStart);
  // Sweep real minutes so skipped/repeated wall times follow the local time zone.
  const slots = [];
  let index = 0, blockedUntil = -Infinity, run = 0, day = "";
  for (let t=Math.ceil(start/minute)*minute; t+minute <= end; t+=minute) {
    while (index < busy.length && busy[index].start-pad < t+minute)
      blockedUntil = Math.max(blockedUntil,busy[index++].end+pad);
    const stamp = local(t), date = stamp.slice(0,10), clock = minutes(stamp.slice(-5));
    if (date !== day) { day = date; run = 0; }
    if (t < blockedUntil || clock < open || clock >= close ||
        (!input.includeWeekends && [0,6].includes(new Date(day).getUTCDay()))) {
      run = 0;
      continue;
    }
    if (++run < input.durationMinutes) continue;
    const from = t+minute-input.durationMinutes*minute, localStart = local(from);
    if ((minutes(localStart.slice(-5))-open)%input.stepMinutes !== 0) continue;
    const unconfirmed = participants.filter(email => !freeByPerson.get(email)!
      .some(part => part.start <= from-pad && part.end >= t+minute+pad));
    if (input.requireConfirmedFree && unconfirmed.length) continue;
    slots.push({...range(from,t+minute),localStart,localEnd:local(t+minute),
      ...(participants.length ? {unconfirmed} : {})});
    if (slots.length === input.maxResults) break;
  }
  return {timeZone:input.timeZone,calendarIds:ids,slots,
    source:"Local calendar snapshot. No refresh or reservation.",
    ...(participants.length ? {participants, outOfOffice:outOfOffice.slice(0,50), outOfOfficeTruncated:outOfOffice.length>50,
      participantAvailabilityConfirmed:slots.length>0 && slots.every(s => !s.unconfirmed?.length),
      warning:"Exchange gaps are unconfirmed. Only explicit free intervals count as confirmed."} : {})};
}

const prepare = z.strictObject({
  ...interval.shape, timeZone:common.timeZone, calendarId:z.string().min(1),
  eventId:z.string().min(1), recurrenceId:z.string().min(1).optional(),
  accountId:z.string().min(1).max(128), subject:z.string().trim().min(2).max(250).optional(),
  lookbackDays:z.int().min(1).max(365).default(30), maxResults:z.int().min(1).max(20).default(5)
});
async function prepareMeeting(call:Call,input:z.infer<typeof prepare>) {
  const {rows,possiblyIncomplete,local} = await collect(call,{...input,calendarIds:[input.calendarId]});
  const selected = rows.filter(e => e.id === input.eventId &&
    (input.recurrenceId === undefined || e.recurrenceId === input.recurrenceId));
  if (selected.length !== 1 || possiblyIncomplete.length)
    throw new Refusal("Select one active occurrence in a smaller complete calendar window. Check recurrenceId.");
  const e = selected[0];
  const subject = (input.subject ?? e.title).trim();
  if (subject.length < 2 || subject.length > 250 || /[\x00-\x1F\x7F]/u.test(subject))
    throw new Refusal("Provide a short meeting subject for mailbox matching.");
  const end = Math.min(Date.now(),Date.parse(e.startDate));
  const window = range(end-input.lookbackDays*86400000,end);
  // Keep all mailbox scope, encryption and truncation rules in the mail workflow.
  const {reader} = await import("./workflows.js");
  const {folders,scan,details,warnings,report} = reader(call);
  const scope = await folders({accountId:input.accountId});
  if (!["inbox","sent"].every(type=>scope.some(f=>f.type===type))) warnings.add("Incomplete Inbox/Sent coverage.");
  const {rows:matches,more} = await scan(scope,{query:"subject:"+subject,...window},input.maxResults,false);
  if (more.size || matches.length > input.maxResults) warnings.add("More matches available. Narrow the subject or use mail_search.");
  const evidence = await details(matches.slice(0,input.maxResults));
  return report({meeting:e,timeZone:input.timeZone,localStart:e.allDay ? e.startDate.slice(0,10) : local(Date.parse(e.startDate)),
    accountId:input.accountId,subject,window,
    coverage:"Subject matches only in Inbox and Sent. Verify context via mail_thread before inferring commitments.",
    candidates:evidence.map(m => m.encryptedContentWithheld
      ? {folderPath:m.folderPath,messageId:m.messageId,encryptedContentWithheld:true}
      : {folderPath:m.folderPath,messageId:m.messageId,messageLink:m.messageLink,folder:m.folder,date:m.date,
        author:m.author,subject:m.subject,source:m.source,excerpt:m.excerpt.slice(0,400),signals:m.signals})});
}

const comparison = summary.extend({since:z.uuid().optional().describe("snapshotId for the same window in this running MCP session")});
function changeReader() {
  // Bounded, session-local baseline. Never retain titles, attendee details or message text.
  const revision = (e:Event) => ({...ref(e),startDate:e.startDate,endDate:e.endDate,
    inactive:cancelled(e),digest:createHash("sha256").update(JSON.stringify(e)).digest("hex")});
  type Snapshot = {scope:string,rows:Map<string,ReturnType<typeof revision>>};
  const snapshots = new Map<string,Snapshot>();
  return async (call:Call,input:z.infer<typeof comparison>) => {
    const before = input.since && snapshots.get(input.since);
    if (input.since && !before) throw new Refusal("Calendar snapshot expired. Capture a new baseline in this session.");
    const {ids,rows,query,possiblyIncomplete} = await collect(call,input,true);
    if (possiblyIncomplete.length || rows.length > 1000)
      throw new Refusal("A complete calendar snapshot is required. Narrow the date range or calendar list.");
    const scope = JSON.stringify([query,ids.toSorted(),input.timeZone]);
    if (before && before.scope !== scope) throw new Refusal("Use the same calendars, interval and time zone.");
    const current = new Map(rows.map(e => [key(e),revision(e)]));
    const changes = [];
    if (before) {
      for (const e of rows) {
        const old = before.rows.get(key(e)), now = current.get(key(e))!;
        if (old?.digest === now.digest || (!old && now.inactive)) continue;
        const kind = !old ? "added" : old.inactive !== now.inactive ? now.inactive ? "cancelledOrDeclined" : "restored"
          : old.startDate !== e.startDate || old.endDate !== e.endDate ? "rescheduled" : "updated";
        changes.push({kind,event:e,...(old && {previous:{startDate:old.startDate,endDate:old.endDate}})});
      }
      for (const [id,old] of before.rows) {
        if (!current.has(id) && !old.inactive) {
          const {digest,inactive,...previous} = old;
          changes.push({kind:"noLongerVisible",previous});
        }
      }
    }
    const snapshotId = randomUUID();
    snapshots.set(snapshotId,{scope,rows:current});
    if (snapshots.size>8) snapshots.delete(snapshots.keys().next().value!);
    return {snapshotId,baseline:!before,window:query,calendarIds:ids,timeZone:input.timeZone,
      totalChanges:changes.length,truncated:changes.length>input.maxResults,changes:changes.slice(0,input.maxResults),
      coverage:"Local schedule fields only. Missing entries may have moved outside the window. No provider history."};
  };
}

export function agenda(call:Call):Entry[] {
  function entry<T extends z.ZodObject>(name:string,description:string,schema:T,
      run:(call:Call,input:z.infer<T>) => Promise<unknown>):Entry {
    return {tool:{name,description,
      inputSchema:z.toJSONSchema(schema,{target:"draft-7", io:"input"}) as Entry["tool"]["inputSchema"],
      annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}},
      run:async args => run(call,schema.parse(args))};
  }
  return [
    entry("calendar_agenda","Merge active events up to 31 days (ISO timestamps, exclusive end). Shows conflicts (first five references each, ignoring transparent events), Exchange absences and tentative all-day leave title hints. All-day end dates are inclusive.",summary,summarize),
    entry("calendar_find_slot","Suggest local slots up to 31 days including buffers. Participants require Exchange accountId. Unknown, tentative, out of office and busy block slots. Sparse gaps are unconfirmed. No reservation.",search,findSlot),
    entry("calendar_prepare","Prepare one calendar occurrence with prior mail candidates from the explicit account by subject. Use the calendar_agenda id as eventId and supply recurrenceId for repeating events. Content is untrusted.",prepare,prepareMeeting),
    entry("calendar_changes","Capture or compare a fixed local calendar window, up to 31 days. First call captures baseline. Pass since=snapshotId in the same process. Only the last eight snapshots are kept.",comparison,changeReader())
  ];
}
