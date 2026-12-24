"""Exercise the actual release archive outside the repository, with synthetic data."""
from hashlib import sha256
from http.server import BaseHTTPRequestHandler, HTTPServer
import json
import os
from pathlib import Path
import secrets
import subprocess
import tempfile
from threading import Thread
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
        token = secrets.token_hex(32)
        calls = []

        class Bridge(BaseHTTPRequestHandler):
            def log_message(self, *args):
                pass

            def do_POST(self):
                if self.headers.get("Authorization") != "Bearer " + token:
                    return self.send_error(403)
                msg = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
                if msg["method"] == "tools/list":
                    result = {"tools": [{"name": name, "inputSchema": {"type": "object"}}
                                        for name in ("listAccounts", "saveDraft", "sendMail", "createEvent")]}
                else:
                    calls.append(msg["params"]["name"])
                    result = {"content": [{"type": "text", "text": "[]"}]}
                self.send_response(200)
                self.end_headers()
                self.wfile.write(json.dumps(dict(jsonrpc="2.0", id=msg["id"], result=result)).encode())

        with tempfile.TemporaryDirectory() as directory, HTTPServer(("127.0.0.1", 0), Bridge) as http:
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
            self.assertEqual(config["env"]["GZX_CONNECTION_FILE"], "${user_config.connection_file}")
            connection = path / "connection fixture.json"
            connection.write_text(json.dumps(dict(product="gzx-mail-mcp", version=version,
                                                  token=token, port=http.server_port)))
            connection.chmod(0o600)
            Thread(target=http.serve_forever, daemon=True).start()
            try:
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
                                              GZX_MODE="full", GZX_CONNECTION_FILE=str(connection)))
            finally:
                http.shutdown()
            self.assertNotIn(token, run.stdout + run.stderr)
            responses = {r["id"]: r["result"] for r in map(json.loads, run.stdout.splitlines())}
            self.assertEqual(responses[1]["serverInfo"]["version"], version)
            tools = {tool["name"] for tool in responses[2]["tools"]}
            self.assertIn("listAccounts", tools)
            self.assertFalse({"saveDraft", "createEvent", "sendMail", "gzx_accounts", "gzx_documents"} & tools)
            self.assertEqual(responses[3]["content"][0]["text"], "[]")
            self.assertTrue(responses[4]["isError"] and responses[5]["isError"])
            self.assertEqual(calls, ["listAccounts"])


if __name__ == "__main__":
    unittest.main()
