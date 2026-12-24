import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import vm from "node:vm";

const read = path => readFileSync(new URL("../store/" + path, import.meta.url), "utf8");
const grants = {calendarIds:["shared"]};
const range = {startDate:"2026-12-01T00:00Z", endDate:"2026-12-04T00:00Z"};

function fixture() {
  const queries = [];
  const calendars = ["shared","private"].map(id => ({
    id, name:id, type:"storage", readOnly:false, getProperty:() => null,
    async getItemsAsArray(flags, count, start, end) {
      queries.push({id, flags, count, start, end});
      return [{
        calendar:{id}, title:"Test", id:"event", getProperty:() => null,
        startDate:{year:2026, month:11, day:1, isDate:true},
        endDate:{year:2026, month:11, day:3, isDate:true}
      }];
    }
  }));
  const cal = {
    manager:{getCalendars:() => calendars, getCalendarById:id => calendars.find(c => c.id === id)},
    dtz:{jsDateToDateTime:date => date.toISOString()},
    itip:{getInvitedAttendee:() => null}
  };
  const sandbox = vm.createContext({
    ChromeUtils:{importESModule:() => ({cal})}, ExtensionCommon:{ExtensionAPI:class {}},
    Ci:{calICalendar:{ITEM_FILTER_TYPE_EVENT:8, ITEM_FILTER_CLASS_OCCURRENCES:16}}
  });
  vm.runInContext(read("calendar/api.js"), sandbox);
  sandbox.browser = new sandbox.gzxCalendar().getAPI();
  vm.runInContext(read("calendar.js"), sandbox);
  return {queries, call:sandbox.GzxCalendar.call};
}

test("store calendar grants apply to enumeration and provider calls, including implicit targets", async () => {
  const {queries, call} = fixture();
  const list = await call("listCalendars", {}, grants);
  assert.deepEqual(Array.from(list, c => c.id), ["shared"]);
  const [event] = await call("listEvents", range, grants);
  assert.equal(event.endDate, "2026-12-02T00:00:00.000Z");
  assert.deepEqual(queries, [{id:"shared", flags:24, count:501, start:"2026-12-01T00:00:00.000Z", end:"2026-12-04T00:00:00.000Z"}]);
});

test("store calendar fails closed before querying denied targets or invalid ranges", async () => {
  const {queries, call} = fixture();
  await assert.rejects(call("listCalendars", {}, {}));
  await assert.rejects(call("listCalendars", {}, {calendarIds:"shared"}));
  for (const overrides of [{calendarId:"private"}, {maxResults:501}, {startDate:"2025-12-01T00:00Z"},
    {startDate:"2026-02-30T00:00Z"}, {endDate:range.startDate}, {startDate:"2026-12-01T00:00"}]) {
    await assert.rejects(call("listEvents", {...range, ...overrides}, grants));
  }
  assert.equal(queries.length, 0);
});
