import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { agenda } from "../dist/agenda.js";
import { outbound } from "../dist/outbound.js";
import { workflows } from "../dist/workflows.js";
import { insights } from "../dist/insights.js";
import { documents } from "../dist/documents.js";
import { entries } from "../dist/catalog.js";

test("bundled skill tracks the tool catalog and its helper is read-only", () => {
  const read = file => readFileSync(file, "utf8");
  const call = async () => assert.fail("offline test");
  const raw = [...(read("extension/mcp_server/parts/tools.inc")+"\n"+read("extension/exchange-tools.inc")).matchAll(/^ +name: "([A-Za-z0-9_]+)",/gm)]
    .map(([,name]) => ({name,inputSchema:{type:"object"}}));
  const smart = [...agenda(call), ...outbound(call,"",true), ...workflows(call), ...insights(call), ...documents(call,true)];
  const catalog = new Set([...smart,...entries(raw,{write:true,send:true},call,"")].map(e=>e.tool.name));
  const skill = read("skills/gzx-mail/SKILL.md");
  for (const [,name] of skill.matchAll(/`([a-z][A-Za-z0-9_]+)`/g)) {
    if (!["gzx_mail","thunderbird"].includes(name)) assert.ok(catalog.has(name),name);
  }
  for (const {tool} of smart) assert.ok(skill.includes(tool.name), tool.name);
  const reads = new Set([...smart.filter(e=>e.tool.annotations.readOnlyHint),
    ...entries(raw,{write:false,send:false},call,"")].map(e=>e.tool.name));
  const helper = read("skills/gzx-mail/scripts/read_mcp.py");
  const allowed = /READ = frozenset\("""([\s\S]+?)"""/.exec(helper)[1].trim().split(/\s+/);
  for (const name of allowed) assert.ok(reads.has(name) && !/^mail_(send|reply|forward)$/.test(name),name);
});
