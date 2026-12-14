#!/usr/bin/env python3
"""Offline permission diagnostics. Never echo transcript or settings strings."""

import json
import os
from pathlib import Path
import re
import sys


def obj(value):
    return value if isinstance(value, dict) else {}


def settings(flag_file):
    user = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    paths = {
        "userSettings": user / "settings.json",
        "projectSettings": Path(".claude/settings.json"),
        "localSettings": Path(".claude/settings.local.json"),
    }
    if flag_file:
        paths["flagSettings"] = Path(flag_file)
    for scope, path in paths.items():
        try:
            rules = json.loads(path.read_text(encoding="utf8")).get("permissions", {}).get("deny", [])
            if not isinstance(rules, list):
                raise ValueError
        except FileNotFoundError:
            if scope == "flagSettings":
                print("flagSettings: settings unavailable", file=sys.stderr)
                sys.exit(2)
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
    source = decision.get("source")
    reason = decision.get("reasonType")
    code = decision.get("reasonCode")
    code = code if isinstance(code, str) else ""
    if code == "safetyCheck" or reason == "safetyCheck":
        return "safety check"
    is_rule = code.startswith("rule:") or reason == "rule"
    if source == "user_reject":
        # This source also records automatic refusals, including path rules.
        return "deny rule" if is_rule else "unknown"
    if source == "hook" or reason == "hook" or code.startswith("hook:"):
        # Never interpolate free-form transcript fields into a report.
        event = code.removeprefix("hook:")
        if event in ("PreToolUse", "PermissionRequest", "PostToolUse"):
            return f"hook ({event})"
        return "hook"
    if code == "classifier:auto-mode:unavailable":
        return "classifier unavailable"
    if code == "classifier:auto-mode":
        return "auto mode classifier blocked"
    if code.startswith("mode:") or reason == "mode":
        return "permission mode"
    if source == "config" and is_rule:
        return "deny rule"
    kind = record.get("toolDenialKind")
    if kind in ("interrupted", "cancelled"):
        return f"{kind} (not a denial)"
    if kind == "user-rejected":
        return "user said no"
    if kind == "automode-blocked":
        return "auto mode classifier blocked"
    if kind == "automode-unavailable":
        return "classifier unavailable"
    return "unknown"


def command_parts(command):
    """Keep original quoting and offsets within each simple shell segment."""
    yield "whole command", command
    quote = None
    escaped = False
    start = 0
    number = 0
    for i, char in enumerate(command):
        if escaped:
            escaped = False
        elif char == "\\" and quote != "'":
            escaped = True
        elif quote:
            if char == quote:
                quote = None
        elif char in ("'", '"', chr(96)):
            quote = char
        elif char == "#" and (i == 0 or command[i - 1].isspace()):
            break
        elif char in ";&|\n":
            if char == "&" and i and command[i - 1] in "<>":
                continue
            part = command[start:i].strip()
            if part:
                number += 1
                yield f"subcommand {number}", part
            start = i + 1
    else:
        i = len(command)
    if (start or i < len(command)) and command[start:i].strip():
        yield f"subcommand {number + 1}", command[start:i].strip()


def scan(stream, rules, flag_file):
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
            cause = layer(record, decision)
            print(f"line {number}: {cause}")
            if cause.endswith("(not a denial)"):
                continue
            count += 1
            if cause != "deny rule":
                continue
            call = calls.get(str(record.get("tool_use_id", record.get("toolUseID"))), {})
            name = call.get("name", record.get("toolName"))
            command = obj(call.get("input", record.get("toolInput"))).get("command")
            scope = decision.get("ruleSource")
            code = decision.get("reasonCode")
            if scope is None and isinstance(code, str) and code.startswith("rule:"):
                scope = code[5:]
            if scope == "flagSettings" and not flag_file:
                print("  flagSettings: matching glob unavailable without session settings file")
                continue
            found = False
            if name == "Bash" and isinstance(command, str):
                for source, index, pattern in rules:
                    if scope is not None and source != scope:
                        continue
                    for label, part in command_parts(command):
                        spans = fragments(pattern, part)
                        if spans:
                            print(f"  {label}: candidate {source} permissions.deny[{index}] " + " ".join(spans))
                            found = True
            if not found:
                prefix = f"{scope}: " if scope in ("flagSettings", "userSettings", "projectSettings", "localSettings") else ""
                print(f"  {prefix}permission rule, matching glob unknown, settings may have changed")
    print(f"{count} denial(s), {invalid} malformed line(s)")
    return 2 if invalid else 0


def main():
    args = sys.argv[1:]
    flag_file = None
    if "--settings" in args:
        index = args.index("--settings")
        if index + 1 >= len(args):
            print("Missing settings path", file=sys.stderr)
            return 2
        flag_file = args.pop(index + 1)
        args.pop(index)
    rules = list(settings(flag_file))
    if not args:
        for scope, index, pattern in rules:
            if re.search(r"\* *[a-zA-Z]{1,5}(?=[ *]|$)", pattern):
                print(f"WARN {scope} permissions.deny[{index}] may match prose")
        return 0
    if len(args) != 1:
        print("Usage: check-denials.py [transcript.jsonl] [--settings FILE]", file=sys.stderr)
        return 2
    try:
        with Path(args[0]).open("rb") as stream:
            return scan(stream, rules, flag_file)
    except OSError:
        print("Transcript unavailable", file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
