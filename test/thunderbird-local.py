"""Offline smoke test for a locally built Thunderbird extension (Python 3.11+).

Run python test/thunderbird-local.py after npm run package:xpi. Set THUNDERBIRD
to override the Windows executable. Only an ephemeral copy receives a test
port and a credential. No user profile, external credentials or SMTP are used.
Set TEST_PDF_SCANS=1 with Pillow 13 installed to exercise offline scan OCR.
"""
import base64
import hashlib
import http.client
import io
import json
import os
from pathlib import Path
import secrets
import socket
import subprocess
import tempfile
import time
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
PORT = 19876
CALENDAR = "00000000-0000-4000-8000-000000000001"


def fixture(profile, key):
    local = profile / "Mail" / "Local Folders"
    local.mkdir(parents=True)
    for name in ("Drafts", "Inbox"):
        (local / name).touch()
    prefs = {
        "extensions.autoDisableScopes": 0, "extensions.enabledScopes": 15,
        "mail.accountmanager.accounts": "account1",
        "mail.accountmanager.localfoldersserver": "server1",
        "mail.account.account1.server": "server1",
        "mail.server.server1.type": "none", "mail.server.server1.directory": str(local),
        "mail.server.server1.hostname": "Local Folders",
        "mail.server.server1.userName": "nobody",
        "mail.server.server1.name": "Local Folders",
        "mail.account.account1.identities": "id1",
        "mail.identity.id1.fullName": "Example",
        "mail.identity.id1.useremail": "example@example.invalid",
        "mail.identity.id1.draft_folder": "mailbox://nobody@Local%20Folders/Drafts",
        "mail.identity.id1.drafts_folder_picker_mode": "1",
        f"calendar.registry.{CALENDAR}.type": "storage",
        f"calendar.registry.{CALENDAR}.uri": "moz-storage-calendar://",
        f"calendar.registry.{CALENDAR}.name": "Test",
        f"calendar.registry.{CALENDAR}.disabled": False,
        "mail.shell.checkDefaultClient": False, "mail.provider.enabled": False,
        "mailnews.start_page.enabled": False, "mailnews.start_page.override_url": "about:blank",
        "datareporting.policy.dataSubmissionEnabled": False, "extensions.update.enabled": False,
        "network.offline": True,
    }
    (profile / "user.js").write_text("".join(
        f"user_pref({json.dumps(k)},{json.dumps(v)});\n" for k, v in prefs.items()
    ), encoding="utf-8")
    test_xpi = profile / "extensions" / "gzx-mail-store@gizex.github.io.xpi"
    test_xpi.parent.mkdir()
    with ZipFile(ROOT / "dist/store/GZX-Mail-MCP.xpi") as source, ZipFile(test_xpi, "w") as target:
        for path in source.namelist():
            data = source.read(path)
            if path == "background.js":
                js = data.decode().replace("const port=17831", f"const port={PORT}")
                hook = "  void restart();\n})();"
                assert js.count(hook) == 1 and f"const port={PORT}" in js
                consent = """  browser.storage.local.set({
                  grants:{full:true,accountIds:[],calendarIds:[],write:true,send:false},
                  clients:[{name:"Test",id:crypto.randomUUID(),hash:"HASH"}]
                }).then(restart);
})();"""
                data = js.replace(hook, consent.replace("HASH", hashlib.sha256(key.encode()).hexdigest()))
            target.writestr(path, data)


def check_scans(tool):
    from PIL import Image, ImageDraw, ImageFont

    files = []
    expected = {}
    for mode, codec, label in [("1", "CCITTFaxDecode", "DOCUMENT 1234"),
                               ("RGBA", "JPXDecode", "DOCUMENT 5678")]:
        expected[codec + ".pdf"] = label
        image = Image.new(mode, (540, 120), "white")
        ImageDraw.Draw(image).text((10, 14), label, fill="black",
                                   font=ImageFont.truetype("arial.ttf", 48))
        out = io.BytesIO()
        image.save(out, format="PDF")
        assert codec.encode() in out.getvalue()
        files.append(dict(name=codec + ".pdf", contentType="application/pdf",
                          base64=base64.b64encode(out.getvalue()).decode("ascii")))
    draft = tool("saveDraft", subject="Synthetic scans", body="Offline OCR",
                 attachments=files, **{"from": "id1"})
    source = dict(folderPath=draft["folderPath"], messageId=draft["messageId"])
    result = tool("gzx_documents", action="read", sources=[source], language="en-US")
    rows = result["documents"]
    print("PDF scan OCR", [(r["name"], r.get("error"), r.get("text")) for r in rows])
    assert sorted(r["name"] for r in rows) == sorted(expected)
    assert all(r.get("ocrUsed") and expected[r["name"]] in r.get("text", "") for r in rows)


def exercise(process, key):
    def rpc(method, **params):
        timeout = 90 if params.get("name") == "gzx_documents" else 10
        conn = http.client.HTTPConnection("127.0.0.1", PORT, timeout=timeout)
        try:
            payload = json.dumps(dict(jsonrpc="2.0", id=1, method=method, params=params))
            conn.request("POST", "/mcp", payload, {
                "Authorization": "Bearer " + key, "Content-Type": "application/json",
                "Accept": "application/json, text/event-stream",
            })
            response = conn.getresponse()
            assert response.status == 200, (method, response.status)
            return json.load(response)["result"]
        finally:
            conn.close()

    def tool(tool_name, **args):
        result = rpc("tools/call", name=tool_name, arguments=args)
        assert not result.get("isError"), tool_name
        return json.loads(result["content"][0]["text"])

    for _ in range(60):
        assert process.poll() is None, "Thunderbird exited during startup"
        try:
            info = rpc("initialize", protocolVersion="2025-11-25", capabilities={},
                       clientInfo={"name": "local-fixture", "version": "1"})
            print(info["serverInfo"])
            break
        except ConnectionRefusedError:
            time.sleep(0.5)
    else:
        raise TimeoutError("Thunderbird did not start the loopback server")

    tools = {item["name"]: item for item in rpc("tools/list")["tools"]}
    assert "Preview only." in tools["mail_send"]["description"]
    assert not set(tools).intersection({"sendMail", "replyToMessage", "deleteEvent"})
    accounts = tool("listAccounts")
    assert len(accounts) == 1 and accounts[0]["type"] == "none"
    calendars = tool("listCalendars")
    assert any(c["id"] == CALENDAR and c["type"] == "storage" for c in calendars)

    draft = tool("saveDraft", subject="Synthetic draft", body="Synthetic message", **{"from": "id1"})
    ref = dict(folderPath=draft["folderPath"], messageId=draft["messageId"])
    assert "Synthetic message" in tool("getMessage", **ref)["body"]
    for value in (True, False):
        assert tool("updateMessage", **ref, read=value, flagged=value)["updated"] == 1
        messages = tool("searchMessages", folderPath=ref["folderPath"], query="", maxResults=3)
        assert len(messages) == 1 and messages[0]["id"] == ref["messageId"]
        assert messages[0]["read"] is value and messages[0]["flagged"] is value
    print("PASS draft, body, read/unread, star/unstar")
    if os.environ.get("TEST_PDF_SCANS") == "1":
        check_scans(tool)

    parent = next(f["path"] for f in tool("listFolders") if f["type"] == "inbox")
    tool("createFolder", parentFolderPath=parent, name="Fixture")
    assert any(f["name"] == "Fixture" for f in tool("listFolders"))
    print("PASS create and list local folder")

    card = tool("createContact", firstName="Example", lastName="Member", email="member@example.invalid")
    assert card["id"] in {x["id"] for x in tool("searchContacts", query="Example")}
    tool("updateContact", contactId=card["id"], displayName="Updated")
    assert tool("getContact", contactId=card["id"])["displayName"] == "Updated"
    tool("deleteContact", contactId=card["id"])
    assert not tool("searchContacts", query="Updated")
    print("PASS contact create, search, edit, read and delete")

    tool("createEvent", calendarId=CALENDAR, title="Offline meeting",
         startDate="2027-01-05T10:00:00Z", endDate="2027-01-05T11:00:00Z")
    events = tool("listEvents", calendarId=CALENDAR,
                  startDate="2027-01-05T00:00:00Z", endDate="2027-01-06T00:00:00Z")
    assert len(events) == 1 and events[0]["title"] == "Offline meeting" and events[0]["attendeeCount"] == 0
    tool("createTask", calendarId=CALENDAR, title="Offline task")
    tasks = tool("listTasks", calendarId=CALENDAR)
    assert len(tasks) == 1 and tasks[0]["title"] == "Offline task"
    print("PASS local event without attendees and task")


def main():
    if not __debug__:
        raise RuntimeError("Tests require Python assertions")
    with socket.socket() as check:
        check.bind(("127.0.0.1", PORT))
    binary = os.environ.get("THUNDERBIRD", r"C:\Program Files\Mozilla Thunderbird\thunderbird.exe")
    with tempfile.TemporaryDirectory(prefix="tb-mcp-test-") as folder:
        key = secrets.token_hex(32)
        fixture(Path(folder), key)
        process = subprocess.Popen(
            [binary, "-headless", "-no-remote", "-profile", folder, "-offline"],
            creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
        )
        try:
            exercise(process, key)
        finally:
            if process.poll() is None:
                process.terminate()
                process.wait(timeout=15)


if __name__ == "__main__":
    main()
