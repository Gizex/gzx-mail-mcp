"""Run from the repository root. Use an explicit allowlist for the XPI."""
from pathlib import Path
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED
import json

root = Path("extension")
manifest = json.loads((root / "manifest.json").read_text(encoding="utf8"))
version = manifest["version"]
assert version == json.loads(Path("package.json").read_text())["version"]
assert "update_url" not in manifest["browser_specific_settings"]["gecko"]
files = ["manifest.json", "mcp_server/api.js", "mcp_server/schema.json",
         "tool-access.js", "background.js", "options.html", "options.js",
         "httpd.sys.mjs", "LICENSE", "buildinfo.json", *manifest.get("icons", {}).values()]
out = Path("dist") / f"gzx-mail-{version}.xpi"
out.parent.mkdir(exist_ok=True)
with ZipFile(out, "w") as archive:
    for name in sorted(set(files)):
        assert (root / name).resolve().is_relative_to(root.resolve())
        archive.writestr(ZipInfo(name), (root / name).read_bytes(), compress_type=ZIP_DEFLATED)
print(out)
