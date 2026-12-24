"""Build the read-only MCPB and its Registry metadata after npm run build."""
import hashlib
import json
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
REPO = "https://github.com/Gizex/gzx-mail-mcp"
NAME = "io.github.Gizex/gzx-mail-mcp"
TITLE = "GZX Mail for Thunderbird"
DESCRIPTION = "Read Thunderbird mail and calendars locally, including Exchange via Owl. Requires GZX Mail XPI."
RUNTIME = ("index", "agenda", "catalog", "documents", "everyday", "insights", "mail",
           "outbound", "review", "transport", "updates", "workflows")


def encode(obj):
    return (json.dumps(obj, indent=2, ensure_ascii=False) + "\n").encode()


def manifest(pkg):
    return {
        "manifest_version": "0.3", "name": pkg["name"], "display_name": TITLE,
        "version": pkg["version"], "description": DESCRIPTION,
        "author": {"name": "Gizex", "url": "https://github.com/Gizex"},
        "repository": {"type": "git", "url": REPO},
        "homepage": REPO, "documentation": REPO + "/blob/main/docs/mcpb.md",
        "support": REPO + "/issues", "privacy_policies": [REPO + "/blob/main/PRIVACY.md"],
        "license": "MIT", "keywords": ["thunderbird", "mail", "calendar", "exchange", "owl"],
        "tools_generated": True,
        "compatibility": {"platforms": ["darwin", "linux", "win32"], "runtimes": pkg["engines"]},
        "server": {
            "type": "node", "entry_point": "readonly.js",
            "mcp_config": {"command": "node", "args": ["${__dirname}/readonly.js"],
                           "env": {"GZX_CONNECTION_FILE": "${user_config.connection_file}"}},
        },
        "user_config": {
            "connection_file": {
                "type": "file", "required": True, "title": "Thunderbird connection file",
                "description": "Select gzx-mail-mcp/connection.json from the active Thunderbird profile. Never paste the token.",
            }
        },
    }


def build():
    pkg = json.loads((ROOT / "package.json").read_bytes())
    version = pkg["version"]
    if not re.fullmatch(r"\d+\.\d+\.\d+", version) or pkg["name"] != "gzx-mail-mcp":
        raise ValueError("Unexpected package name or version")
    bundle = ROOT / "dist" / f"gzx-mail-mcp-{version}.mcpb"
    metadata = manifest(pkg)
    # Constrain the actual process even when a host inherits full-access variables.
    files = {
        "readonly.js": b'process.env.GZX_ALLOW_WRITE = "0";\nprocess.env.GZX_ALLOW_SEND = "0";\n'
                       b'process.env.GZX_MCPB = "1";\ndelete process.env.GZX_MODE;\nawait import("./dist/index.js");\n',
        "package.json": encode({key: pkg[key] for key in
                                ("name", "version", "type", "license", "engines", "dependencies")}),
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
    }
    icon = ROOT / "extension/icons/128.png"
    if icon.is_file():
        metadata["icon"] = "icon.png"
        files["icon.png"] = icon.read_bytes()
    files["manifest.json"] = encode(metadata)
    for module in RUNTIME:
        name = f"dist/{module}.js"
        files[name] = (ROOT / name).read_bytes().replace(b"\r\n", b"\n")
    # Never package the developer's node_modules, profile, .env or virtualenv.
    with tempfile.TemporaryDirectory() as folder:
        stage = Path(folder)
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(ROOT / name, stage / name)
        subprocess.run([shutil.which("npm") or "npm", "ci", "--omit=dev", "--ignore-scripts",
                        "--no-bin-links", "--no-audit", "--no-fund", "--prefer-offline"],
                       cwd=stage, check=True)
        for path in (stage / "node_modules").rglob("*"):
            if path.is_symlink():
                raise ValueError("Unexpected linked dependency")
            if not path.is_file() or path.name == ".package-lock.json":
                continue
            files[path.relative_to(stage).as_posix()] = path.read_bytes()

    with ZipFile(bundle, "w") as archive:
        for name, data in sorted(files.items()):
            info = ZipInfo(name)
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            archive.writestr(info, data, compress_type=ZIP_DEFLATED)
    server = {
        "$schema": "https://static.modelcontextprotocol.io/schemas/2025-12-11/server.schema.json",
        "name": NAME, "title": TITLE, "version": version, "description": DESCRIPTION,
        "repository": {"url": REPO, "source": "github"},
        "packages": [{
            "registryType": "mcpb", "transport": {"type": "stdio"},
            "identifier": f"{REPO}/releases/download/v{version}/{bundle.name}",
            "fileSha256": hashlib.sha256(bundle.read_bytes()).hexdigest(),
        }],
    }
    bundle.with_name("server.json").write_bytes(encode(server))
    print(bundle.name, server["packages"][0]["fileSha256"])


if __name__ == "__main__":
    build()
