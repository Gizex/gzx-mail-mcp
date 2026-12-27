import test from "node:test";
import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { join } from "node:path";
import { tmpdir, endianness } from "node:os";
import { mkdtempSync, readFileSync, writeFileSync, rmSync, existsSync } from "node:fs";
import { once } from "node:events";

function fixture(t) {
  const dir = mkdtempSync(join(tmpdir(),"gzx native-"));
  t.after(() => rmSync(dir,{recursive:true,force:true}));
  return {dir,env:{...process.env,HOME:dir,USERPROFILE:dir}};
}

test("status on a fresh account reports missing host without creating files", t => {
  const {dir,env} = fixture(t);
  const result = spawnSync(process.execPath,["dist/native.js","--status"],{env,encoding:"utf8"});
  assert.equal(result.status,1);
  assert.match(result.stderr,/Native host missing/);
  assert.ok(!result.stderr.includes(dir));
  assert.ok(!existsSync(join(dir,".gzx-mail-native")));
});

test("native host registration is idempotent and refuses a different launcher (mock registry)", t => {
    const {env} = fixture(t);
    const result = spawnSync(process.execPath,["--input-type=module","-e",`
      import {registerNativeHost,unregisterNativeHost} from "./dist/native.js";
      import {readFileSync,writeFileSync,existsSync} from "node:fs";
      import assert from "node:assert/strict";
      import cp from "node:child_process";
      import {syncBuiltinESMExports} from "node:module";
      let registry;
      if (process.platform === "win32") {
        const spawn = cp.spawnSync;
        cp.spawnSync = (name,args,opts) => {
          if (!name.endsWith("powershell.exe")) return spawn(name,args,opts);
          const {GZX_MANIFEST:path,GZX_ACTION:action} = opts.env;
          assert.ok(path.startsWith(process.env.USERPROFILE));
          const prior = registry;
          if (action === "remove") registry = undefined;
          if (action === "install") registry = path;
          return {status:0,stdout:prior ? "exists" : ""};
        };
        syncBuiltinESMExports();
      }
      const {launcher,manifest,created} = registerNativeHost();
      assert.equal(created,true);
      if (process.platform === "win32") assert.equal(registry,manifest);
      assert.deepEqual(JSON.parse(readFileSync(manifest)).allowed_extensions,["gzx-mail-store@gizex.github.io"]);
      assert.equal(registerNativeHost().created,false);
      const launched = process.platform === "win32"
        ? cp.spawnSync(process.env.ComSpec,["/d","/c","host.bat"],{cwd:process.env.USERPROFILE+"/.gzx-mail-native",windowsHide:true,input:"",timeout:5000})
        : cp.spawnSync(launcher,[],{input:"",timeout:5000});
      assert.equal(launched.status,0,launched.stderr.toString());
      assert.deepEqual(JSON.parse(launched.stdout.subarray(4)),{type:"ready",protocol:1,full:true});
      const original = readFileSync(launcher);
      writeFileSync(launcher,"other");
      assert.throws(registerNativeHost);
      assert.throws(unregisterNativeHost);
      writeFileSync(launcher,original);
      unregisterNativeHost();
      assert.equal(registry,undefined);
      assert.equal(existsSync(manifest),false);
      assert.equal(existsSync(launcher),false);
    `],{env,encoding:"utf8",timeout:10000});
    assert.equal(result.status,0,result.stderr);
  });

test("native messaging roundtrip, scope isolation, limits and session cleanup", {timeout:30000}, async t => {
  const {dir,env} = fixture(t);
  const launch = () => spawn(process.execPath,["dist/native.js","--host"],{env,windowsHide:true});
  const host = launch();
  const exit = once(host,"exit");
  t.after(() => host.kill());
  const session = join(dir,".gzx-mail-native","session.json");
  const requests = [];
  const little = endianness() === "LE";
  let buf = Buffer.alloc(0);
  host.stdout.on("data",chunk => {
    buf = Buffer.concat([buf,chunk]);
    while (buf.length >= 4) {
      const n = little ? buf.readUInt32LE() : buf.readUInt32BE();
      if (buf.length < n+4) return;
      const msg = JSON.parse(buf.subarray(4,4+n).toString());
      buf = buf.subarray(n+4);
      requests.push(msg);
      if (msg.type === "ready") continue;
      const payload = Buffer.from(JSON.stringify({id:msg.id,result:{name:msg.params.name}}));
      const header = Buffer.alloc(4);
      if (little) header.writeUInt32LE(payload.length);
      else header.writeUInt32BE(payload.length);
      host.stdin.write(header.subarray(0,2));
      host.stdin.write(Buffer.concat([header.subarray(2),payload]));
    }
  });
  assert.equal(await Promise.race([once(host.stdout,"data").then(() => "ready"),exit.then(() => "closed")]),"ready");
  assert.deepEqual(requests,[{type:"ready",protocol:1,full:true}]);
  const duplicate = launch();
  t.after(() => duplicate.kill());
  assert.equal((await once(duplicate,"exit"))[0],1);
  const rpc = async code => {
    const client = spawn(process.execPath,["--input-type=module","-e",`
      import {nativeRpc} from "./dist/native.js";
      import assert from "node:assert/strict";
      `+code],{env,windowsHide:true});
    let errors = "";
    client.stderr.on("data",data => errors += data);
    assert.equal((await once(client,"exit"))[0],0,errors);
  };
  const original = readFileSync(session);
  writeFileSync(session,JSON.stringify({...JSON.parse(original),key:"0".repeat(64)}));
  await rpc('await assert.rejects(nativeRpc("tools/list",{},2500))');
  writeFileSync(session,original);
  assert.equal(requests.length,1);
  await rpc(`
    await assert.rejects(nativeRpc("broken",{}));
    await assert.rejects(nativeRpc("tools/call",{name:"a".repeat(1024*1024)}));
    await Promise.all(["first","второй"].map(async name => {
      assert.deepEqual(await nativeRpc("tools/call",{name},4000),{name});
    }));
  `);
  assert.equal(requests.length,3);
  assert.equal(requests[1].params.protocol,1);
  assert.notEqual(requests[1].id,requests[2].id);
  host.stdin.end();
  assert.equal((await exit)[0],0);
  assert.equal(existsSync(session),false);
});
