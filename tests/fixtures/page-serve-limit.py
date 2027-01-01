"""Bound one page server launch, including any daemon started before state exists."""
import os
import signal
import subprocess
import sys
import tempfile
import time

label, *command = sys.argv[1:]
stopped = 0
parent = os.getppid()


def interrupt(signum, _frame):
    global stopped
    stopped = signum


for sig in (signal.SIGINT, signal.SIGTERM, signal.SIGHUP):
    signal.signal(sig, interrupt)


# A file cannot hold the caller's output pipe open. Keep the lock descriptors
# inherited so the daemon itself must still close them in the descriptor test.
output = os.environ.pop("PAGE_SERVE_TEST_OUTPUT", None)
with (open(output, "x+b") if output else tempfile.TemporaryFile()) as log:
    child = subprocess.Popen(
        command, start_new_session=True, close_fds=False,
        stdout=log, stderr=subprocess.STDOUT, stdin=subprocess.DEVNULL,
    )
    deadline = time.monotonic() + 45
    while not stopped and time.monotonic() < deadline:
        if os.getppid() != parent:
            stopped = signal.SIGTERM
            break
        try:
            status = child.wait(timeout=0.2)
            break
        except subprocess.TimeoutExpired:
            continue
    if stopped or child.returncode is None:
        reason = f"received signal {stopped}" if stopped else "timed out after 45s"
        print(f"FAIL: {label} {reason}", file=sys.stderr)
        try:
            os.killpg(child.pid, signal.SIGKILL)
        except ProcessLookupError:
            pass
        except PermissionError as error:
            print(f"FAIL: {label} group cleanup: {error}", file=sys.stderr)
        try:
            child.wait(timeout=5)
        except subprocess.TimeoutExpired:
            print(f"FAIL: {label} child did not exit", file=sys.stderr)
        status = 128 + stopped if stopped else 124
    log.seek(0)
    sys.stdout.buffer.write(log.read())
    sys.exit(status)
