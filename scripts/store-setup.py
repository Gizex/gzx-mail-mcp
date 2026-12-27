"""Build the Windows x64 companion after npm run build. No developer node_modules."""
from hashlib import sha256
from io import BytesIO
import json
from pathlib import Path
import shutil
import subprocess
from tempfile import TemporaryDirectory
from urllib.request import urlopen
from zipfile import ZipFile, ZipInfo, ZIP_DEFLATED

ROOT = Path(__file__).resolve().parents[1]
OUT = ROOT / "dist/store"
NODE = "node-v24.24.0-win-x64"
# https://nodejs.org/dist/v24.24.0/SHASUMS256.txt
DIGEST = "97cde0e6f2bfc44422cdb37ea507ca06f257b8bd70852ee532d44684e46561fc"
MODULES = ("store-server", "native", "agenda", "workflows", "insights", "review", "mail",
           "catalog", "everyday", "outbound", "documents", "updates", "helpers")


def runtime():
    cache = ROOT / ".local" / (NODE + ".zip")
    if cache.is_file():
        data = cache.read_bytes()
    else:
        with urlopen(f"https://nodejs.org/dist/v24.24.0/{NODE}.zip", timeout=90) as response:
            data = response.read()
    if sha256(data).hexdigest() != DIGEST:
        raise ValueError("Node distribution checksum mismatch")
    if not cache.exists():
        cache.parent.mkdir(exist_ok=True)
        cache.write_bytes(data)
    with ZipFile(BytesIO(data)) as archive:
        return {"node.exe": archive.read(NODE + "/node.exe"),
                "NODE-LICENSE.txt": archive.read(NODE + "/LICENSE")}


def build():
    files = runtime()
    files["LICENSE"] = (ROOT / "LICENSE").read_bytes()
    files["install.mjs"] = (ROOT / "scripts/store-install.mjs").read_bytes()
    for name in ("scripts/documents.py", "scripts/requirements.txt"):
        files[name] = (ROOT / name).read_bytes().replace(b"\r\n", b"\n")
    for module in MODULES:
        name = f"dist/{module}.js"
        files[name] = (ROOT / name).read_bytes().replace(b"\r\n", b"\n")
    pkg = json.loads((ROOT / "package.json").read_bytes())
    package = {k: pkg[k] for k in ("name", "type", "license", "dependencies")}
    package["version"] = pkg["version"]
    files["package.json"] = json.dumps(package).encode()
    with TemporaryDirectory() as directory:
        stage = Path(directory)
        for name in ("package.json", "package-lock.json"):
            shutil.copyfile(ROOT / name, stage / name)
        subprocess.run([shutil.which("npm") or "npm", "ci", "--omit=dev", "--ignore-scripts",
                        "--no-bin-links", "--no-audit", "--no-fund", "--prefer-offline"],
                       cwd=stage, check=True)
        for path in (stage / "node_modules").rglob("*"):
            if path.is_symlink():
                raise ValueError("Unexpected linked dependency")
            if path.is_file() and path.name != ".package-lock.json":
                files[path.relative_to(stage).as_posix()] = path.read_bytes()

    OUT.mkdir(exist_ok=True)
    target = OUT / "GZX-Mail-Setup-Windows.zip"
    with ZipFile(target, "w") as archive:
        for name, content in sorted(files.items()):
            archive.writestr(ZipInfo("app/" + name), content, compress_type=ZIP_DEFLATED)
        for command in ("setup", "rollback", "documents"):
            script = (f'@echo off\r\nsetlocal DisableDelayedExpansion\r\n'
                      f'"%~dp0app\\node.exe" "%~dp0app\\install.mjs" {command}\r\n'
                      'set "rc=%errorlevel%"\r\npause\r\nexit /b %rc%\r\n')
            archive.writestr(ZipInfo(command + ".cmd"), script)
        archive.writestr(ZipInfo("status.cmd"), (
            '@echo off\r\nsetlocal DisableDelayedExpansion\r\n'
            '"%~dp0app\\node.exe" -e "if(require(process.argv[1]).version!==require(process.argv[2]).version)process.exit(1)" '
            '"%LOCALAPPDATA%\\GZX-Mail-Store\\package.json" "%~dp0app\\package.json" 2>nul\r\n'
            'if errorlevel 1 (\r\n  echo Missing or different companion. Use the matching setup ZIP.\r\n  pause\r\n  exit /b 1\r\n)\r\n'
            '"%LOCALAPPDATA%\\GZX-Mail-Store\\node.exe" "%LOCALAPPDATA%\\GZX-Mail-Store\\dist\\native.js" --status\r\n'
            'set "rc=%errorlevel%"\r\npause\r\nexit /b %rc%\r\n'))
    print(target.name, sha256(target.read_bytes()).hexdigest())


if __name__ == "__main__":
    build()
