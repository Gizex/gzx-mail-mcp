import test from "node:test";
import assert from "node:assert/strict";
import {insights} from "../dist/insights.js";
test("FTS distinguishes scopes, rechecks permissions, supports Cyrillic prefix",async()=>{
  let allowed=true;
  const index=insights(async(n,a)=>{
    if(n==="listFolders")return allowed?[{path:"folder",type:"inbox",accountId:a.accountId,totalMessages:1,unreadMessages:1}]:[];
    return [{id:"1",subject:"Отчёт за пятницу"}];
  }).find(e=>e.tool.name==="mail_index");
  const input={query:"пятниц",accountId:"a"};
  assert.equal((await index.run(input)).results.length,1);
  allowed=false;
  await assert.rejects(index.run(input));
});

test("mail_index treats composed and decomposed search words identically",async()=>{
  const index=insights(async n=>n==="listFolders"
    ? [{path:"folder",type:"inbox",accountId:"a",totalMessages:2,unreadMessages:0}]
    : [{id:"1",subject:"Отчёт о поставке"},{id:"2",subject:"Отчего так"}]
  ).find(e=>e.tool.name==="mail_index");
  for(const query of ["Отчёт","Отчёт".normalize("NFD"),"отчет"]) {
    const {results}=await index.run({query,accountId:"a"});
    assert.deepEqual(results.map(row=>row.id),["1"]);
  }
});
