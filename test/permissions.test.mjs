import test from "node:test";
import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {runInNewContext} from "node:vm";
const source=readFileSync("extension/permissions.js","utf8");
const policy=(value)=>runInNewContext(source+"\npermitOperation",{
  Services:{prefs:{getPrefType:()=>value===undefined?0:32,getStringPref:()=>value}},
  Ci:{nsIPrefBranch:{PREF_INVALID:0}},
  getAccessibleFolder:server=>({folder:{server}}),
  MailServices:{accounts:{findAccountForServer:key=>({key})}},
  getAccessibleAccounts:()=>[{key:"a",identities:[{key:"id1"}]}],
  getIdentityDraftFolderURI:()=>"b",
});
test("invalid policy fails closed, absent policy preserves defaults",()=>{
  for(const value of ["","{","null","[]","{}"])
    assert.equal(policy(value)({name:"sendMail"},{from:"id1"}),false);
  assert.equal(policy(undefined)({name:"sendMail"},{from:"id1"}),true);
});
test("scope destinations, draft storage, read export and calendar writes",()=>{
  const can=policy(JSON.stringify({a:["createFolder","moveFolder","saveDraft"],"calendar:one":["createEvent"]}));
  assert.equal(can({name:"createFolder"},{parentFolderPath:"a"}),true);
  assert.equal(can({name:"moveFolder"},{folderPath:"a",newParentPath:"b"}),false);
  assert.equal(can({name:"saveDraft"},{from:"id1"}),false);
  assert.equal(can({name:"getMessage",crud:"read"},{folderPath:"a",rawSource:true}),false);
  assert.equal(can({name:"createEvent",group:"calendar"},{calendarId:"one"}),true);
  assert.equal(can({name:"createEvent",group:"calendar"},{}),false);
});
