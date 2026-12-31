#!/usr/bin/env python3
"""PR runs carry only what a PR needs (lean-CI style CI diet, 2026-11-09).

Unit Tests runs node 22 only on pull_request. "Unit Tests (node 22)" is a
required check, so node 22 stays on every event. Node 20 keeps running on
push, merge_group, schedule and dispatch.

Parses the YAML, so a duplicate or misplaced key fails here.
Usage: check-ci-pr-scope.py <repo root>. Exit 0 clean, 1 on any failed check.
"""

import sys
from pathlib import Path

import yaml

root = Path(sys.argv[1])
fails: list[str] = []
passes = 0


def check(cond: bool, msg: str) -> None:
    global passes
    if cond:
        passes += 1
        print(f"  ✓ {msg}")
    else:
        fails.append(msg)
        print(f"✗ {msg}")


def load(name: str) -> dict[object, object]:
    data = yaml.safe_load((root / ".github/workflows" / name).read_text())
    if not isinstance(data, dict):
        raise SystemExit(f"✗ {name} is not a YAML mapping")
    return data


def mapping(v: object) -> dict[str, object]:
    return v if isinstance(v, dict) else {}


# Unit Tests matrix
ci = load("ci.yml")
ut = mapping(mapping(ci.get("jobs")).get("unit-tests"))
check(
    ut.get("name") == "Unit Tests (node ${{ matrix.node-version }})",
    "unit-tests name pattern unchanged",
)
expr = str(mapping(mapping(ut.get("strategy")).get("matrix")).get("node-version"))
check(
    "github.event_name == 'pull_request' && fromJSON('[\"22\"]')" in expr,
    "unit-tests runs node 22 only on pull_request",
)
check(
    '|| fromJSON(\'["20", "22"]\')' in expr, "unit-tests runs node 20 and 22 on every other event"
)

print(f"\n{passes} passed, {len(fails)} failed")
sys.exit(1 if fails else 0)
