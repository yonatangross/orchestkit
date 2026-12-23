"""Manual Claude Code smoke test. Requires tmux, node and claude on PATH.

Run with uv run --no-project python tests/ci/restricted-smoke/probe-guard-notice.py
The local stub requests one harmless echo. No real account or model is used.
"""
import json
import os
import shlex
import shutil
import subprocess
import tempfile
import time
from pathlib import Path

HERE = Path(__file__).resolve().parent
SOURCE = HERE.parents[2] / "plugins/ork-guards"
COMMAND = "echo ORK_PROOF"
RULE = f"Bash({COMMAND})"
NOTICE = "[ork-guards] Guard did not run."
CLAUDE = shutil.which("claude")
assert CLAUDE and shutil.which("node") and shutil.which("tmux")


def check(root, url, mode, broken, interactive):
    work = Path(tempfile.mkdtemp(dir=root))
    config = work / ".claude"
    config.mkdir()
    (config / ".claude.json").write_text(json.dumps({
        "hasCompletedOnboarding": True, "theme": "dark",
        "projects": {str(work): {"hasTrustDialogAccepted": True}},
    }))
    (config / "settings.json").write_text(json.dumps({"permissions": {mode: [RULE]}}))
    env = dict(HOME=str(work), CLAUDE_CONFIG_DIR=str(config), PATH=os.environ["PATH"],
               SHELL="/bin/bash", LANG="en_US.UTF-8", TERM="xterm-256color",
               ANTHROPIC_BASE_URL=url, ANTHROPIC_AUTH_TOKEN="local-stub-only",
               CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC="1", DISABLE_AUTOUPDATER="1")
    args = [CLAUDE, "--tools", "Bash", "--permission-mode", "default"]
    if broken:
        args += ["--plugin-dir", str(root / "ork-guards")]
    if interactive:
        def tmux(*cmd):
            return subprocess.run(["tmux", "-S", str(root / "tmux"), "-f", "/dev/null", *cmd],
                                  env=env, cwd=work, capture_output=True, text=True, timeout=3).stdout
        pid = None
        try:
            pid = int(tmux("new-session", "-d", "-P", "-F", "#{pane_pid}", "-s", "probe", "-x", "121", "-y", "36",
                 "exec " + shlex.join(args + ["--", "Run the local probe"])))
            for _ in range(80):
                time.sleep(.2)
                screen = tmux("capture-pane", "-p", "-t", "probe", "-S", "-60")
                if mode == "ask" and "Do you want to proceed?" in screen:
                    assert "PROBE_FINISHED" not in screen
                    break
                if mode == "allow" and NOTICE in screen and "PROBE_FINISHED" in screen:
                    break
            else:
                raise AssertionError(f"Missing expected prompt or notice for {mode}")
        finally:
            tmux("kill-server")
            # The client may flush its config after tmux closes the terminal.
            if pid is not None:
                for _ in range(50):
                    try:
                        os.kill(pid, 0)
                    except ProcessLookupError:
                        break
                    time.sleep(.1)
                else:
                    raise AssertionError("Probe client did not shut down")
    else:
        result = subprocess.run(args + ["-p", "--verbose", "--output-format", "stream-json",
                                        "--max-turns", "3", "--", "Run the local probe"],
                                env=env, cwd=work, stdin=subprocess.DEVNULL, text=True,
                                capture_output=True, check=True, timeout=25)
        rows = [json.loads(line) for line in result.stdout.splitlines()]
        assert rows[-1]["result"] == "PROBE_FINISHED"
        assert any(row.get("subtype") == "informational" and NOTICE in row.get("content", "")
                   for row in rows) == broken
        denied = [entry["tool_name"] for entry in rows[-1]["permission_denials"]]
        assert denied == ([] if mode == "allow" else ["Bash"]), denied
        tool = next(row["message"]["content"][0] for row in rows if row["type"] == "user")
        if mode == "allow":
            assert not tool.get("is_error") and "ORK_PROOF" in str(tool["content"])
        else:
            assert tool["is_error"]
    print("PASS", "PTY" if interactive else "stream", mode, "notice" if broken else "control")


def main(root):
    # A genuine runner without a bundle, using the shipped Bash registration.
    plugin = root / "ork-guards"
    shutil.copytree(SOURCE / ".claude-plugin", plugin / ".claude-plugin")
    shutil.copytree(SOURCE / "hooks/bin", plugin / "hooks/bin")
    bash = json.loads((SOURCE / "hooks/hooks.json").read_text())["hooks"]["PreToolUse"][0]
    (plugin / "hooks/hooks.json").write_text(json.dumps({"hooks": {"PreToolUse": [bash]}}))
    port = root / "port"
    stub = subprocess.Popen(["node", str(HERE / "stub-anthropic-api.mjs")], env={
        "PATH": os.environ["PATH"], "STUB_LOG": str(root / "requests"),
        "STUB_PORT_FILE": str(port), "STUB_REPLY": "PROBE_FINISHED",
        "STUB_TOOL_USE": json.dumps({"name": "Bash", "input": {"command": COMMAND}}),
    })
    try:
        for _ in range(50):
            if port.exists() and port.stat().st_size:
                break
            time.sleep(.1)
        url = "http://127.0.0.1:" + port.read_text().strip()
        for mode in ("allow", "ask", "deny"):
            for broken in (False, True):
                check(root, url, mode, broken, False)
        for mode, broken in [("allow", True), ("ask", False), ("ask", True)]:
            check(root, url, mode, broken, True)
    finally:
        stub.terminate()
        stub.wait(timeout=3)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="guard-", dir="/tmp") as folder:
        main(Path(folder).resolve())
