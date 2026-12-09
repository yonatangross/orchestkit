"""Make src/skills/assess/scripts/decision importable from these tests."""

import sys
from pathlib import Path

SCRIPTS_DIR = (
    Path(__file__).resolve().parents[3] / "src" / "skills" / "assess" / "scripts" / "decision"
)
sys.path.insert(0, str(SCRIPTS_DIR))
