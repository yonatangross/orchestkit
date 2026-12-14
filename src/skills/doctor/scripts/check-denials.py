#!/usr/bin/env python3
"""Offline permission diagnostics. Never echo transcript or settings strings."""

import json
import os
import re
import sys
from dataclasses import dataclass, field
from hashlib import sha256
from pathlib import Path

MAX_BYTES = 4 * 1024 * 1024
MAX_PENDING = 1024
MAX_RETIRED = 65536
PEER_WEIGHT = 128  # Reserve space for row references in the same bounded ledger.
EXCLUDED = ("interrupted", "cancelled")
REJECT, ALLOW = ("reject", "deny"), ("allow", "accept")
KINDS = {"user-rejected": "user said no", "automode-blocked": "auto mode classifier blocked",
         "automode-unavailable": "classifier unavailable"}
FIELDS = ("decision", "source", "reasonType", "reasonCode", "ruleSource")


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
    """Match ordered literal islands without regex backtracking or wildcard output."""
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


def layer(kind, decision):
    source, reason, code = (decision.get(k, "") for k in ("source", "reasonType", "reasonCode"))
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
    return KINDS.get(kind, "unknown")


def command_parts(command):
    """Keep original quoting and offsets within each simple shell segment."""
    yield "whole command", command
    command, marker, remainder = command.partition("<<")
    if marker:
        yield "text after a heredoc", remainder
    quote, escaped = None, False
    start = number = 0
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


def refusal(content):
    texts = (content,)
    if isinstance(content, list):
        texts = (part.get("text") for part in content if obj(part).get("type") == "text")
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


@dataclass(slots=True)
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

    def pending(self):
        # Keep neutral results available for later evidence outside the open call limit.
        return not self.results or bool(self.outcome or self.kind or self.decision.get("decision") in REJECT)

    def merge(self, fact):
        self.line = min(self.line, fact.line)
        self.outcome = max(self.outcome, fact.outcome)  # success > error > absent
        self.kind = max(self.kind, fact.kind, key=lambda k: (k in EXCLUDED, k in KINDS, k))
        for key, value in fact.decision.items():
            self.decision[key] = max(self.decision.get(key, ""), value,
                                     key=lambda v: (v in REJECT, v in ALLOW, v))
        self.refused |= fact.refused
        self.linked |= fact.linked
        self.results += fact.results
        self.linked_results += fact.linked_results
        self.command = max(self.command, fact.command)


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
    if not isinstance(target, str):
        target = None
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


def verdict(entry):
    """Return (count, label). A row fallback cannot duplicate a call verdict."""
    if entry.outcome == "success":
        return 0, ""
    if entry.kind in EXCLUDED:
        return 0, f"{entry.kind} (not a denial)"
    if entry.siblings:
        peers = [(verdict(call), error and call.outcome != "success") for call, error in entry.siblings]
        if any(n for (n, _), _ in peers) or not any(error and not label for (_, label), error in peers):
            return 0, ""
    decision = entry.decision.get("decision")
    if decision in REJECT or (entry.kind and decision not in ALLOW):
        return 1, layer(entry.kind, entry.decision)
    return (1, "unknown") if entry.refused else (0, "")


def report(entries, rules, flag_file):
    count = 0
    for entry in sorted(entries, key=lambda e: e.line):
        n, cause = verdict(entry)
        if not cause:
            continue
        count += n
        # An untargeted batch replay does not invalidate a uniquely paired result.
        linked = entry.linked_results == 1 or (entry.linked and entry.results == 1)
        suffix = " (unattributed)" if n and not linked else ""
        print(f"line {entry.line}: {cause}{suffix}")
        if cause != "deny rule" or not linked:
            continue
        scope = entry.decision.get("ruleSource")
        code = entry.decision.get("reasonCode", "")
        if scope is None and code.startswith("rule:"):
            scope = code[5:]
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
    ledger, retired = {}, {}  # Retired hashes map to final success or None for early eviction.
    success = Entry(0, outcome="success")
    pending = 0
    truncated = False
    size = number = count = invalid = oversized = dropped = 0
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
        siblings, retired_result = [], False
        for key, fact in facts(row, number):
            if key is None:
                if retired_result:
                    continue  # A row fallback could repeat an already reported call.
                fact.siblings = tuple(siblings)
                key = number
            if isinstance(key, str):
                key = sha256(key.encode(errors="surrogatepass")).digest()
            if key in retired:
                if fact.results and retired[key] is success:
                    siblings.append((success, False))
                elif fact.results:
                    retired_result = True
                continue
            if len(retired) >= MAX_RETIRED:
                truncated = True
                break
            if key in ledger:
                entry = ledger[key]
                pending -= entry.pending()
                size -= len(entry.command)
                entry.merge(fact)
            else:
                ledger[key] = entry = fact
            if entry.outcome == "success":
                # Keep the verdict visible to earlier fallbacks referencing this entry.
                entry.command = ""
                del ledger[key]
                if isinstance(key, bytes):
                    retired[key] = success
                siblings.append((success, False))
                continue
            pending += entry.pending()
            size += len(entry.command) + PEER_WEIGHT * len(fact.siblings)
            if fact.results:
                siblings.append((entry, fact.outcome == "error"))
            while pending > MAX_PENDING or size > MAX_BYTES or len(ledger) > MAX_RETIRED:
                candidates = (k for k, e in ledger.items() if pending <= MAX_PENDING or e.pending())
                oldest = min(candidates, key=lambda k: ledger[k].line)
                entry = ledger.pop(oldest)
                pending -= entry.pending()
                count += report([entry], rules, flag_file)
                dropped += 1
                size -= len(entry.command) + PEER_WEIGHT * len(entry.siblings)
                entry.command = ""
                if isinstance(oldest, bytes):
                    retired[oldest] = None
                    if len(retired) >= MAX_RETIRED:
                        break
        if truncated:
            print("Call ID limit reached, remaining lines unread", file=sys.stderr)
            break
    count += report(ledger.values(), rules, flag_file)
    print(f"{count} denial(s), {invalid} malformed line(s), {oversized} oversized line(s), {dropped} dropped call(s)")
    return 2 if invalid or oversized or dropped or truncated else 0


def main():
    args, flag_file = sys.argv[1:], None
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
