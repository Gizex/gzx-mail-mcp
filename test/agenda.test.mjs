import test from "node:test";
import assert from "node:assert/strict";
import { agenda } from "../dist/agenda.js";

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
