import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { entries } from "../dist/catalog.js";

const names = ["displayMessage", "unknown", "getAvailability", "listAccounts", "deleteTask",
  "saveDraft", "createFilter", "updateFilter", "applyFilters", "createTask", "createEvent",
  "updateEvent", "deleteEvent", "sendMail", "forwardMessage", "replyToMessage", "respondToInvitation"];
const catalog = names.map(name => ({name, inputSchema: {type:"object", properties:{}}}));
const all = {write:true, send:true};
const write = {write:true, send:false};
const select = (access, call, dir) =>
  new Map(entries(catalog, access, call, dir).map(entry => [entry.tool.name, entry]));

test("only reviewed headless tools allowed and flags independent", () => {
  const read = ["getAvailability", "listAccounts"];
  assert.deepEqual([...select({}).keys()], read);
  assert.deepEqual([...select({send:true}).keys()], [...read, "sendMail", "forwardMessage", "replyToMessage"]);
  assert.deepEqual([...select(write).keys()], [...read, "deleteTask", "saveDraft", "createFilter", "createTask", "createEvent"]);
  assert.deepEqual([...select(all).keys()], names.slice(2));
});

test("block indirect sends in write-only mode and enforce windowless creation", async () => {
  const tools = select(write, async (_,args) => args);
  for (const [name,args] of [["saveDraft",{sendAt:"tomorrow"}], ["createEvent",{attendees:["x"]}],
    ["createFilter",{actions:'[{"type":"forward"}]'}],
    ["createFilter",{actions:[{type:"reply"}]}], ["createFilter",{actions:[{type:"forward"}]}]])
    await assert.rejects(tools.get(name).run(args), /permission/);
  for (const name of ["createTask", "createEvent"]) {
    await assert.rejects(tools.get(name).run({skipReview:false}), /Review/);
    assert.deepEqual(await tools.get(name).run({}), {skipReview:true});
  }
});

test("explicit identity and shared durable reservation for all outbound operations", async t => {
  const dir = await mkdtemp(join(tmpdir(), "gzx-acl-"));
  t.after(() => rm(dir, {recursive:true,force:true}));
  const calls = [];
  const tools = select(all, async (name,args) => {
    if (name === "listAccounts") return [{id:"one",type:"owl",identities:[{id:"id2",email:"me@example.org"}]}];
    calls.push({name,args});
    if (name === "forwardMessage") throw new Error("sensitive");
  }, dir);
  for (const name of ["sendMail", "replyToMessage", "forwardMessage", "saveDraft", "respondToInvitation"]) {
    const {run} = tools.get(name);
    const requestId = crypto.randomUUID();
    const input = name === "saveDraft" ? {sendAt:"2028-02-01T00:00:00Z"} : {};
    await assert.rejects(run(input), /UUID/);
    if (name !== "respondToInvitation") {
      await assert.rejects(run({...input,requestId,from:"me@example.org"}), /identity/);
      input.from = "id2";
    }
    const first = run({...input,requestId});
    if (name === "forwardMessage") await assert.rejects(first,/Outcome unknown/);
    else await first;
    await assert.rejects(tools.get("sendMail").run({from:"id2",requestId}), /Duplicate/);
    const expected = ["saveDraft","respondToInvitation"].includes(name) ? input : {...input,skipReview:true};
    assert.deepEqual(calls.pop(), {name,args:expected});
    assert.equal(calls.length,0);
  }
});
