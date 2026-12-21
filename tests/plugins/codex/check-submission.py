"""Exercise the directory builder and plant faults in the resulting payload."""

import json
import re
import struct
import subprocess
import sys
from pathlib import Path
from tempfile import TemporaryDirectory
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[3]
MANIFEST = ".codex-plugin/plugin.json"
LOGO = "assets/logo.png"
SKILLS = "assess brainstorm commit create-pr explore glyph implement review-pr verify".split()
EXPECTED = {MANIFEST, LOGO, "LICENSE"} | {
    f"skills/ork-{name}/{leaf}" for name in SKILLS for leaf in ("SKILL.md", "agents/openai.yaml")
}
TOKEN = re.compile(
    rb"ctx7sk|sk-[a-z0-9_-]{16,}|gh[pousr]_[a-z0-9]{20,}|github_pat_|AKIA[A-Z0-9]{16}|"
    rb"bearer\s+[a-z0-9._-]{10,}|bearer_token_env_var|BEGIN [A-Z ]*PRIVATE KEY|"
    rb"(?:api[_-]?key|token|password)[\"']?\s*[:=]\s*[\"']?[^\s\"']{8,}", re.I
)


def check(files):
    if files.keys() != EXPECTED:
        raise ValueError("unexpected file set")
    for content in files.values():
        if TOKEN.search(content):
            raise ValueError("token")
    manifest = json.loads(files[MANIFEST])
    if any(key in manifest for key in ("mcpServers", "hooks", "apps")):
        raise ValueError("integration")
    if manifest["skills"] != "./skills/" or manifest["version"] != json.loads((ROOT / "package.json").read_text())["version"]:
        raise ValueError("manifest")
    ui = manifest["interface"]
    subtitle = ui["shortDescription"]
    if len(subtitle) > 30 or subtitle != "Plan, review and verify code":
        raise ValueError("subtitle")
    if ui["logo"] != "./" + LOGO or ui["composerIcon"] != ui["logo"]:
        raise ValueError("icon path")
    png = files[LOGO]
    if png != (ROOT / "docs/site/public/icon-512.png").read_bytes():
        raise ValueError("brand")
    width, height = struct.unpack(">II", png[16:24])
    if not (png.startswith(b"\x89PNG\r\n\x1a\n") and 48 <= width == height <= 4096 and len(png) <= 5 * 1024**2):
        raise ValueError("icon size")
    for path, data in files.items():
        if path.startswith("skills/") and re.search(rb"\$ARGUMENTS|\.claude/|/ork:|Claude Code", data, re.I):
            raise ValueError("host reference")


def exercise(files):
    check(files)
    manifest = json.loads(files[MANIFEST])
    ui = manifest["interface"]

    def changed(**fields):
        return files | {MANIFEST: json.dumps(manifest | fields).encode()}

    faults = [
        ("unexpected file set", files | {"hooks/hooks.json": b"{}"}),
        ("unexpected file set", {k: v for k, v in files.items() if k != LOGO}),
        ("integration", changed(mcpServers="./mcp.json")),
        ("integration", changed(hooks={})),
        ("subtitle", changed(interface=ui | {"shortDescription": "x" * 31})),
        ("icon path", changed(interface=ui | {"composerIcon": "./missing.png"})),
        ("brand", files | {LOGO: b"invalid"}),
        ("token", files | {"LICENSE": b"sk-" + b"x" * 24}),
        ("host reference", files | {"skills/ork-explore/agents/openai.yaml": b"$ARGUMENTS"}),
        ("manifest", changed(skills="./missing/")),
    ]
    for expected, fault in faults:
        try:
            check(fault)
        except ValueError as error:
            if str(error) != expected:
                raise
        else:
            raise SystemExit(f"FAIL: accepted planted fault ({expected})")
    print(f"PASS: {len(files)} files, identical ZIP bytes, {len(faults)} planted faults rejected")


with TemporaryDirectory() as folder:
    first, second = (Path(folder) / name for name in ("first.zip", "second.zip"))
    for output in (first, second):
        subprocess.run([sys.executable, ROOT / "scripts/build-codex-submission.py", output],
                       check=True, stdout=subprocess.DEVNULL)
    if first.read_bytes() != second.read_bytes():
        raise SystemExit("FAIL: ZIP bytes differ")
    with ZipFile(first) as archive:
        if len(archive.namelist()) != len(EXPECTED):
            raise SystemExit("FAIL: unexpected entry count or duplicate")
        exercise({name: archive.read(name) for name in archive.namelist()})
