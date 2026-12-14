"""Run with uv run --no-project python tests/skills/test_denials.py."""

import json
import os
import subprocess
import sys
import tempfile
import unittest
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

    def test_ignore_success_and_forget_completed_calls(self):
        result = {"type": "tool_result", "tool_use_id": "a", "is_error": False,
                  "content": "Permission to use " * 3000}
        self.assertIn("0 denial(s)", self.batch([result], RULE))
        for error in (True, False):
            with self.subTest(error=error):
                later = {"message": {"content": [dict(result, is_error=True)]}, **RULE}
                out = self.batch([dict(result, is_error=error)], {}, [later])
                self.assertIn("1 denial(s)", out)
                self.assertNotIn("candidate", out)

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

    def test_large_settings(self):
        self.configure(["Bash(*PrivateCanary*)"])
        with (self.user / "settings.json").open("ab") as stream:
            stream.write(b" " * (4 * 1024 * 1024))
        self.run_check(status=2, stderr="userSettings: settings unavailable")

    def test_pending_limit(self):
        calls = [{"type": "tool_use", "id": str(i), "name": "Bash", "input": {"command": "ls"}}
                 for i in range(1025)]
        (self.root / "session").write_text(json.dumps({"message": {"content": calls}}))
        self.assertIn("1 dropped call(s)", self.run_check("session", status=2))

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
        self.assertIn("0 denial(s)", self.session({"permissionDecision": {"decision": "allow"}}))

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
