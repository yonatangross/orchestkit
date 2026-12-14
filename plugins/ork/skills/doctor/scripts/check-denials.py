#!/usr/bin/env python3
"""Offline permission diagnostics. Never echo transcript or settings strings."""

import json
import os
from pathlib import Path
import re
import sys


def obj(value):
    return value if isinstance(value, dict) else {}


def settings():
    user = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    paths = {
        "userSettings": user / "settings.json",
        "projectSettings": Path(".claude/settings.json"),
        "localSettings": Path(".claude/settings.local.json"),
    }
    for scope, path in paths.items():
        try:
            rules = json.loads(path.read_text(encoding="utf8")).get("permissions", {}).get("deny", [])
            if not isinstance(rules, list):
                raise ValueError
        except FileNotFoundError:
            continue
        except (OSError, ValueError, AttributeError, RecursionError):
            print(f"{scope}: settings unavailable", file=sys.stderr)
            sys.exit(2)
        for index, rule in enumerate(rules):
            if isinstance(rule, str) and rule.startswith("Bash(") and rule.endswith(")"):
                yield scope, index, rule[5:-1]


def fragments(pattern, command):
    """Match ordered literal islands without regex backtracking or wildcard output."""
    if not pattern or "\\*" in pattern:
        return []
    if pattern.endswith(":*"):
        prefix = pattern[:-2]
        if command != prefix and not command.startswith(prefix + " "):
            return []
        pattern = prefix + "*"
    parts = pattern.split("*")
    spans = []
    cursor = 0
    for i, part in enumerate(parts):
        if not part:
            continue
        start = command.find(part, cursor)
        if i == len(parts) - 1 and command.endswith(part):
            start = len(command) - len(part)
        if start < cursor or (i == 0 and start != 0):
            return []
        cursor = start + len(part)
        if i == len(parts) - 1 and cursor != len(command):
            return []
        # Even a literal in a rule can be a secret. Identify it by position.
        spans.append(f"literal[{i}]=>command[{start}:{cursor}]")
    return spans


def layer(record, decision):
    kind = record.get("toolDenialKind")
    if kind == "permission-rule":
        return "deny rule"
    if kind in ("classifier", "auto-mode-classifier", "hook"):
        return "hook" if kind == "hook" else "classifier"
    if kind is None:
        source = decision.get("source")
        if source in ("classifier", "hook"):
            return source
        if source == "config" and str(decision.get("reasonCode")).startswith("rule:"):
            return "deny rule"
    return "unknown"


def scan(stream, rules):
    calls = {}
    count = 0
    invalid = 0
    for number, line in enumerate(stream, 1):
        try:
            row = obj(json.loads(line))
        except (ValueError, RecursionError):
            invalid += 1
            continue
        content = obj(row.get("message")).get("content")
        blocks = [obj(b) for b in content] if isinstance(content, list) else []
        results = []
        for block in blocks:
            if block.get("type") == "tool_use" and isinstance(block.get("id"), str):
                calls[block["id"]] = block
            if block.get("type") == "tool_result":
                results.append(block)
        for block in results or [{}]:
            record = {**row, **obj(row.get("toolUseResult")), **block}
            decision = obj(record.get("permissionDecision"))
            if decision.get("decision") in ("allow", "accept"):
                continue
            denied = re.search(r"Permission to use .+ has been denied", str(block.get("content", "")), re.S)
            if not (record.get("toolDenialKind") or decision.get("decision") in ("reject", "deny")
                    or (block.get("is_error") and denied)):
                continue
            count += 1
            cause = layer(record, decision)
            print(f"line {number}: {cause}")
            if cause != "deny rule":
                continue
            call = calls.get(str(record.get("tool_use_id", record.get("toolUseID"))), {})
            name = call.get("name", record.get("toolName"))
            command = obj(call.get("input", record.get("toolInput"))).get("command")
            scope = decision.get("ruleSource")
            code = decision.get("reasonCode")
            if scope is None and isinstance(code, str) and code.startswith("rule:"):
                scope = code[5:]
            found = False
            if name == "Bash" and isinstance(command, str):
                for source, index, pattern in rules:
                    if scope is not None and source != scope:
                        continue
                    spans = fragments(pattern, command)
                    if spans:
                        print(f"  candidate {source} permissions.deny[{index}] " + " ".join(spans))
                        found = True
            if not found:
                print("  matching glob unknown")
    print(f"{count} denial(s), {invalid} malformed line(s)")
    return 2 if invalid else 0


def main():
    rules = list(settings())
    if len(sys.argv) == 1:
        for scope, index, pattern in rules:
            if re.search(r"\* *[a-zA-Z]{1,5}(?=[ *]|$)", pattern):
                print(f"WARN {scope} permissions.deny[{index}] may match prose")
        return 0
    if len(sys.argv) != 2:
        print("Usage: check-denials.py [transcript.jsonl]", file=sys.stderr)
        return 2
    try:
        with Path(sys.argv[1]).open("rb") as stream:
            return scan(stream, rules)
    except OSError:
        print("Transcript unavailable", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
