"""Alert on release drift. Never widen manifest permissions or install a build."""
import json
from pathlib import Path
import re
from urllib.request import urlopen

gecko = json.loads((Path(__file__).resolve().parents[1] / "extension/manifest.json").read_text())["browser_specific_settings"]["gecko"]
with urlopen("https://product-details.mozilla.org/1.0/thunderbird_versions.json", timeout=30) as response:
    release = json.load(response)["LATEST_THUNDERBIRD_VERSION"]
if not re.fullmatch(r"\d+(?:\.\d+)+", release):
    raise SystemExit("Unexpected release format")
if (release.split(".")[0] + ".*" != gecko["strict_max_version"] or
        tuple(map(int, release.split("."))) < tuple(map(int, gecko["strict_min_version"].split(".")))):
    raise SystemExit(f"Thunderbird {release} outside declared support. Test XPI and Owl before widening it.")
print("Within declared range:", release, "(runtime compatibility requires a separate smoke test)")
