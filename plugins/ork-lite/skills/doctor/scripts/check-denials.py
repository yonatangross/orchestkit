#!/usr/bin/env python3
"""Offline permission diagnostics. Never echo transcript or settings strings."""

import json
import os
import re
import sys
from dataclasses import dataclass, field
from pathlib import Path

MAX_BYTES = 4 * 1024 * 1024
MAX_TEXT = 64 * 1024 * 1024
EXCLUDED = ("interrupted", "cancelled")
REJECT, ALLOW = ("reject", "deny"), ("allow", "accept")
KINDS = {"user-rejected": "user said no", "automode-blocked": "auto mode classifier blocked",
         "automode-unavailable": "classifier unavailable"}
FIELDS = ("decision", "source", "reasonType", "reasonCode", "ruleSource")


def obj(value):
    return value if isinstance(value, dict) else {}


def byte_len(value):
    return len(value.encode(errors="surrogatepass")) if isinstance(value, str) else 0


def settings(flag_file):
    user = Path(os.environ.get("CLAUDE_CONFIG_DIR") or Path.home() / ".claude")
    paths = {"userSettings": user / "settings.json", "projectSettings": Path(".claude/settings.json"),
             "localSettings": Path(".claude/settings.local.json")}
    if flag_file:
        paths["flagSettings"] = Path(flag_file)
    for scope, path in paths.items():
        try:
            with path.open("rb") as stream:
                data = stream.read(MAX_BYTES + 1)
            if len(data) > MAX_BYTES:
                raise ValueError
            rules = json.loads(data).get("permissions", {}).get("deny", [])
            if not isinstance(rules, list):
                raise ValueError
        except (OSError, ValueError, AttributeError, RecursionError) as exc:
            if isinstance(exc, FileNotFoundError) and scope != "flagSettings":
                continue
            print(f"{scope}: settings unavailable", file=sys.stderr)
            sys.exit(2)
        for index, rule in enumerate(rules):
            if isinstance(rule, str) and rule.startswith("Bash(") and rule.endswith(")"):
                yield scope, index, rule[5:-1]


def fragments(pattern, command):
    if not pattern or "\\*" in pattern:
        return []
    if pattern.endswith(":*") or (pattern.endswith(" *") and pattern.count("*") == 1):
        prefix = pattern[:-2]
        if command != prefix and not command.startswith(prefix + " "):
            return []
        pattern = prefix + "*"
    parts, spans, cursor = pattern.split("*"), [], 0
    for i, part in enumerate(parts):
        if not part:
            continue
        last = i == len(parts) - 1
        start = len(command) - len(part) if last and command.endswith(part) else command.find(part, cursor)
        if start < cursor or (i == 0 and start != 0):
            return []
        cursor = start + len(part)
        if last and cursor != len(command):
            return []
        spans.append(f"literal[{i}]=>command[{start}:{cursor}]")
    return spans


def layer(kind, decision):
    source, reason, code = (decision.get(k, "") for k in ("source", "reasonType", "reasonCode"))
    if code == "safetyCheck" or reason == "safetyCheck":
        return "safety check"
    is_rule = code.startswith("rule:") or reason == "rule"
    if source == "user_reject":
        return "deny rule" if is_rule else "unknown"
    if source == "hook" or reason == "hook" or code.startswith("hook:"):
        event = code.removeprefix("hook:")
        return f"hook ({event})" if event in ("PreToolUse", "PermissionRequest", "PostToolUse") else "hook"
    if code in ("classifier:auto-mode", "classifier:auto-mode:unavailable"):
        return "classifier unavailable" if code.endswith(":unavailable") else "auto mode classifier blocked"
    if code.startswith("mode:") or reason == "mode":
        return "permission mode"
    return "deny rule" if source == "config" and is_rule else KINDS.get(kind, "unknown")


def command_parts(command):
    yield "whole command", command
    command, marker, remainder = command.partition("<<")
    if marker:
        yield "text after a heredoc", remainder
    quote, escaped, start, number = None, False, 0, 0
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
            if part := command[start:i].strip():
                number += 1
                yield f"subcommand {number}", part
            start = i + 1
    else:
        i = len(command)
    if (start or i < len(command)) and command[start:i].strip():
        yield f"subcommand {number + 1}", command[start:i].strip()


def refusal(content):
    texts = (p.get("text") for p in content if obj(p).get("type") == "text") if isinstance(content, list) else (content,)
    sample = bytearray()
    for text in texts:
        remaining = 4096 - len(sample)
        if not remaining:
            break
        if isinstance(text, str):
            sample.extend(text[:remaining].encode("utf8", errors="replace")[:remaining])
    prefix = b"Permission to use "
    start = sample.find(prefix)
    return start >= 0 and sample.find(b" has been denied", start + len(prefix)) >= 0


@dataclass
class Entry:
    line: int
    outcome: str = ""
    kind: str = ""
    decision: dict = field(default_factory=dict)
    refused: bool = False
    command: str = ""
    results: int = 0
    linked: bool = False
    linked_results: int = 0
    siblings: tuple = ()

    def text_bytes(self):
        return sum(byte_len(s) for s in (self.command, self.kind, *self.decision.values()))

    def merge(self, fact):
        self.line = min(self.line, fact.line)
        self.outcome = max(self.outcome, fact.outcome)  # success > error > absent
        self.kind = max(self.kind, fact.kind, key=lambda k: (k in EXCLUDED, k in KINDS, k))
        self.decision = max(self, fact, key=Entry.decision_rank).decision
        self.refused |= fact.refused
        self.linked |= fact.linked
        self.results += fact.results
        self.linked_results += fact.linked_results
        self.command = max(self.command, fact.command)

    def decision_rank(self):
        action = self.decision.get("decision")
        return action in REJECT, action in ALLOW, len(self.decision), tuple(self.decision.items())


def facts(row, line):
    content = obj(row.get("message")).get("content")
    results = []
    for block in content if isinstance(content, list) else ():
        if obj(block).get("type") == "tool_use" and block.get("name") == "Bash":
            command = obj(block.get("input")).get("command")
            if isinstance(command, str) and isinstance(block.get("id"), str):
                yield block["id"], Entry(sys.maxsize, command=command)
        elif obj(block).get("type") == "tool_result":
            results.append(block)
    meta = {**row, **obj(row.get("toolUseResult"))}
    target = meta.get("toolUseID")
    target = target if isinstance(target, str) else None
    if target is None and len(results) == 1:
        value = results[0].get("tool_use_id")
        target = value if isinstance(value, str) else (line, 0)
    for index, block in enumerate([*results, meta]):
        is_result = index < len(results)
        key = block.get("tool_use_id") if is_result else target
        if is_result and not isinstance(key, str):
            key = target if len(results) == 1 else (line, index)
        error = block.get("is_error") if is_result else None
        outcome = "error" if error is True else "success" if error is False else ""
        decision = obj(block.get("permissionDecision"))
        fields = {k: str(decision[k])[:80] for k in FIELDS if decision.get(k) is not None}
        kind = str(block.get("toolDenialKind") or "")[:80]
        command = obj(block.get("toolInput")).get("command") if block.get("toolName") == "Bash" else ""
        if is_result or kind or fields:
            linked = isinstance(key, str) and key == target
            yield key, Entry(line, outcome, kind, fields, error is True and refusal(block.get("content")),
                             command if isinstance(command, str) else "", int(is_result), linked, int(is_result and linked))


def verdict(entry, calls=None):
    if entry.outcome == "success":
        return 0, ""
    if entry.kind in EXCLUDED:
        return 0, f"{entry.kind} (not a denial)"
    if entry.siblings:
        peers = [(verdict(calls[k]), error and calls[k].outcome != "success") for k, error in entry.siblings]
        if any(n for (n, _), _ in peers) or not any(error and not label for (_, label), error in peers):
            return 0, ""
    decision = entry.decision.get("decision")
    if decision in REJECT or (entry.kind and decision not in ALLOW):
        return 1, layer(entry.kind, entry.decision)
    return (1, "unknown") if entry.refused else (0, "")


def report(calls, rules, flag_file):
    count = 0
    for entry in sorted((e for e in calls.values() if e.outcome != "success"), key=lambda e: e.line):
        n, cause = verdict(entry, calls)
        if not cause:
            continue
        count += n
        # An untargeted batch replay does not invalidate a uniquely paired result.
        linked = entry.linked_results == 1 or (entry.linked and entry.results == 1)
        suffix = " (unattributed)" if n and not linked else ""
        print(f"line {entry.line}: {cause}{suffix}")
        if cause != "deny rule" or not linked:
            continue
        code = entry.decision.get("reasonCode", "")
        scope = entry.decision.get("ruleSource", code[5:] if code.startswith("rule:") else None)
        if scope == "flagSettings" and not flag_file:
            print("  flagSettings: matching glob unavailable without session settings file")
            continue
        found = False
        for source, index, pattern in rules:
            if scope is None or scope == source:
                for label, part in command_parts(entry.command):
                    if spans := fragments(pattern, part):
                        print(f"  {label}: candidate {source} permissions.deny[{index}] " + " ".join(spans))
                        found = True
        if not found:
            prefix = f"{scope}: " if scope in ("flagSettings", "userSettings", "projectSettings", "localSettings") else ""
            print(f"  {prefix}permission rule, matching glob unknown, settings may have changed")
    return count


def scan(stream, rules, flag_file):
    calls, success = {}, Entry(0, outcome="success")
    size = number = invalid = oversized = 0
    while line := stream.readline(MAX_BYTES + 1):
        number += 1
        if len(line) > MAX_BYTES:
            oversized += 1
            while line and not line.endswith(b"\n"):
                line = stream.readline(MAX_BYTES + 1)
            continue
        try:
            row = obj(json.loads(line))
        except (ValueError, RecursionError):
            invalid += 1
            continue
        siblings = []
        for key, fact in facts(row, number):
            if key is None:
                key, fact.siblings = number, tuple(siblings)
            entry = calls.get(key)
            if fact.results:
                siblings.append((key, fact.outcome == "error"))
            if entry is success:
                continue
            if entry is None:
                size += byte_len(key) + sum(byte_len(k) for k, _ in fact.siblings)
            else:
                size -= entry.text_bytes()
                entry.merge(fact)
            calls[key] = success if fact.outcome == "success" else entry or fact
            size += calls[key].text_bytes()
            if size > MAX_TEXT:
                print("scan incomplete: too much to track", file=sys.stderr)
                return 2
    count = report(calls, rules, flag_file)
    print(f"{count} denial(s), {invalid} malformed line(s), {oversized} oversized line(s)")
    return 2 if invalid or oversized else 0


def main():
    args, flag_file = sys.argv[1:], None
    if "--settings" in args[:-1]:
        index = args.index("--settings")
        flag_file = args[index + 1]
        del args[index : index + 2]
    rules = list(settings(flag_file))
    if not args:
        for scope, index, pattern in rules:
            if re.search(r"\* *[a-zA-Z]{1,5}(?=[ *]|$)", pattern):
                print(f"WARN {scope} permissions.deny[{index}] may match prose")
        return 0
    if len(args) != 1 or "--settings" in args:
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
