"""Run from the repository root. Use an explicit allowlist for the XPI."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json, re, subprocess

root = Path("extension")
manifest = json.loads((root / "manifest.json").read_text(encoding="utf8"))
version = json.loads(Path("package.json").read_text())["version"]
assert re.fullmatch(r"[0-9]+[.][0-9]+[.][0-9]+", version)
manifest["version"] = version
assert "update_url" not in manifest["browser_specific_settings"]["gecko"]
files = ["manifest.json", "mcp_server/api.js", "mcp_server/schema.json",
         "tool-access.js", "background.js", "options.html", "options.js",
         "httpd.sys.mjs", "LICENSE", "buildinfo.json", *manifest.get("icons", {}).values()]
out = Path("dist") / f"gzx-mail-{version}.xpi"
out.parent.mkdir(exist_ok=True)
def expand(name, stack=()):
    path = (root / name).resolve()
    if not path.is_relative_to(root.resolve()) or path in stack:
        raise ValueError("Invalid source include")
    return re.sub(r"^// @include ([\w./-]+)$", lambda m: expand(m[1], (*stack, path)),
                  path.read_text(encoding="utf8"), flags=re.M)

api = expand("mcp_server/api.js").encode("utf8")
subprocess.run(["node", "--check"], input=api, check=True)
with ZipFile(out, "w") as archive:
    for name in sorted(set(files)):
        assert (root / name).resolve().is_relative_to(root.resolve())
        if name == "manifest.json":
            data = json.dumps(manifest, indent=2).encode()
        elif name == "buildinfo.json":
            data = json.dumps({"version": version}).encode()
        elif name == "mcp_server/api.js":
            data = api
        else:
            data = (root / name).read_bytes().replace(b"\r\n", b"\n")
        archive.writestr(ZipInfo(name), data, compress_type=ZIP_DEFLATED)
print(out)
