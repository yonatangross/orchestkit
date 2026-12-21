"""Build the skills-only directory ZIP from source. Pass the output path as argument."""

import argparse
import hashlib
import json
from pathlib import Path
from zipfile import ZipFile, ZipInfo

ROOT = Path(__file__).resolve().parents[1]
SOURCE = ROOT / "src/codex/ork-codex"
MANIFEST = ".codex-plugin/plugin.json"
LEAVES = ("SKILL.md", "agents/openai.yaml")


def check_skill_files(folder: Path) -> None:
    """Stop when a skill holds a file the package would silently leave out."""
    found = {p.relative_to(folder).as_posix() for p in folder.rglob("*") if not p.is_dir()}
    if found != set(LEAVES):
        raise SystemExit(f"{folder.name}: files differ from the package list: {sorted(found ^ set(LEAVES))}")


def build(output: Path) -> None:
    package = json.loads((SOURCE / MANIFEST).read_text())
    # Select fields explicitly so new full-install integrations stay out.
    listing = {key: package[key] for key in (
        "name", "description", "author", "homepage", "repository", "license",
        "keywords", "skills", "interface",
    )}
    listing["version"] = json.loads((ROOT / "package.json").read_text())["version"]
    files = {
        MANIFEST: (json.dumps(listing, indent=2) + "\n").encode(),
        "LICENSE": (ROOT / "LICENSE").read_bytes(),
        "assets/logo.png": (SOURCE / "assets/logo.png").read_bytes(),
    }
    catalog = json.loads((ROOT / "manifests/codex/ork-codex.json").read_text())
    for skill in catalog["skills"]:
        check_skill_files(SOURCE / "skills" / skill)
        for leaf in LEAVES:
            path = f"skills/{skill}/{leaf}"
            files[path] = (SOURCE / path).read_bytes()

    # Stored entries avoid compressor version drift. ZipInfo fixes the timestamp.
    with ZipFile(output, "w") as archive:
        for name, data in sorted(files.items()):
            entry = ZipInfo(name)
            entry.create_system = 3
            entry.external_attr = 0o100644 << 16
            archive.writestr(entry, data)
            print(name)
    print(hashlib.sha256(output.read_bytes()).hexdigest(), output.name)


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("output", type=Path)
    build(parser.parse_args().output)
