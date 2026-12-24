import { test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdtemp, rm, readFile, writeFile, realpath } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { documents } from "../dist/documents.js";

const win = process.platform === "win32";
const python = win ? ".venv/Scripts/python.exe" : ".venv/bin/python";
const skip = !existsSync(python);
const sources = ["old","new"].map(messageId => ({messageId, folderPath:"inbox"}));
function fixture(code) {
  const proc = spawnSync(python, ["-I", "-c", "import io,sys\nout=io.BytesIO()\n" + code + "\nsys.stdout.buffer.write(out.getvalue())"]);
  assert.equal(proc.status, 0, proc.stderr.toString());
  return proc.stdout;
}
function service(name, bytes, write = false) {
  return documents(async (tool, args) => {
    assert.equal(tool, "getMessage");
    assert.equal(args.rawSource, true);
    assert.equal(args.saveAttachments, undefined);
    return {rawSource:'Content-Type: application/octet-stream\r\nContent-Disposition: attachment; filename="' +
        name + '"\r\nContent-Transfer-Encoding: base64\r\n\r\n' + bytes(args.messageId).toString("base64") + "\r\n"};
  }, write)[0];
}

test("read-only documents cannot save or pass arbitrary paths", async () => {
  const reader = documents(assert.fail, false)[0];
  assert.ok(!reader.tool.inputSchema.properties.action.enum.includes("save"));
  await assert.rejects(reader.run({action:"save", sources}));
  await assert.rejects(reader.run({action:"read", sources, path:"secret"}));
  await assert.rejects(reader.run({action:"search", sources}));
  await assert.rejects(documents(assert.fail,true)[0].run({action:"save", sources, rules:[{category:"../up",extensions:["pdf"]}]}));
});

function docx(id) {
  return fixture('import zipfile\nwith zipfile.ZipFile(out,"w") as z:\n z.writestr("word/document.xml","<document><p><t>Version ' + id + '</t></p></document>")');
}
test("DOCX compare and search by contents", {skip}, async () => {
  const {run} = service("a.docx", docx);
  const diff = await run({action:"compare", sources});
  assert.match(diff.diff, /-Version old\n\+Version new/);
  const result = await run({action:"search", sources, query:"NEW"});
  assert.deepEqual(result.documents.map(d => d.hits), [[],["Version new"]]);
});

test("XLSX read and dedup", {skip}, async () => {
  const file = fixture('import openpyxl\nbook=openpyxl.Workbook()\nbook.active.append(["Price",42])\nbook.save(out)');
  const {run} = service("a.xlsx", () => file);
  const result = await run({action:"read", sources});
  assert.match(result.documents[0].text, /Price\t42/);
  assert.equal(result.documents[1].duplicateOf, 0);
  assert.equal((await run({action:"compare", sources})).sameText, true);
});

test("save ignores hostile name, deduplicates and never overwrites", {skip}, async t => {
  const root = await mkdtemp(join(tmpdir(), "gzx-test-"));
  const previous = process.env.GZX_DOCUMENTS_DIR;
  t.after(async () => {
    if (previous === undefined) delete process.env.GZX_DOCUMENTS_DIR;
    else process.env.GZX_DOCUMENTS_DIR = previous;
    await rm(root, {recursive:true, force:true});
  });
  process.env.GZX_DOCUMENTS_DIR = root;
  const file = docx("one");
  const {run} = service("../../report.docx", () => file, true);
  const args = {action:"save", sources, rules:[{category:"work",extensions:["docx"],nameContains:"REPORT"}]};
  const [first, second] = (await run(args)).documents;
  assert.equal(dirname(first.path), join(await realpath(root),"category-work"));
  assert.deepEqual(await readFile(first.path), file);
  assert.equal(second.alreadySaved, true);
  await writeFile(first.path, "existing");
  assert.ok((await run(args)).documents[0].error);
  assert.equal(await readFile(first.path, "utf8"), "existing");
});

test("offline Windows OCR for scanned PDF and PNG", {skip:skip || !win}, async () => {
  for (const format of ["PDF","PNG"]) {
    const data = fixture('from PIL import Image,ImageFont,ImageDraw\nim=Image.new("RGB",(500,100),"white")\nImageDraw.Draw(im).text((5,5),"DOCUMENT 1234",fill="black",font=ImageFont.truetype("arial.ttf",45))\nim.save(out,format="' + format + '")');
    const result = await service("scan." + format, () => data).run({action:"read",sources:[sources[0]],language:"en-US"});
    assert.match(result.documents[0].text ?? JSON.stringify(result), /DOCUMENT 1234/);
  }
});
