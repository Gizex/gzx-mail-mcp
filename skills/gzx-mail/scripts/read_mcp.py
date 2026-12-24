"""One-shot read-only MCP client for the user's registered Codex gzx_mail."""
import json
import os
from pathlib import Path
import subprocess
import sys
from threading import Timer
import tomllib

READ = frozenset("""
mail_unanswered mail_waiting mail_followups mail_briefing mail_commitments calendar_prepare
listAccounts mail_health mail_search mail_thread inbox_digest mail_receipt
listFolders searchMessages getMessage getMessages getMessageHeaders searchAttachments
listCalendars calendar_agenda calendar_find_slot listEvents listTasks
searchExchangeDirectory getExchangeFreeBusy listExchangeSharedMailboxes
""".split())


def rpc(process, method, params, number=None):
    msg = dict(jsonrpc="2.0", method=method, params=params)
    if number is not None:
        msg["id"] = number
    process.stdin.write(json.dumps(msg).encode() + b"\n")
    process.stdin.flush()
    if number is None:
        return
    for line in process.stdout:
        reply = json.loads(line)
        if reply.get("id") == number:
            if "error" in reply:
                raise SystemExit(f"MCP {method} failed")
            return reply["result"]
    raise SystemExit("GZX stdio closed")


def main():
    name = sys.argv[1] if len(sys.argv) > 1 else "list"
    if name not in READ | {"list", "schema"}:
        raise SystemExit("Read-only tool not allowed")
    args = {} if name in {"list", "schema"} else json.loads(sys.stdin.buffer.read() or b"{}")
    if not isinstance(args, dict) or any(k in args for k in (
            "saveAttachments", "includeInlineImages", "rawSource", "markAsRead")):
        raise SystemExit("Expected JSON object without export or mutation flags")
    home = Path(os.environ.get("CODEX_HOME") or Path.home() / ".codex")
    with (home / "config.toml").open("rb") as stream:
        cfg = tomllib.load(stream).get("mcp_servers", {}).get("gzx_mail")
    if not cfg or not cfg.get("enabled", True) or "command" not in cfg:
        raise SystemExit("No enabled stdio gzx_mail in this Codex config")
    allowed = READ.intersection(cfg.get("enabled_tools", READ)).difference(cfg.get("disabled_tools", []))
    env = dict(os.environ)
    env.update(cfg.get("env", {}))
    env.update(GZX_ALLOW_WRITE="0", GZX_ALLOW_SEND="0", GZX_MODE="full")
    with subprocess.Popen([cfg["command"], *cfg.get("args", [])], cwd=cfg.get("cwd", home),
                          stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                          stderr=subprocess.DEVNULL, env=env) as p:
        timeout = Timer(90, p.kill)
        timeout.start()
        try:
            init = rpc(p, "initialize", dict(protocolVersion="2025-06-18", capabilities={},
                       clientInfo=dict(name="gzx-read", version="1")), 1)
            if init["serverInfo"]["name"] != "gzx-mail-mcp":
                raise SystemExit("Unexpected server")
            rpc(p, "notifications/initialized", {})
            catalog = rpc(p, "tools/list", {}, 2)["tools"]
            tools = {t["name"]: t for t in catalog if t["name"] in allowed}
            if name == "list":
                return dict(server=init["serverInfo"], tools=sorted(tools))
            if name == "schema":
                return tools[sys.argv[2]]
            if name not in tools:
                raise SystemExit("Unavailable in read-only catalog")
            result = rpc(p, "tools/call", dict(name=name, arguments=args), 3)
            if result.get("isError"):
                raise SystemExit(f"{name} failed. Check schema, connection and access.")
            return json.loads(result["content"][0]["text"])
        finally:
            timeout.cancel()
            if p.poll() is None:
                p.terminate()


if __name__ == "__main__":
    print(json.dumps(main(), ensure_ascii=True))
