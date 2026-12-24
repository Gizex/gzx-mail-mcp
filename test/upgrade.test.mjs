import test from "node:test";
import assert from "node:assert/strict";
import {cpSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync, existsSync} from "node:fs";
import {spawnSync} from "node:child_process";
import {join} from "node:path";
import {tmpdir} from "node:os";

const generate = String.raw`
from pathlib import Path
import tarfile, zipfile, json, hashlib, io, sys
base = Path(sys.argv[1])
omit = sys.argv[2]
package = base/'node_modules/gzx-mail-mcp'
output = base/'release'
meta = json.loads((package/'package.json').read_text())
for version, path in [(meta['version'],base/'profile/extensions/gzx-mail@gizex.github.io.xpi'),
                     ('99.1.1',output/'gzx-mail-99.1.1.xpi')]:
    with zipfile.ZipFile(path,'w') as z:
        z.writestr('buildinfo.json',json.dumps(dict(version=version)))
        manifest = json.loads(Path('extension/manifest.json').read_text())
        manifest['version'] = version
        for icon in manifest.get('icons',{}).values():
            if version!='99.1.1' or icon!=omit: z.writestr(icon,b'icon')
        z.writestr('manifest.json',json.dumps(manifest))
        for file in ['mcp_server/api.js','mcp_server/schema.json','tool-access.js','background.js',
                     'options.html','options.js','httpd.sys.mjs','LICENSE']:
            if version=='99.1.1' and file==omit: continue
            z.writestr(file,b'[{}]')
meta['version'] = '99.1.1'
if omit=='altered scripts': meta['scripts']['postinstall']='unexpected'
with tarfile.open(output/'gzx-mail-mcp-99.1.1.tgz','w:gz') as t:
    modules = ['dist/'+f.name for f in (package/'dist').glob('*.js')]
    for name in ['package.json',*modules,'scripts/documents.py','scripts/requirements.txt',
                 'skills/gzx-mail/SKILL.md','skills/gzx-mail/references/read.md','skills/gzx-mail/scripts/read_mcp.py']:
        if name==omit: continue
        data = json.dumps(meta).encode() if name=='package.json' else (package/name).read_bytes()
        if name.endswith('SKILL.md'): data += b'\nfixture'
        info = tarfile.TarInfo('package/'+name)
        info.size = len(data)
        t.addfile(info,io.BytesIO(data))
(output/'SHA256SUMS').write_text(''.join(hashlib.sha256(p.read_bytes()).hexdigest()+'  '+p.name+'\n' for p in output.iterdir()))
`;

function fixture(t,omit="none") {
  const home=mkdtempSync(join(tmpdir(),"gzx-upgrade-"));
  t.after(()=>rmSync(home,{recursive:true,force:true}));
  const pkg=join(home,"node_modules/gzx-mail-mcp"), profile=join(home,"profile"), bundle=join(home,"release");
  const skill=join(home,".agents/skills/gzx-mail"), backup=join(home,".gzx-mail-mcp/backups");
  mkdirSync(join(profile,"extensions"),{recursive:true});
  mkdirSync(bundle);
  mkdirSync(pkg,{recursive:true});
  for (const f of ["dist","skills","package.json"]) cpSync(f,join(pkg,f),{recursive:true});
  for (const f of ["scripts/documents.py","scripts/requirements.txt"]) cpSync(f,join(pkg,f));
  cpSync("skills/gzx-mail",skill,{recursive:true});
  writeFileSync(join(profile,"compatibility.ini"),"LastVersion=162.0_123");
  writeFileSync(join(profile,"extensions.json"),'{"addons":[]}');
  const result=spawnSync(process.platform==="win32"?"python":"python3",["-I","-B","-c",generate,home,omit],{encoding:"utf8"});
  assert.equal(result.status,0,result.stderr);
  // Isolate the fixture from a user's running Thunderbird process without a product bypass.
  const mock=join(home,"mock.cjs");
  writeFileSync(mock,`
    const cp = require("node:child_process"), original=cp.spawnSync;
    cp.spawnSync=(cmd,...args)=>cmd.endsWith("tasklist.exe") || cmd==="/bin/ps"
      ? {status:0,stdout:process.env.TEST_PROCESS} : original(cmd,...args);
    require("node:module").syncBuiltinESMExports();
  `);
  const run=(cmd,...args)=>spawnSync(process.execPath,["--require",mock,join(pkg,"dist/setup.js"),
    cmd,"--profile",profile,...args],{encoding:"utf8",timeout:20000,env:{...process.env,TEST_PROCESS:"node",
      HOME:home,USERPROFILE:home}});
  return {run,pkg,bundle,profile,skill,backup,mock};
}

test("verified offline update previews, backs up and rolls back without losing later edits",t=>{
  const {run,pkg,bundle,profile,skill,backup}=fixture(t);
  const args=["update","--bundle",bundle,"--with-skill"];
  const original=[join(pkg,"package.json"),join(skill,"SKILL.md"),join(profile,"extensions/gzx-mail@gizex.github.io.xpi")];
  const contents=original.map(f=>readFileSync(f));
  const preview=run(...args);
  assert.equal(preview.status,0,preview.stderr);
  assert.ok(!existsSync(backup));
  const update=run(...args,"--apply");
  assert.equal(update.status,0,update.stderr);
  original.forEach((f,i)=>assert.notDeepEqual(readFileSync(f),contents[i]));
  const undo=["rollback","--backup",join(backup,readdirSync(backup)[0]),"--apply"];
  const current=readFileSync(original[1]);
  writeFileSync(original[1],"custom");
  assert.equal(run(...undo).status,1);
  assert.equal(readFileSync(original[1],"utf8"),"custom");
  writeFileSync(original[1],current);
  const restored=run(...undo);
  assert.equal(restored.status,0,restored.stderr);
  original.forEach((f,i)=>assert.deepEqual(readFileSync(f),contents[i]));
});

test("update refuses profile mismatch, changed skill, invalid digest and active Thunderbird",t=>{
  const {run,bundle,profile,skill,backup,mock}=fixture(t);
  const apply=()=>run("update","--bundle",bundle,"--apply","--with-skill");
  writeFileSync(join(profile,"compatibility.ini"),"LastVersion=151.0");
  assert.match(apply().stderr,/162/);
  writeFileSync(join(profile,"compatibility.ini"),"LastVersion=162.0");
  writeFileSync(join(skill,"SKILL.md"),"custom");
  assert.match(apply().stderr,/customized/);
  writeFileSync(join(bundle,"gzx-mail-99.1.1.xpi"),"corrupt");
  assert.match(apply().stderr,/checksum/i);
  writeFileSync(mock,'process.env.TEST_PROCESS="thunderbird.exe";\n'+readFileSync(mock,"utf8"));
  assert.match(apply().stderr,/Close Thunderbird/);
  assert.ok(!existsSync(backup));
});

test("even matching checksums cannot install incomplete packages or new lifecycle hooks", t=>{
  for(const [omit,pattern] of [["dist/outbound.js",/Incomplete release package/],
      ["icons/128.png",/Cannot inspect/],["mcp_server/api.js",/Cannot inspect/],["altered scripts",/dependencies changed/]]) {
    const {run,bundle,backup}=fixture(t,omit);
    const result=run("update","--bundle",bundle,"--apply");
    assert.equal(result.status,1);
    assert.match(result.stderr,pattern);
    assert.ok(!existsSync(backup));
  }
});
