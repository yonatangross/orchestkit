"""Run with uv run --no-project python tests/skills/test_denials.py."""

import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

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

    def run_check(self, *args, status=0):
        result = subprocess.run([sys.executable, SCRIPT, *args], cwd=self.root,
                                env={**os.environ, "CLAUDE_CONFIG_DIR": str(self.user)},
                                capture_output=True, text=True, check=False)
        self.assertEqual(result.returncode, status)
        self.assertNotIn("PrivateCanary", result.stdout + result.stderr)
        return result.stdout

    def session(self, evidence, command="tool 'please send the exact text' PrivateCanary"):
        use = {"type": "tool_use", "id": "a", "name": "Bash", "input": {"command": command}}
        result = {"type": "tool_result", "tool_use_id": "a", "is_error": True,
                  "content": "Permission to use Bash with command PrivateCanary has been denied."}
        rows = [{"type": "assistant", "message": {"content": [use, dict(use, id="b", input={})]}},
                {"type": "user", "message": {"content": [result]}, **evidence}]
        (self.root / "session").write_text("".join(json.dumps(row) + "\n" for row in rows))
        return self.run_check("session")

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

    def test_layers(self):
        for kind in ("classifier", "hook", "future-kind"):
            with self.subTest(kind=kind):
                out = self.session({"toolDenialKind": kind})
                self.assertIn("line 2: " + ("unknown" if kind == "future-kind" else kind), out)
                self.assertNotIn("candidate", out)
        self.assertIn("line 2: unknown", self.session({}))
        self.assertIn("0 denial(s)", self.session({"permissionDecision": {"decision": "allow"}}))

    def test_warning(self):
        self.assertIn("WARN userSettings permissions.deny[0]", self.run_check())
        self.configure(["Bash(deploy:*)"])
        self.assertNotIn("userSettings", self.run_check())

    def test_malformed(self):
        (self.root / "session").write_text("PrivateCanary")
        self.assertIn("1 malformed", self.run_check("session", status=2))


if __name__ == "__main__":
    unittest.main()
