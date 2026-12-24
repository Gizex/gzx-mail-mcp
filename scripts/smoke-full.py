"""Exercise the packaged full Thunderbird Experiment in an offline disposable profile.

Run after node scripts/store.mjs on Windows. No native host registration, GUI,
account credentials, SMTP, real mailbox or live calendar service is required.
"""
import argparse
import json
import os
from pathlib import Path
import subprocess
import tempfile
import time
from zipfile import ZipFile


ROOT = Path(__file__).resolve().parents[1]
ADDON = "gzx-mail-store@gizex.github.io"

# A separate test-only Experiment prepares local fixtures and reports results.
# Leave the application Experiment byte-for-byte identical to the packaged JS.
HELPER = r"""
var gzxFixture = class extends ExtensionCommon.ExtensionAPI {
  getAPI() {
    return {gzxFixture: {
      async prepare() {
        const {cal} = ChromeUtils.importESModule("resource:///modules/calendar/calUtils.sys.mjs");
        const calendar = cal.manager.getCalendars().find(c => c.type === "storage");
        if (!calendar) throw Error("Missing local test calendar");
        calendar.setProperty("disabled", false);
        return calendar.id;
      },
      async report(data) {
        const path = PathUtils.join(PathUtils.profileDir, "result.json");
        await IOUtils.writeUTF8(path, data, {tmpPath:path + ".tmp"});
        Services.startup.quit(Ci.nsIAppStartup.eForceQuit);
      }
    }};
  }
};
"""

PROBE = r"""
setTimeout(async () => {
  const results = {};
  const grants = {full:true, write:true, send:true, accountIds:[], calendarIds:[]};
  const rpc = (method, params) => browser.gzxFull.rpc(method, params, grants);
  async function call(name, args = {}) {
    results.step = name;
    const res = await rpc("tools/call", {name, arguments:args});
    const data = JSON.parse(res.content[0].text);
    if (res.isError || data.error) throw Error(data.error || name);
    return data;
  }
  function requireCheck(ok, message) {
    if (!ok) throw Error(message);
  }
  try {
    results.step = "fixture";
    const calendarId = await browser.gzxFixture.prepare();
    const [trash] = await browser.folders.query({accountId:"account1", specialUse:["trash"]});
    const source = [
      "From: A <a@example.invalid>", "To: B <b@example.invalid>",
      "Date: Tue, 10 Nov 2026 09:00:00 +0000", "Subject: Synthetic",
      "Message-ID: <sample@example.invalid>", "MIME-Version: 1.0",
      "Content-Type: text/plain; charset=UTF-8", "", "Synthetic mail body", ""
    ].join("\r\n");
    await browser.messages.import(new File([source],"sample.eml",{type:"message/rfc822"}), trash.id, {});

    results.step = "tools/list";
    const restricted = await browser.gzxFull.rpc("tools/list", {}, {...grants, write:false, send:false});
    requireCheck(!restricted.tools.some(t => ["sendMail","createEvent","saveDraft"].includes(t.name)),
      "Mutation in read-only catalog");
    await browser.gzxFull.clear();
    const {tools} = await rpc("tools/list", {});
    results.tools = tools.length;
    for (const required of ["sendMail","replyToMessage","saveDraft","getMessage","listEvents","createEvent"]) {
      requireCheck(tools.some(t => t.name === required), "Missing " + required);
    }
    const accounts = await call("listAccounts");
    requireCheck(accounts.length === 1 && accounts[0].id === "account1", "Unexpected test account");
    results.accounts = accounts.length;
    const folders = await call("listFolders", {accountId:"account1"});
    const folderPath = folders.find(f => f.type === "trash").path;
    results.folders = folders.length;
    const {messages} = await call("searchMessages", {query:"subject:Synthetic", folderPath, offset:0, maxResults:10});
    requireCheck(messages.length === 1 && messages[0].id === "sample@example.invalid", "Search mismatch");
    const mail = await call("getMessage", {folderPath, messageId:messages[0].id});
    requireCheck(!mail.encryptedContentWithheld && mail.body?.includes("Synthetic mail body"), "Body mismatch");
    results.read = true;
    const protectedMail = source.replace("sample@example.invalid", "protected@example.invalid")
      .replace("Synthetic mail body", "-----BEGIN PGP MESSAGE-----\r\n\r\nfixture\r\n-----END PGP MESSAGE-----");
    await browser.messages.import(new File([protectedMail],"protected.eml",{type:"message/rfc822"}), trash.id, {});
    const withheld = await call("getMessage", {folderPath, messageId:"protected@example.invalid"});
    requireCheck(withheld.encryptedContentWithheld && !/fixture|BEGIN PGP/.test(JSON.stringify(withheld)),
      "PGP marker was not withheld");
    results.protectedWithheld = true;
    grants.write = grants.send = false;
    const safeRaw = await call("getMessage", {folderPath, messageId:"sample@example.invalid", rawSource:true});
    const protectedRaw = await call("getMessage", {folderPath, messageId:"protected@example.invalid", rawSource:true});
    requireCheck(safeRaw.rawSource?.includes("Synthetic mail body") && protectedRaw.encryptedContentWithheld &&
      !protectedRaw.rawSource, "MIME access gate failed");
    results.rawProtection = true;
    grants.write = true;

    const calendars = await call("listCalendars");
    requireCheck(calendars.some(c => c.id === calendarId && !c.disabled), "Calendar not available");
    const title = "Synthetic local appointment";
    const window = {calendarId, startDate:"2026-11-10T12:00:00Z", endDate:"2026-11-10T13:00:00Z"};
    const created = await call("createEvent", {...window, title, skipReview:true});
    requireCheck(created.success, "Event creation failed");
    const events = await call("listEvents", window);
    requireCheck(events.some(e => e.title === title && e.calendarId === calendarId), "Calendar mismatch");
    results.calendar = true;

    grants.write = grants.send = false;
    const preview = await call("dryRunCompose", {from:"id1", to:"a@example.invalid",
      subject:"Preview only", body:"No submission", skipReview:true, isHtml:false});
    requireCheck(preview.wouldSucceed && preview.resolvedIdentity?.id === "id1",
      "Preview unavailable: " + JSON.stringify(preview.blockers));
    results.composePreview = true;
    results.step = "passed";
  } catch (error) {
    results.error = String(error);
    results.stack = error.stack;
  }
  await browser.gzxFixture.report(JSON.stringify(results));
}, 6500);
"""


def make_profile(profile, xpi):
    local = profile / "Mail/Local Folders"
    local.mkdir(parents=True)
    prefs = {
        "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 15,
        "mail.accountmanager.accounts": "account1", "mail.accountmanager.localfoldersserver": "server1",
        "mail.account.account1.server": "server1", "mail.account.account1.identities": "id1",
        "mail.identity.id1.useremail": "b@example.invalid", "mail.identity.id1.fullName": "Fixture",
        "mail.identity.id1.doFcc": False, "mail.server.server1.type": "none",
        "mail.server.server1.directory": str(local), "mail.server.server1.hostname": "Local Folders",
        "mail.server.server1.userName": "nobody", "mail.server.server1.name": "Local Folders",
        "mail.shell.checkDefaultClient": False, "mail.provider.enabled": False,
        "mailnews.start_page.enabled": False, "mailnews.start_page.override_url": "about:blank",
        "datareporting.policy.dataSubmissionEnabled": False,
    }
    (profile / "user.js").write_text("".join(
        f"user_pref({json.dumps(key)}, {json.dumps(value)});\n" for key, value in prefs.items()
    ), encoding="utf-8")
    output = profile / "extensions"
    output.mkdir()
    with ZipFile(xpi) as package, ZipFile(output / (ADDON + ".xpi"), "w") as test:
        manifest = json.loads(package.read("manifest.json"))
        if manifest["browser_specific_settings"]["gecko"]["id"] != ADDON or "gzxFull" not in manifest["experiment_apis"]:
            raise ValueError("Build the unified store extension before testing")
        manifest["background"] = {"scripts": ["probe.js"]}
        manifest["permissions"] = sorted((set(manifest["permissions"]) - {"nativeMessaging"}) |
                                         {"messagesImport", "messagesMove"})
        manifest["experiment_apis"]["gzxFixture"] = {
            "schema": "fixture.json",
            "parent": {"scopes": ["addon_parent"], "paths": [["gzxFixture"]], "script": "fixture.js"},
        }
        for name in package.namelist():
            test.writestr(name, json.dumps(manifest) if name == "manifest.json" else package.read(name))
        test.writestr("fixture.js", HELPER)
        test.writestr("fixture.json", json.dumps([{"namespace": "gzxFixture", "functions": [
            {"name": "prepare", "type": "function", "async": True, "parameters": []},
            {"name": "report", "type": "function", "async": True, "parameters": [{"name": "data", "type": "string"}]},
        ]}]))
        test.writestr("probe.js", PROBE)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--thunderbird", type=Path,
                        default=Path(os.getenv("ProgramFiles", r"C:\Program Files")) / "Mozilla Thunderbird/thunderbird.exe")
    parser.add_argument("--xpi", type=Path, default=ROOT / "dist/store/GZX-Mail-MCP.xpi")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="gzx-smoke-") as directory:
        profile = Path(directory).resolve()
        make_profile(profile, args.xpi)
        report = profile / "result.json"
        proc = subprocess.Popen([str(args.thunderbird.resolve(strict=True)), "-headless", "-no-remote",
                                 "-profile", str(profile), "-offline"], creationflags=subprocess.CREATE_NO_WINDOW)
        try:
            for _ in range(90):
                if report.exists() or proc.poll() is not None:
                    break
                time.sleep(0.5)
            if not report.exists():
                raise RuntimeError(f"No fixture result from Thunderbird (exit {proc.poll()})")
            result = json.loads(report.read_text(encoding="utf-8"))
            print(json.dumps(result))
            if result.get("step") != "passed":
                raise SystemExit(1)
        finally:
            try:
                proc.wait(timeout=5)
            except subprocess.TimeoutExpired:
                proc.terminate()
                proc.wait(timeout=5)


if __name__ == "__main__":
    main()
