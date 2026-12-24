import {readFileSync} from "node:fs";
import {join,resolve} from "node:path";
import {Script} from "node:vm";

// The full add-on uses the same provider implementations and validation as
// the 0.4 line, but has its own lifecycle, authorization and native transport.
// Select explicit sections so no HTTP listener or legacy preference is shipped.
export function buildExperiment(root = resolve(import.meta.dirname,"..")) {
  function read(file) {
    if (!/^[\w./-]+$/.test(file) || file.split("/").some(p => !p || p === "." || p === ".."))
      throw Error("Invalid source file");
    return readFileSync(join(root,"extension",file),"utf8").replace(/\r\n?/g,"\n");
  }
  const api = read("mcp_server/api.js");
  function section(start,end) {
    const i = api.indexOf(start), j = api.indexOf(end,i+start.length);
    if (i < 0 || j < 0 || i !== api.lastIndexOf(start)) throw Error("Check Experiment section " + start);
    return api.slice(i,j).trimEnd();
  }
  function expand(source) {
    return source.replace(/^\/\/ @include ([\w./-]+)$/gm, (_,file) => expand(read(file)));
  }
  const shared = [
    section('"use strict";','// END EXPERIMENT GLOBAL IMPORTS'),
    section("// BEGIN CONTACT FIELD HELPERS","function getExtVersion()"),
    section("// Track temp files created","// Must be large enough to carry MAX_BASE64_SIZE"),
    section("// BEGIN INLINE IMAGE CONTENT HELPERS","const PREF_ALLOWED_ACCOUNTS"),
    section("const SEARCH_COLLECTION_CAP","// BEGIN FILTER SEARCH TERM HELPERS"),
    section("// BEGIN MCP TEXT SANITIZATION","var mcpServer = class")
  ].join("\n");
  const handlers = expand([
    section("function validateFilterText(","// BEGIN PRIVACY PREFERENCE HELPERS"),
    section("// BEGIN TOOL SCHEMA BUILDER","// Validate tool metadata"),
    section("const { NetUtil } = ChromeUtils.importESModule(","/**\n             * CRITICAL: Must specify"),
    section("// BEGIN SEARCH RESULT HELPERS","// BEGIN CONNECTION INFO WRITER"),
    section("function isFolderAccessible(","// @include permissions.js"),
    section("// @include exchange.js","// END TOOL DISPATCH")
  ].join("\n"));
  // The legacy preference conflates sending, previews and task creation.
  // Use the internal compose mode (never a client argument) for previews.
  let native = handlers;
  for (const [before,after] of [
    ["function prepareCompose(args, quote)", "function prepareCompose(args, quote, dryRun)"],
    ["const plan = prepareCompose(args, quote);","const plan = prepareCompose(args, quote, dryRun);"],
    ["if (skipReview && isSkipReviewBlocked()) return { error: SKIP_REVIEW_BLOCK_ERROR };",
     "if (skipReview && !dryRun && isSkipReviewBlocked()) return { error: SKIP_REVIEW_BLOCK_ERROR };"],
    ['for (const name of [tool, "getMessage", "dryRunCompose"])',
     'for (const name of ["getMessage", "dryRunCompose"])'],
    ['if (skipReview && isSkipReviewBlocked()) {\n                return { error: "User preference blocks skipReview. Retry with skipReview: false (or omitted) to open the review dialog instead." };',
     'if (skipReview && !isToolEnabled("createTask")) {\n                return { error: "Task writes disabled" };']
  ]) {
    if (native.split(before).length !== 2) throw Error("Check native permission adapter: "+before);
    native = native.replace(before,after);
  }
  const blocks = {
    handlers: native,
    sendLater: section("setSendLaterInfo: async function(info)","// END SEND LATER INFO API"),
    cleanup: section("// Always clean up temp attachment files","if (isAppShutdown) return;")
  };
  const wrapper = read("full-native.inc").replace(/\/\/ @native (\w+)/g, (_,key) => {
    const block = blocks[key];
    if (!block) throw Error("Unknown native section");
    delete blocks[key];
    return block;
  });
  const code = (shared+"\n"+wrapper)
    .replaceAll("__tbMcpSendLaterInfo","__gzxFullSendLaterInfo")
    .replaceAll(" unless allowed in extension options","")
    .replaceAll("Enable encrypted-message access or open it in Thunderbird.", "Open it in Thunderbird.")
    .replaceAll('Enable \\"Allow MCP clients to read encrypted messages\\" in the extension options to allow access.',
      "Open it in Thunderbird.");
  if (Object.keys(blocks).length || /HttpServer|ConnectionInfo|extensions\.gzx-mail-mcp|@include |httpd\.sys\.mjs|__tbMcp/.test(code) ||
      !code.includes('if (skipReview && !isToolEnabled("createTask"))'))
    throw Error("Check native Experiment assembly");
  new Script(code,{filename:"full-api.js"});
  return code;
}
