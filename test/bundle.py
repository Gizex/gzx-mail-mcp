"""Exercise the actual release archive outside the repository, with synthetic data."""
from hashlib import sha256

import json
import os
from pathlib import Path

import subprocess
import tempfile

import unittest
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]


class BundleTest(unittest.TestCase):
    def test_release(self):
        version = json.loads((ROOT / "package.json").read_bytes())["version"]
        server = json.loads((ROOT / "dist/server.json").read_bytes())
        self.assertEqual(server["version"], version)
        entry, = server["packages"]
        bundle = ROOT / f"dist/gzx-mail-mcp-{version}.mcpb"
        self.assertTrue(entry["identifier"].endswith(f"/v{version}/{bundle.name}"))
        self.assertEqual(entry["fileSha256"], sha256(bundle.read_bytes()).hexdigest())
        with tempfile.TemporaryDirectory() as directory:
            path = Path(directory)
            with ZipFile(bundle) as archive:
                for name in archive.namelist():
                    self.assertTrue((path / name).resolve().is_relative_to(path))
                    self.assertNotIn(Path(name).name, ("connection.json", ".env", ".npmrc", "prefs.js"))
                archive.extractall(path)
            self.assertFalse((path / "node_modules/typescript").exists())
            self.assertFalse((path / "node_modules/@types/node").exists())
            manifest = json.loads((path / "manifest.json").read_bytes())
            self.assertEqual(manifest["version"], version)
            config = manifest["server"]["mcp_config"]
            self.assertNotIn("user_config", manifest)
            self.assertIn('GZX_MCPB = "1"', (path / "client.js").read_text())
            messages = [
                dict(id=1, method="initialize", params=dict(protocolVersion="2025-06-18",
                     capabilities={}, clientInfo=dict(name="test", version="1"))),
                dict(method="notifications/initialized"),
                dict(id=2, method="tools/list", params={}),
                dict(id=3, method="tools/call", params=dict(name="listAccounts", arguments={})),
                dict(id=4, method="tools/call", params=dict(name="saveDraft", arguments={})),
                dict(id=5, method="tools/call", params=dict(name="mail_send", arguments={
                    "dryRun": False, "requestId": "15580046-50ea-45e6-9ba4-a51d03907bfd",
                    "from": "a@example.org", "to": "b@example.org", "subject": "test", "body": "test"})),
            ]
            run = subprocess.run([config["command"], *[a.replace("${__dirname}", directory)
                                                       for a in config["args"]]], cwd=path,
                                 input="".join(json.dumps(dict(jsonrpc="2.0", **m))+"\n" for m in messages),
                                 capture_output=True, text=True, check=True, timeout=20,
                                 env=dict(os.environ, NODE_PATH="", GZX_ALLOW_WRITE="1", GZX_ALLOW_SEND="1",
                                          GZX_MODE="full", HOME=directory, USERPROFILE=directory))
            packets = list(map(json.loads, run.stdout.splitlines()))
            for msg in packets:
                if "id" not in msg:
                    self.assertEqual(msg["method"], "notifications/tools/list_changed")
            responses = {r["id"]: r["result"] for r in packets if "id" in r}
            self.assertEqual(responses[1]["serverInfo"]["version"], version)
            tools = {tool["name"] for tool in responses[2]["tools"]}
            self.assertIn("listAccounts", tools)
            self.assertFalse({"saveDraft", "createEvent", "sendMail", "gzx_accounts", "gzx_documents"} & tools)
            self.assertTrue(responses[3]["isError"])
            self.assertTrue(responses[4]["isError"] and responses[5]["isError"])



if __name__ == "__main__":
    unittest.main()
