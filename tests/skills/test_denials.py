"""Run with uv run --no-project python tests/skills/test_denials.py."""

import ast
import io
import json
import os
import runpy
import subprocess
import sys
import tempfile
import unittest
from contextlib import redirect_stderr, redirect_stdout
from itertools import product
from pathlib import Path

SCRIPT = Path(__file__).resolve().parents[2] / "src/skills/doctor/scripts/check-denials.py"
RULE = {
    "toolDenialKind": "permission-rule",
    "permissionDecision": {"decision": "reject", "source": "config",
                           "reasonType": "subcommandResults", "ruleSource": "userSettings",
                           "reasonCode": "rule:userSettings"},
}


class Denials(unittest.TestCase):
    def setUp(self):
        tmp = tempfile.TemporaryDirectory()
        self.addCleanup(tmp.cleanup)
        self.root = Path(tmp.name)
        self.user = self.root / "user"
        self.user.mkdir()
        self.configure(["Bash(*tool* send t*)", "Bash(deploy:*)", "Bash(*PrivateCanary*)"])
        project = self.root / ".claude"
        project.mkdir()
        (project / "settings.json").write_text('{"permissions":{"deny":["Bash(*tool*)"]}}')

    def configure(self, deny):
        (self.user / "settings.json").write_text(json.dumps({"permissions": {"deny": deny}}))

    def run_check(self, *args, status=0, stderr=""):
        result = subprocess.run([sys.executable, SCRIPT, *args], cwd=self.root,
                                env={**os.environ, "CLAUDE_CONFIG_DIR": str(self.user)},
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, status)
        self.assertIn(stderr, result.stderr)
        for private in ("PrivateCanary", "Bash(", "deploy", "send t", "exact text", "FlagCanary"):
            self.assertNotIn(private, result.stdout + result.stderr)
        return result.stdout

    def session(self, evidence, command="tool 'please send the exact text' PrivateCanary", *options):
        use = {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": command}}
        result = {"type": "tool_result", "tool_use_id": "a", "is_error": True,
                  "content": "Permission to use Bash with command PrivateCanary has been denied."}
        if evidence.get("toolDenialKind") == "user-rejected":
            result["content"] = "The user doesn't want to proceed."
        rows = [{"type": "assistant", "message": {"content": [use, dict(use, id="b", input={})]}},
                {"type": "user", "message": {"content": [result]}, **evidence}]
        (self.root / "session").write_text("".join(json.dumps(row) + "\n" for row in rows))
        return self.run_check("session", *options)

    def test_prose_and_scope(self):
        out = self.session(RULE)
        self.assertIn("line 2: deny rule", out)
        self.assertIn("userSettings permissions.deny[0] literal[1]=>command[0:4] literal[2]=>command[12:19]", out)
        self.assertNotIn("projectSettings", out)
        self.assertNotIn("exact text", out)
        self.assertNotIn("deny[0]", self.session(RULE, "tool 'please reply'"))

    def test_command_boundary(self):
        self.assertIn("deny[1] literal[0]=>command[0:6]", self.session(RULE, "deploy production"))
        self.assertIn("matching glob unknown", self.session(RULE, "deployment"))
        self.assertIn("matching glob unknown", self.session(RULE, "echo deploy production"))

    def test_modern_prefix(self):
        self.configure(["Bash(ls *)", "Bash(git log *)", "Bash(*show *)"])
        for index, prefix in enumerate(("ls", "git log")):
            with self.subTest(prefix=prefix):
                for suffix in ("", " ."):
                    self.assertIn(f"deny[{index}]", self.session(RULE, prefix + suffix))
        for command in ("lsof", "git logging", "git show"):
            self.assertIn("matching glob unknown", self.session(RULE, command))
        self.assertIn("deny[2]", self.session(RULE, "git show example"))

    def batch(self, results, evidence, extra=()):
        calls = [{"type": "tool_use", "id": key, "name": "Bash", "input": {"command": cmd}}
                 for key, cmd in (("a", "deploy staging"), ("b", "tool send text"))]
        rows = [{"message": {"content": calls}}, {"message": {"content": results}, **evidence}, *extra]
        (self.root / "session").write_text("".join(json.dumps(row) + "\n" for row in rows))
        return self.run_check("session")

    def test_mixed_results(self):
        ok = {"type": "tool_result", "tool_use_id": "a", "is_error": False}
        error = dict(ok, tool_use_id="b", is_error=True)
        for first in (ok, dict(ok, is_error=True)):
            with self.subTest(first_error=first["is_error"]):
                out = self.batch([first, error], dict(RULE, toolUseID="b"))
                self.assertIn("1 denial(s)", out)
                self.assertIn("deny[0]", out)
                self.assertNotIn("deny[1]", out)
        for evidence in (RULE, dict(RULE, toolUseID="missing")):
            with self.subTest(evidence=evidence):
                out = self.batch([ok, error], evidence)
                self.assertIn("1 denial(s)", out)
                self.assertIn("unattributed", out)
                self.assertNotIn("candidate", out)

    def test_independent_refusals(self):
        error = {"type": "tool_result", "is_error": True}
        rejects = [dict(error, tool_use_id=key, permissionDecision={"decision": "reject"})
                   for key in ("a", "b")]
        texts = [dict(error, tool_use_id=key, content="Permission to use Bash has been denied")
                 for key in ("a", "b")]
        allow = {"permissionDecision": {"decision": "allow"}}
        for results in (rejects, texts, [rejects[0], texts[1]]):
            for row in (allow, RULE, {}):
                with self.subTest(row=row, results=results):
                    out = self.batch(results, row)
                    self.assertIn("2 denial(s)", out)
                    self.assertEqual(out.count("unknown (unattributed)"), 2)
                    self.assertNotIn("candidate", out)
        self.assertIn("1 denial(s)", self.batch(texts[:1], allow))
        self.assertIn("1 denial(s)", self.batch([dict(error, is_error=False), rejects[1]], allow))
        self.assertIn("0 denial(s)", self.batch([dict(rejects[0], is_error=False)], RULE))

    def test_standalone_decision(self):
        for record in (RULE, dict(RULE, toolUseID="a")):
            with self.subTest(record=record):
                out = self.batch([], record)
                self.assertIn("1 denial(s)", out)
                self.assertIn("deny rule (unattributed)", out)
                self.assertNotIn("candidate", out)
        self.assertIn("0 denial(s)", self.batch([], {"permissionDecision": {"decision": "allow"}}))

    def test_structured_refusal_window(self):
        text = "Permission to use Bash has been denied"
        result = {"type": "tool_result", "tool_use_id": "a", "is_error": True}
        for parts, count in [([text], 1), (["PrivateCanary", text[:10], text[10:]], 1),
                             (["x" * (4096 - len(text)), text], 1),
                             (["x" * (4097 - len(text)), text], 0),
                             (["é" * 1024, "x" * 2048, text], 0), (["ordinary error"], 0)]:
            with self.subTest(lengths=[len(part) for part in parts]):
                blocks = [{"type": "image", "text": text}, {"type": "text", "text": None}]
                blocks.extend({"type": "text", "text": part} for part in parts)
                out = self.batch([dict(result, content=blocks)], {})
                self.assertIn(f"{count} denial(s)", out)
                if count:
                    self.assertIn("line 2: unknown", out)

    def test_ignore_success_and_forget_completed_calls(self):
        result = {"type": "tool_result", "tool_use_id": "a", "is_error": False,
                  "content": "Permission to use " * 3000}
        self.assertIn("0 denial(s)", self.batch([result], RULE))
        for error in (True, False):
            with self.subTest(error=error):
                later = {"message": {"content": [dict(result, is_error=True)]}, **RULE}
                out = self.batch([dict(result, is_error=error)], {}, [later])
                self.assertIn(f"{int(error)} denial(s)", out)
                self.assertNotIn("candidate", out)
        later["message"]["content"][0]["tool_use_id"] = "b"
        self.assertIn("1 denial(s)", self.batch([result], {}, [later]))

    def transcript(self, rows, status=0):
        (self.root / "session").write_text("".join(json.dumps(row) + "\n" for row in rows))
        return self.run_check("session", status=status)

    def test_one_call_split(self):
        use = {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": "deploy staging"}}
        metadata = dict(RULE, toolUseID="a")
        error = {"type": "tool_result", "tool_use_id": "a", "is_error": True,
                 "content": "Permission to use Bash has been denied"}
        result = {"message": {"content": [error]}}
        for rows in ([metadata, result], [result, metadata], [{**metadata, **result}]):
            with self.subTest(rows=rows):
                out = self.transcript([{"message": {"content": [use]}}, *rows])
                self.assertIn("line 2: deny rule", out)
                self.assertIn("1 denial(s)", out)
                self.assertIn("candidate userSettings permissions.deny[1]", out)
        distinct = dict(metadata, toolUseID="b")
        self.assertIn("2 denial(s)", self.transcript([metadata, result, distinct]))

    def test_exclusions_before_text(self):
        for kind, decision, reverse in product(("interrupted", "cancelled"), ("allow", "accept"), (False, True)):
            with self.subTest(kind=kind, decision=decision, reverse=reverse):
                result = {"type": "tool_result", "tool_use_id": "a", "is_error": True,
                          "toolDenialKind": kind, "content": "Permission to use Bash has been denied"}
                rows = [{"toolUseID": "a", "permissionDecision": {"decision": decision}},
                        {"message": {"content": [result]}}]
                out = self.transcript(rows[::-1] if reverse else rows)
                self.assertIn(f"{kind} (not a denial)", out)
                self.assertIn("0 denial(s)", out)
                out = self.batch([result], rows[0])
                self.assertIn(f"{kind} (not a denial)", out)
                self.assertIn("0 denial(s)", out)

    def test_row_cap(self):
        for kind, error, reverse in product(("interrupted", "cancelled"), (False, True), (False, True)):
            with self.subTest(kind=kind, error=error, reverse=reverse):
                first = {"type": "tool_result", "tool_use_id": "a", "is_error": True}
                other = dict(first, tool_use_id="b", is_error=error)
                rows = [dict(RULE, message={"content": [first, other]}),
                        {"toolUseID": "a", "toolDenialKind": kind}]
                out = self.transcript(rows[::-1] if reverse else rows)
                self.assertIn(f"{int(error)} denial(s)", out)
                self.assertEqual(out.count("unattributed"), int(error))
                pair = [dict(first, toolDenialKind=kind), other]
                out = self.batch(pair[::-1] if reverse else pair, RULE)
                self.assertIn(f"{int(error)} denial(s)", out)
        self.assertIn("1 denial(s)", self.batch([first, dict(other, is_error=True)], RULE))
        denied = dict(first, **RULE)
        self.assertIn("1 denial(s)", self.batch([denied, dict(other, is_error=True)], RULE))

    def test_long_session(self):
        def rows(reverse):
            for i in range(5003):
                denied = i in (0, 2501, 5002)
                use = {"type": "tool_use", "id": str(i), "name": "Bash", "input": {"command": "deploy staging"}}
                yield {"message": {"content": [use]}}
                result = {"type": "tool_result", "tool_use_id": str(i), "is_error": denied}
                decision = dict(RULE, toolUseID=str(i))
                if denied and not reverse:
                    yield decision
                yield {"message": {"content": [result]}}
                if denied and reverse:
                    yield decision

        for reverse in (False, True):
            with self.subTest(reverse=reverse):
                out = self.transcript(rows(reverse))
                self.assertIn("3 denial(s)", out)
                self.assertNotIn("unattributed", out)
                self.assertEqual(out.count("candidate userSettings permissions.deny[1]"), 3)

    def test_successful_siblings(self):
        success = {"type": "tool_result", "tool_use_id": "a", "is_error": False}
        success_row = {"message": {"content": [success]}}
        for error, reverse in product((True, False), repeat=2):
            sibling = dict(success, tool_use_id="b", is_error=error)
            row = dict(RULE, message={"content": [dict(success, is_error=True), sibling]})
            out = self.transcript([row, success_row] if reverse else [success_row, row])
            self.assertIn(f"{int(error)} denial(s)", out)
            self.assertEqual(out.count("unattributed"), int(error))

    def test_results_without_error_flag(self):
        rows = [{"message": {"content": [{"type": "tool_result", "tool_use_id": str(i)}]},
                 "permissionDecision": {"decision": "allow"} if i % 2 else {}}
                for i in range(3000)]
        decision = dict(RULE, toolUseID="0")
        for layout in ([decision, *rows], [*rows, decision]):
            out = self.transcript(layout)
            self.assertIn("1 denial(s)", out)
            self.assertNotIn("unattributed", out)

    def test_replayed_refusal(self):
        refusal = {"type": "tool_result", "tool_use_id": "a", "is_error": True,
                   "content": "Permission to use Bash has been denied"}
        paired = dict(RULE, toolUseID="a", message={"content": [refusal]})
        batch = {"message": {"content": [refusal, dict(refusal, tool_use_id="b", is_error=False)]}}
        for rows in ([paired, batch], [batch, paired]):
            out = self.transcript(rows)
            self.assertIn("1 denial(s)", out)
            self.assertIn("deny rule", out)
            self.assertNotIn("unattributed", out)
        self.assertIn("1 denial(s)", self.transcript([paired, paired]))

    def test_success_precedes_cancellation(self):
        module = runpy.run_path(str(SCRIPT))
        entry = module["Entry"](1, outcome="success", kind="cancelled")
        self.assertEqual(module["verdict"](entry), (0, ""))

    def test_reject_keeps_its_cause(self):
        allow = {"toolUseID": "a", "permissionDecision": {"decision": "allow", "source": "hook",
                                                          "reasonType": "hook", "reasonCode": "hook:PreToolUse"}}
        reject = dict(RULE, toolUseID="a")
        for rows in ([allow, reject], [reject, allow]):
            out = self.transcript(rows)
            self.assertIn("line 1: deny rule", out)
            self.assertNotIn("hook", out)

    def test_anonymous_success(self):
        self.assertIn("0 denial(s)", self.batch([{"type": "tool_result", "is_error": False}], RULE))

    def test_text_budget(self):
        scan = runpy.run_path(str(SCRIPT))["scan"]
        self.assertEqual(scan.__globals__["MAX_TEXT"], 64 * 1024 * 1024)
        scan.__globals__["MAX_TEXT"] = 10
        use = {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": "ééé"}}
        success = {"type": "tool_result", "tool_use_id": "a", "is_error": False}
        first = {"toolDenialKind": "no"}
        for blocks, expected in [([use], 0), ([use, dict(use, id="b")], 2),
                                 ([use, success, dict(use, id="b")], 0)]:
            rows = [first, *({"message": {"content": [block]}} for block in blocks)]
            stream = io.BytesIO(b"".join(json.dumps(row).encode() + b"\n" for row in rows))
            with redirect_stdout(io.StringIO()) as out, redirect_stderr(io.StringIO()) as err:
                self.assertEqual(scan(stream, [], None), expected)
            if expected:
                self.assertEqual(out.getvalue(), "")
                self.assertEqual(err.getvalue().strip(), "scan incomplete: too much to track")
            else:
                self.assertIn("1 denial(s)", out.getvalue())

    def test_late_verdict_in_line_order(self):
        first = {"type": "tool_result", "tool_use_id": "a", "is_error": True}
        errors = [dict(first, tool_use_id=str(i)) for i in range(1025)]
        rows = [{"message": {"content": [first]}}, dict(RULE, toolUseID="b"),
                {"message": {"content": errors}}, dict(RULE, toolUseID="a")]
        out = self.transcript(rows)
        self.assertIn("2 denial(s)", out)
        self.assertLess(out.index("line 1:"), out.index("line 2:"))

    def test_exhaustive_verdict(self):
        scan = runpy.run_path(str(SCRIPT))["scan"]
        # Columns: no decision, allow, accept, reject, deny. T means error text decides.
        expected = {
            None:              ("T", "T", "T", "D", "D"),
            "permission-rule": ("D", "T", "T", "D", "D"),
            "interrupted":     ("X", "X", "X", "X", "X"),
            "cancelled":       ("X", "X", "X", "X", "X"),
        }
        decisions = (None, "allow", "accept", "reject", "deny")
        for outcome, kind, decision, text in product((None, True, False), expected, decisions, (False, True)):
            meta = {"toolUseID": "a"}
            if kind:
                meta["toolDenialKind"] = kind
            if decision:
                meta["permissionDecision"] = {"decision": decision}
            block = {"type": "tool_result", "tool_use_id": "a", "is_error": outcome,
                     "content": "Permission to use Bash has been denied" if text else ""}
            result = {"message": {"content": [block]}}
            layouts = [[{**result, **meta}], [meta, result], [result, meta]]
            for error in (True, False):
                sibling = {"type": "tool_result", "tool_use_id": "b", "is_error": error}
                layouts.append([dict(meta, message={"content": [sibling, block]})])
            mark = "-" if outcome is False else expected[kind][decisions.index(decision)]
            count = int(mark == "D" or (mark == "T" and outcome is True and text))
            for layout, rows in enumerate(layouts):
                with self.subTest(outcome=outcome, kind=kind, decision=decision, text=text, layout=layout):
                    stream = io.BytesIO(b"".join(json.dumps(row).encode() + b"\n" for row in rows))
                    with redirect_stdout(io.StringIO()) as output:
                        self.assertEqual(scan(stream, [], None), 0)
                    self.assertIn(f"{count} denial(s)", output.getvalue())
                    self.assertEqual(output.getvalue().count("(not a denial)"), int(mark == "X"))

    def test_refusal_window(self):
        text = "Permission to use Bash has been denied"
        result = {"type": "tool_result", "tool_use_id": "a", "is_error": True}
        for content, count in [(text, 1), ("x" * 4096 + text, 0), ("é" * 2048 + text, 0),
                               ("Bash has been denied Permission to use Bash", 0)]:
            with self.subTest(length=len(content)):
                self.assertIn(f"{count} denial(s)", self.batch([dict(result, content=content)], {}))

    def test_interrupted_rule(self):
        for kind in ("interrupted", "cancelled"):
            with self.subTest(kind=kind):
                out = self.session(dict(RULE, toolDenialKind=kind))
                self.assertIn("0 denial(s)", out)
                self.assertNotIn("candidate", out)

    def test_heredoc(self):
        self.configure(["Bash(test:*)", "Bash(ls *)", "Bash(*test*)"])
        out = self.session(RULE, "cat <<'EOF'\ntest\nEOF\nls .")
        self.assertNotIn("deny[0]", out)
        self.assertNotIn("deny[1]", out)
        self.assertIn("text after a heredoc: candidate userSettings permissions.deny[2]", out)

    def test_hostile_scope(self):
        for scope in ("PrivateCanary\nuserSettings", ["PrivateCanary"], {"PrivateCanary": 1}):
            with self.subTest(kind=type(scope)):
                out = self.session(dict(RULE, permissionDecision=dict(RULE["permissionDecision"], ruleSource=scope)))
                self.assertIn("matching glob unknown", out)
                self.assertNotIn("candidate", out)

    def test_large_line(self):
        self.session(RULE)
        path = self.root / "session"
        path.write_bytes(b" " * (4 * 1024 * 1024) + b'{"value":"PrivateCanary"}\n' + path.read_bytes())
        out = self.run_check("session", status=2)
        self.assertIn("1 oversized line(s)", out)
        self.assertIn("line 3: deny rule", out)

    def test_runs_on_the_macos_system_python(self):
        source = SCRIPT.read_text()
        ast.parse(source, feature_version=(3, 9))
        self.assertNotIn("slots=True", source)

    def test_large_settings(self):
        self.configure(["Bash(*PrivateCanary*)"])
        with (self.user / "settings.json").open("ab") as stream:
            stream.write(b" " * (4 * 1024 * 1024))
        self.run_check(status=2, stderr="userSettings: settings unavailable")

    def test_measured_shapes(self):
        # Shape counts supplied by the reporter. All contents are synthetic.
        for kind, source, reason, scope, code, expected in [
            ("permission-rule", "hook", "hook", None, "hook:PreToolUse", "hook (PreToolUse)"),
            ("permission-rule", "user_reject", "rule", "userSettings", "rule:userSettings", "deny rule"),
            ("permission-rule", "user_reject", None, None, "other", "unknown"),
            ("permission-rule", "user_reject", None, None, "mode:dontAsk", "unknown"),
            ("permission-rule", "user_reject", None, None, None, "unknown"),
            ("permission-rule", "config", "subcommandResults", "userSettings", "rule:userSettings", "deny rule"),
            ("user-rejected", None, None, None, None, "user said no"),
            ("permission-rule", None, None, None, None, "unknown"),
            ("interrupted", None, None, None, None, "interrupted (not a denial)"),
            ("permission-rule", "config", "subcommandResults", "flagSettings", "rule:flagSettings", "deny rule"),
            ("permission-rule", "user_reject", None, None, "safetyCheck", "safety check"),
            ("permission-rule", "config", "rule", "userSettings", "rule:userSettings", "deny rule"),
            ("automode-blocked", "config", "classifier", None, "classifier:auto-mode", "auto mode classifier blocked"),
            ("permission-rule", "config", "other", None, "other", "unknown"),
            ("permission-rule", "config", "rule", "flagSettings", "rule:flagSettings", "deny rule"),
            ("automode-unavailable", "config", "classifier", None, "classifier:auto-mode:unavailable", "classifier unavailable"),
            ("permission-rule", "config", "rule", "projectSettings", "rule:projectSettings", "deny rule"),
            ("permission-rule", "config", "mode", None, "mode:dontAsk", "permission mode"),
            ("cancelled", None, None, None, None, "cancelled (not a denial)"),
            ("future-kind", None, None, None, None, "unknown"),
        ]:
            with self.subTest(kind=kind, source=source, reason=reason, code=code):
                record = {"toolDenialKind": kind}
                if source:
                    fields = dict(decision="reject", source=source, reasonType=reason,
                                  ruleSource=scope, reasonCode=code)
                    record["permissionDecision"] = {k: v for k, v in fields.items() if v is not None}
                out = self.session(record)
                self.assertIn("line 2: " + expected, out)
                if expected != "deny rule":
                    self.assertNotIn("candidate", out)
                elif scope == "flagSettings":
                    self.assertIn("flagSettings: matching glob unavailable", out)
                else:
                    self.assertIn("whole command", out)
                    self.assertIn("candidate " + scope, out)
                if kind in ("interrupted", "cancelled"):
                    self.assertIn("0 denial(s)", out)
        self.assertIn("line 2: unknown", self.session({}))
        self.assertIn("0 denial(s)", self.batch([{"type": "tool_result", "is_error": True,
                                                 "content": "ordinary error"}],
                                               {"permissionDecision": {"decision": "allow"}}))

    def test_user_reject_rules(self):
        for evidence in ({"reasonType": "rule", "ruleSource": "userSettings"},
                         {"reasonCode": "rule:userSettings"}):
            with self.subTest(evidence=evidence):
                record = {"toolDenialKind": "permission-rule", "permissionDecision":
                          {"decision": "reject", "source": "user_reject", **evidence}}
                out = self.session(record, "echo ready && deploy staging")
                self.assertIn("subcommand 2: candidate userSettings permissions.deny[1]", out)
                self.assertIn("line 2: deny rule", out)
                self.assertNotIn("user said no", out)
                path = self.session(record, "ls /example")
                self.assertIn("permission rule, matching glob unknown", path)
                self.assertNotIn("candidate", path)

    def test_privacy(self):
        out = self.session({"toolDenialKind": "permission-rule", "permissionDecision":
                            {"decision": "reject", "source": "hook", "reasonCode": "hook:PrivateCanary"}})
        self.assertIn("line 2: hook", out)
        self.assertNotIn("candidate", out)

    def test_subcommands(self):
        for separator in (" && ", " || ", "; ", " | ", "\n", " & "):
            with self.subTest(separator=separator):
                out = self.session(RULE, "echo 'a;b'" + separator + "deploy staging")
                self.assertIn("subcommand 2", out)
                self.assertNotIn("whole command", out)
                self.assertIn("deny[1] literal[0]=>command[0:6]", out)
        for command in ("echo 'x; deploy staging'", 'echo "x && deploy staging"', r"echo x\; deploy staging"):
            self.assertIn("settings may have changed", self.session(RULE, command))

    def test_flag_file(self):
        record = dict(RULE, permissionDecision=dict(RULE["permissionDecision"],
                      ruleSource="flagSettings", reasonCode="rule:flagSettings"))
        (self.root / "flags.json").write_text('{"permissions":{"deny":["Bash(FlagCanary:*)"]}}')
        args = (record, "echo ready && FlagCanary PrivateCanary")
        self.assertIn("flagSettings: matching glob unavailable", self.session(*args))
        self.assertIn("candidate flagSettings permissions.deny[0]", self.session(*args, "--settings", "flags.json"))
        self.assertIn("matching glob unknown", self.session(record, "deploy prod", "--settings", "flags.json"))

    def test_warning(self):
        self.assertIn("WARN userSettings permissions.deny[0]", self.run_check())
        self.configure(["Bash(deploy:*)"])
        self.assertNotIn("userSettings", self.run_check())

    def test_malformed(self):
        (self.root / "session").write_text("PrivateCanary")
        self.assertIn("1 malformed", self.run_check("session", status=2))


if __name__ == "__main__":
    unittest.main()
