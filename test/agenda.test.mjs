import test from "node:test";
import assert from "node:assert/strict";
import { agenda } from "../dist/agenda.js";
import { readFileSync } from "node:fs";

const at = clock => "2026-03-09T"+clock+":00.000Z";
const range = (a,b) => ({startDate:at(a),endDate:at(b)});
const calendars = ["a","b","off"].map(id => ({id,disabled:id==="off",supportsEvents:true}));
function tools(backend) {
  return Object.fromEntries(agenda(async (name,args) => {
    if (name === "listCalendars") return calendars;
    assert.notEqual(args.calendarId,"off");
    return backend(name,args);
  }).map(e => [e.tool.name,e.run]));
}
const free = ({startDate,endDate}) => ({busy:[],free:[{startDate,endDate}]});

test("agenda merges enabled calendars, flags overlaps and incomplete series, omits private fields", async () => {
  const {calendar_agenda} = tools((name,{calendarId}) => {
    assert.equal(name,"listEvents");
    const event = {id:calendarId,calendarId,calendarName:"Test",title:"Meeting",location:"",allDay:false,
      status:"",myParticipationStatus:"",description:"private",...range("09:00","10:00")};
    return calendarId==="a" ? [{...event,...range("09:30","10:30")},{...event,recurrenceNotExpanded:true}]
      : [event,{...event,status:"cancelled"},{...event,myParticipationStatus:"DECLINED"},
        {...event,id:"day",allDay:true,...range("00:00","00:00")}];
  });
  const data = await calendar_agenda({...range("00:00","12:00"),timeZone:"America/New_York"});
  assert.deepEqual(data.events.map(e => e.id),["day","b","a"]);
  assert.equal(data.events[0].localStart,"2026-03-09");
  assert.equal(data.events[1].localStart,"2026-03-09 05:00");
  assert.equal(data.events[1].overlapsTimedEvent,true);
  assert.deepEqual(data.possiblyIncomplete,["a"]);
  assert.ok(!JSON.stringify(data).includes("private"));
});

test("buffers include adjacent events outside the request and respect half-open boundaries",async () => {
  const {calendar_find_slot} = tools((name,args) => {
    assert.equal(name,"getAvailability");
    assert.equal(args.startDate,at("08:45"));
    assert.equal(args.endDate,at("11:15"));
    return args.calendarId==="a" ? {busy:[range("08:45","09:00")],free:[range("09:00","11:15")]}
      : {busy:[range("10:00","10:15")],free:[range("08:45","10:00"),range("10:15","11:15")]};
  });
  const data = await calendar_find_slot({...range("09:00","11:00"),bufferMinutes:15});
  assert.deepEqual(data.slots.map(s => s.startDate),[at("09:15"),at("10:30")]);
});

test("local working hours follow DST and skip weekends",async () => {
  const {calendar_find_slot} = tools((_,args) => free(args));
  const input = {startDate:"2026-03-06T00:00Z",endDate:"2026-03-10T00:00Z",
    timeZone:"America/New_York",workEnd:"09:30"};
  assert.deepEqual((await calendar_find_slot(input)).slots.map(s => s.startDate),
    ["2026-03-06T14:00:00.000Z",at("13:00")]);
  assert.equal((await calendar_find_slot({...input,includeWeekends:true})).slots.length,4);
});

test("partial local availability, missing calendars and invalid inputs fail closed",async () => {
  const {calendar_find_slot} = tools((_,args) => args.calendarId==="b" ? {busy:[],free:[]} : free(args));
  for (const extra of [{},{calendarIds:["off"]},{calendarIds:["a"],workStart:"18:00"},
    {calendarIds:["a"],timeZone:"Mars/Olympus"},{calendarIds:["a"],participants:["test@example.org"]}])
    await assert.rejects(calendar_find_slot({...range("09:00","10:00"),...extra}));
});

test("Exchange tentative and unknown block slots, sparse gaps stay unconfirmed",async () => {
  const {calendar_find_slot} = tools((name,args) => {
    if (name==="getAvailability") return free(args);
    assert.equal(name,"getExchangeFreeBusy");
    assert.equal(args.accountId,"account1");
    return {email:args.email,intervals:[{...range("09:00","09:15"),status:"tentative"},
      {...range("09:15","09:30"),status:"unknown"}]};
  });
  const data = await calendar_find_slot({...range("09:00","10:00"),accountId:"account1",participants:["a@example.org"]});
  assert.deepEqual(data.slots.map(s => s.startDate),[at("09:30")]);
  assert.equal(data.participantAvailabilityConfirmed,false);
});

const meeting = (id,extra={}) => ({id,calendarId:"a",calendarName:"test",title:"Sprint planning",
  location:"",allDay:false,status:"confirmed",myParticipationStatus:"",...range("09:00","10:00"),...extra});
const window = {...range("00:00","18:00"),calendarIds:["a"]};

test("Owl out-of-office overrides transparency in Thunderbird availability, never cancellation or decline",async () => {
  const source = file => readFileSync("extension/mcp_server/parts/"+file+".inc","utf8");
  const calendars = source("calendar"), events = source("events");
  const execute = new Function("cal","getEnabledCalendars","getCalendarItems","calendarInstant","mergeAvailability",
    calendars.slice(calendars.indexOf("function exchangeBusyStatus"),calendars.indexOf("function formatEvent("))+
    events.slice(0,events.indexOf("function listCategories("))+"\nreturn listEvents;");
  const make = (clock,status,declined=false,cancelled=false) => ({
    getProperty:key => ({STATUS:cancelled?"CANCELLED":"CONFIRMED",TRANSP:"TRANSPARENT",
      "X-MICROSOFT-CDO-BUSYSTATUS":status})[key],
    declined,startDate:Date.parse(at(clock)),endDate:Date.parse(at(clock))+60000
  });
  const rows = [make("09:00","oof"),make("10:00","FREE"),make("11:00","OOF",true),make("12:00","OOF",false,true)];
  const call = execute({dtz:{jsDateToDateTime:d=>d},itip:{getInvitedAttendee:i=>i.declined?{participationStatus:"DECLINED"}:null}},
    ()=>[{getProperty:()=>true,getItemsAsArray:async()=>[]}],async()=>rows,ms=>ms,spans=>spans);
  assert.deepEqual(await call("a",window.startDate,window.endDate,500,true),
    [{start:rows[0].startDate,end:rows[0].endDate}]);
});

test("conflicts include leave outside the result cap but ignore free and touching events",async () => {
  const {calendar_agenda} = tools(() => [
    meeting("call"),meeting("free",{showAs:"free"}),meeting("adjacent",range("10:00","11:00")),
    meeting("absence",{exchangeBusyStatus:"OOF",...range("09:45","09:55")}),
    meeting("leave",{allDay:true,title:"Отпуск",...range("00:00","00:00")})
  ]);
  const {events,truncated} = await calendar_agenda({...window,maxResults:2});
  assert.ok(truncated);
  assert.equal(events[0].absence,"titleHint");
  assert.equal(events[1].overlapsAbsence,true);
  assert.deepEqual(events[1].conflicts.map(r=>r.id),["leave","absence"]);
  assert.equal(events[1].conflictCount,2);
});

test("floating all-day dates overlap the local day and not the previous midnight boundary",async () => {
  const {calendar_agenda} = tools(() => [
    meeting("leave",{allDay:true,title:"Vacation",...range("00:00","00:00")}),
    meeting("previous",range("03:00","04:00")),meeting("start",range("04:00","04:30"))
  ]);
  const {events} = await calendar_agenda({...window,timeZone:"America/New_York"});
  assert.deepEqual(events[0].conflicts.map(r=>r.id),["start"]);
});

test("finds a jointly confirmed slot with absence exclusions, Exchange OOF and sparse free time",async () => {
  const participants = ["one@example.org","two@example.org"];
  const {calendar_find_slot} = tools((name,args) => {
    if (name==="getAvailability") return free(args);
    return {email:args.email,intervals:args.email===participants[0]
      ? [{status:"free",...range("09:00","10:15")},{status:"free",...range("10:15","11:00")}]
      : [{status:"outOfOffice",...range("09:00","09:30")},{status:"free",...range("10:00","10:30")}]};
  });
  const input = {...range("09:00","11:00"),participants,accountId:"owl",absences:[range("09:30","10:00")]};
  const result = await calendar_find_slot(input);
  assert.deepEqual(result.outOfOffice,[{email:participants[1],...range("09:00","09:30")}]);
  assert.deepEqual(result.slots.map(s=>s.unconfirmed),[[],[participants[1]],[participants[1]]]);
  const strict = await calendar_find_slot({...input,requireConfirmedFree:true});
  assert.deepEqual(strict.slots.map(s=>s.startDate),[at("10:00")]);
  assert.equal(strict.participantAvailabilityConfirmed,true);
  await assert.rejects(calendar_find_slot({...input,absences:[range("10:30","09:00")]}));
});

test("schedule comparisons require matching complete snapshots and distinguish recurring instances",async () => {
  const a = meeting("series",{recurrenceId:at("09:00")});
  const b = meeting("series",{recurrenceId:at("12:00"),...range("12:00","13:00")});
  let rows=[a,b,meeting("missing",{title:"old title"}),meeting("updated")];
  const {calendar_changes} = tools(()=>rows);
  const initial = await calendar_changes(window);
  assert.ok(initial.baseline);
  const args = {...window,since:initial.snapshotId};
  assert.equal((await calendar_changes(args)).totalChanges,0);
  await assert.rejects(calendar_changes({...args,endDate:at("17:00")}),/same calendars/);
  await assert.rejects(tools(()=>rows).calendar_changes(args),/expired/);
  rows = [meeting("bad",{recurrenceNotExpanded:true})];
  await assert.rejects(calendar_changes(args),/complete calendar/);
  rows = [{...a,status:"cancelled"},{...b,...range("14:00","15:00")},meeting("new"),meeting("updated",{location:"here"})];
  const compared = await calendar_changes(args);
  assert.deepEqual(compared.changes.map(r=>r.kind).sort(),["added","cancelledOrDeclined","noLongerVisible","rescheduled","updated"]);
  assert.equal(compared.changes.find(r=>r.kind==="rescheduled").previous.startDate,at("12:00"));
  assert.ok(!JSON.stringify(compared).includes("old title"));
});

test("meeting preparation scopes mail to one account and hides withheld previews",async () => {
  const {calendar_prepare} = tools((name,args) => {
    if (name==="listEvents") return [meeting("series",{recurrenceId:at("09:00")}),meeting("series",{recurrenceId:at("10:00")})];
    if (name==="listFolders") return [{accountId:"owl",type:"inbox",path:"Inbox"},{accountId:"other",type:"inbox",path:"Other"}];
    if (name==="getMessages") {
      assert.deepEqual(args.messages,[{messageId:"safe@example.org",folderPath:"Inbox"}]);
      return {messages:[{index:0,...args.messages[0],body:"Пришлю документы завтра.\n> private reply"}]};
    }
    assert.equal(name,"searchMessages");
    assert.equal(args.query,"subject:Sprint planning");
    assert.equal(args.folderPath,"Inbox");
    const item = {id:"safe@example.org",folderPath:"Inbox",date:at("08:00"),subject:"Sprint planning",preview:"notes"};
    return {messages:[item,{...item,id:"hidden@example.org",encryptedContentWithheld:true,preview:"secret"}],hasMore:false};
  });
  const args = {...range("08:00","12:00"),eventId:"series",calendarId:"a",accountId:"owl"};
  await assert.rejects(calendar_prepare(args),/one active occurrence/);
  const result = await calendar_prepare({...args,recurrenceId:at("09:00")});
  assert.ok(result.candidates.some(c=>c.signals?.commitments.includes("Пришлю документы завтра.")));
  assert.ok(!JSON.stringify(result).includes("private reply"));
  assert.ok(!JSON.stringify(result).includes("secret"));
});

test("failed recurring master lookup cannot produce an empty calendar snapshot",async()=>{
  const source=readFileSync("extension/mcp_server/parts/events.inc","utf8");
  const calendar={getProperty:()=>true,getItemsAsArray:async()=>{throw new Error("private provider detail");}};
  const list=new Function("cal","getEnabledCalendars","getCalendarItems",
    source.slice(0,source.indexOf("function listCategories("))+"\nreturn listEvents;")(
      {dtz:{jsDateToDateTime:d=>d}},()=>[calendar],async()=>[]);
  for(const availability of [false,true]) {
    const result=await list("a",window.startDate,window.endDate,500,availability);
    assert.match(result.error,/recurring events/i);
    assert.doesNotMatch(result.error,/private provider detail/);
  }
});

test("all-day creation preserves floating dates across offsets and year boundaries",async()=>{
  const src=readFileSync("extension/mcp_server/parts/calendar.inc","utf8");
  let saved;
  const mocks={
    cal:{dtz:{},createDateTime:()=>({
      resetTo(y,m,d){this.date=Date.UTC(y,m,d);},compare(other){return this.date-other.date;}
    })},
    CalEvent:class {setProperty(){}},normalizeReminders:()=>({minutes:[]}),
    isSkipReviewBlocked:()=>false,Services:{wm:{getMostRecentWindow:()=>null}},
    normalizeEventStatus:s=>s,getEnabledCalendars:()=>[{addItem:event=>{saved=event;}}],
    ensureOrganizer:()=>{}
  };
  const create=new Function(...Object.keys(mocks),src.slice(src.indexOf("async function createEvent("),
    src.indexOf("async function getCalendarItems("))+"\nreturn createEvent;")(...Object.values(mocks));
  for(const start of ["2026-12-31","2026-12-31T00:00:00+14:00","2026-12-31T23:00:00-10:00"]) {
    for(const end of [undefined,start,"2027-01-01"]) {
      const result=await create("Test",start,end,null,null,"a",true,true);
      assert.equal(result.success,true,result.error);
      assert.equal(saved.startDate.date,Date.UTC(2026,11,31));
      assert.equal(saved.endDate.date,Date.UTC(2027,0,1));
    }
  }
});
