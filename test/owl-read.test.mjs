import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";

const mime=readFileSync("extension/mcp_server/parts/mime.inc","utf8");
const api=readFileSync("extension/mcp_server/api.js","utf8");
const section=(start,end)=>api.slice(api.indexOf(start),api.indexOf(end,api.indexOf(start)));
const {normalizeOwlStream, classifyRawMessageReadSafety, getMessageReadPrivacyResult} =
  new Function("Ci","getUserTags","isPrivacyOptInEnabled","PREF_ALLOW_ENCRYPTED_MESSAGES",[
    section("function normalizeHeaderMessageId","function lookupHeaderInDatabase"),
    section("const STRICT_BASE64_PATTERN", "// END INLINE ATTACHMENT BASE64 HELPERS"),
    mime,
    "return {normalizeOwlStream,classifyRawMessageReadSafety,getMessageReadPrivacyResult};"
  ].join("\n"))({nsMsgMessageFlags:{Offline:1,Partial:2}},()=>[],()=>false,"test");

const frame=">From - Thu Dec 24 2026 23:08:00\r\nX-Mozilla-Status: 0001\r\nX-Mozilla-Status2: 00000000\r\n";
const id="fixture@example.org";
const record=(type="text/plain",body="hello")=>frame+"Message-ID: <"+id+">\r\nContent-Type: "+type+"\r\n\r\n"+body+"\r";
const hdr=raw=>({folder:{server:{type:"owl"}},messageId:id,offlineMessageSize:raw.length,flags:1,getUint32Property:()=>0});
const classify=classifyRawMessageReadSafety;
test("Owl cached stream: remove storage separator and restore final LF before classifying",()=>{
  const raw=record();
  assert.equal(classify(raw),"unknown");
  const result=normalizeOwlStream(raw,hdr(raw));
  assert.equal(result,raw.slice(raw.indexOf("\n")+1)+"\n");
  assert.equal(classify(result),"clear");
  assert.equal(normalizeOwlStream(result,hdr(result)),result);
});
test("no normalization on mismatched IDs, providers, lengths, flags or ambiguous framing",()=>{
  const raw=record();
  for(const patch of [{messageId:"wrong"},{flags:0},{flags:3},{offlineMessageSize:1},
    {folder:{server:{type:"imap"}}},{getUint32Property:()=>0x20000}])
    assert.equal(normalizeOwlStream(raw,{...hdr(raw),...patch}),raw);
  for(const s of [raw+"x",raw.replace("0001","0002"),raw.replace("Message-ID:","Message-ID: <other>\r\nMessage-ID:"),
    raw.replace("Thu","-----BEGIN PGP MESSAGE-----")]) assert.equal(normalizeOwlStream(s,hdr(s)),s);
});
test("S/MIME, PGP, nested and indeterminate messages stay withheld",()=>{
  for(const raw of [record("application/pkcs7-mime; smime-type=enveloped-data"),record("multipart/encrypted; boundary=x"),
    record("text/plain","-----BEGIN PGP MESSAGE-----\r\nabc"),record("multipart/mixed; boundary=x","--x\r\nContent-Type: application/pkcs7-mime\r\n\r\nopaque\r\n--x--"),
    record("text/plain","malformed\rline")]){
    const msgHdr=hdr(raw);
    const rawSafety=classify(normalizeOwlStream(raw,msgHdr));
    assert.notEqual(rawSafety,"clear");
    assert.ok(getMessageReadPrivacyResult({msgHdr,rawSafety}).encryptedContentWithheld);
  }
  const msgHdr=hdr(record());
  assert.equal(getMessageReadPrivacyResult({msgHdr,rawSafety:"clear"}),null);
  assert.ok(getMessageReadPrivacyResult({msgHdr,rawSafety:"clear",structuredProtected:true}).encryptedContentWithheld);
  msgHdr.getUint32Property=()=>0x20000;
  assert.ok(getMessageReadPrivacyResult({msgHdr,rawSafety:"clear"}).encryptedContentWithheld);
});
