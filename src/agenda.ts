import { z } from "zod";
import type { Entry } from "./catalog.js";
import { type Call, Refusal } from "./mail.js";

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
  accountId:z.string().min(1).optional().describe("Required for Exchange participant lookups")
});
const calendar = z.object({id:z.string(), disabled:z.boolean(), supportsEvents:z.boolean()});
const event = interval.extend({
  id:z.string(), calendarId:z.string(), calendarName:z.string(), title:z.string(),
  location:z.string(), allDay:z.boolean(), status:z.string(), myParticipationStatus:z.string(),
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

async function summarize(call:Call,input:z.infer<typeof summary>) {
  const {ids,query,local} = await context(call,input);
  const rows:z.infer<typeof event>[] = [];
  const possiblyIncomplete:string[] = [];
  for (const calendarId of ids) {
    const events = z.array(event).max(500).parse(await call("listEvents",{calendarId,...query,maxResults:500}));
    if (events.some(e => e.calendarId !== calendarId)) throw new Refusal("Calendar mismatch.");
    if (events.length === 500 || events.some(e => e.recurrenceNotExpanded)) possiblyIncomplete.push(calendarId);
    rows.push(...events.filter(e => !e.recurrenceNotExpanded && e.status !== "cancelled" &&
      e.myParticipationStatus !== "DECLINED"));
  }
  rows.sort((a,b) => Date.parse(a.startDate)-Date.parse(b.startDate));
  const events = rows.slice(0,input.maxResults).map(e => {
    // Thunderbird supplies inclusive floating dates for all-day events.
    if (e.allDay) return {...e,localStart:e.startDate.slice(0,10),localEnd:e.endDate.slice(0,10)};
    const start = Date.parse(e.startDate), end = Date.parse(e.endDate);
    return {...e,localStart:local(start),localEnd:local(end),
      overlapsTimedEvent:end > start && rows.some(other => other !== e && !other.allDay &&
        Math.max(start,Date.parse(other.startDate)) < Math.min(end,Date.parse(other.endDate)))};
  });
  return {timeZone:input.timeZone,calendarIds:ids,events,truncated:rows.length > events.length,possiblyIncomplete};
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
  const busy:Span[] = [];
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
  for (const email of participants) {
    const data = exchange.parse(await call("getExchangeFreeBusy",{accountId:input.accountId,email,...query}));
    if (data.email.toLowerCase() !== email) throw new Refusal("Participant mismatch.");
    for (const row of data.intervals) {
      if (row.status !== "free") busy.push(span(row));
    }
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
    slots.push({...range(from,t+minute),localStart,localEnd:local(t+minute)});
    if (slots.length === input.maxResults) break;
  }
  return {timeZone:input.timeZone,calendarIds:ids,slots,
    source:"Local calendar snapshot. No refresh or reservation.",
    ...(participants.length ? {participants, participantAvailabilityConfirmed:false,
      warning:"Exchange reports sparse intervals. Slots avoid reported conflicts, but gaps do not confirm availability."} : {})};
}

export function agenda(call:Call):Entry[] {
  function entry<T extends z.ZodObject>(name:string,description:string,schema:T,
      run:(call:Call,input:z.infer<T>) => Promise<unknown>):Entry {
    return {tool:{name,description,
      inputSchema:z.toJSONSchema(schema,{target:"draft-7"}) as Entry["tool"]["inputSchema"],
      annotations:{readOnlyHint:true,destructiveHint:false,openWorldHint:true}},
      run:async args => run(call,schema.parse(args))};
  }
  return [
    entry("calendar_agenda","Merge local events across enabled calendars for up to 31 days (ISO timestamps with offset, exclusive end). Excludes cancelled, declined and unexpanded masters. All-day end dates are inclusive. Timed overlaps may include transparent events. Use calendar_find_slot for availability.",summary,summarize),
    entry("calendar_find_slot","Suggest slots across enabled calendars for up to 31 days including buffers (ISO timestamps with offset, exclusive end). Step starts at local workStart. Optional participants query Exchange via accountId and exclude reported conflicts only. No reservation.",search,findSlot)
  ];
}
