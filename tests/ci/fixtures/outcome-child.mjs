import { spawnSync } from "node:child_process";

// A timeout must fail the enclosing named check, even for a negative case.
// Allow the terminal and lock drivers 15s beyond their own 30s deadlines.
export function runOutcomeChild(command, args, options) {
  const result = spawnSync(command, args, { timeout: 45000, ...options, killSignal: "SIGKILL" });
  if ([129, 130, 143].includes(result.status)) {
    console.error(`Outcome child interrupted (exit ${result.status})\n${result.stdout ?? ""}${result.stderr ?? ""}`);
    process.exit(result.status);
  }
  const driver = args[0]?.endsWith("outcome-recorder-lock-race.mjs") || args[0]?.endsWith("outcome-recorder-stale-break.mjs");
  if (result.error || result.signal || result.status === 124 || (driver && result.status !== 0)) {
    const cause = result.error?.message ?? result.signal ?? (driver ? "lock driver failed" : "terminal deadline exceeded");
    throw new Error(`${cause}\n${result.stdout ?? ""}${result.stderr ?? ""}`);
  }
  return result;
}

// Bound the whole exchange, including a silent child after EOF or a prompt
// that never appears despite continuous output. Reap the fork before returning.
export const PTY_DRIVER = String.raw`
import os, pty, select, signal, sys, time
parent = os.getppid()
argv = sys.argv[1:]
answer = os.environ.get('TTY_ANSWER', 'YES').encode() + b'\n'
seat = os.environ.get('TTY_SEAT', 'abc').encode() + b'\n'
pid, fd = pty.fork()
if pid == 0:
    os.execv(argv[0], argv)

class Deadline(Exception):
    pass

def expired(signum, _frame):
    if signum != signal.SIGALRM:
        raise Deadline(128 + signum)
    if os.getppid() != parent:
        raise Deadline(143)
    if time.monotonic() >= deadline:
        raise Deadline(124)

buf = bytearray()
sent = seat_sent = False
deadline = time.monotonic() + 30
try:
    for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM, signal.SIGALRM):
        signal.signal(sig, expired)
    signal.setitimer(signal.ITIMER_REAL, 0.25, 0.25)
    while True:
        ready, _, _ = select.select([fd], [], [], 10)
        if not ready:
            raise Deadline(124)
        try:
            chunk = os.read(fd, 4096)
        except OSError:
            break
        if not chunk:
            break
        buf.extend(chunk)
        if not sent and b'Type YES' in buf:
            os.write(fd, answer)
            sent = True
        if sent and not seat_sent and b'Seat label' in buf:
            os.write(fd, seat)
            seat_sent = True
    _, status = os.waitpid(pid, 0)
    code = os.waitstatus_to_exitcode(status)
except Deadline as stop:
    signal.setitimer(signal.ITIMER_REAL, 0)
    for sig in (signal.SIGHUP, signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, signal.SIG_IGN)
    try:
        os.kill(pid, signal.SIGKILL)
    except ProcessLookupError:
        pass
    os.close(fd)
    fd = None
    try:
        os.waitpid(pid, 0)
    except ChildProcessError:
        pass
    code = stop.args[0]
finally:
    signal.setitimer(signal.ITIMER_REAL, 0)
    if fd is not None:
        os.close(fd)
sys.stdout.write(buf.decode(errors='replace'))
sys.exit(code)
`;
