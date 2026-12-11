// Preloaded with `node --import` by tests/ci/test-outcome-recorder.mjs and tests/ci/test-outcome-send-dry-run.mjs.
// Any attempt to reach the network is written to the file named by ORK_TEST_NETWORK_MARKER and then refused, so the
// test can tell "no attempt" (no file) from "attempt" (file with the caller). It covers fetch, TCP sockets, UDP
// sockets (dgram), name lookups (dns, callback and promise forms) and the network tools a child process could run
// (curl, wget, nc, ssh, and git with a network subcommand). A child process that is not a network tool, such as a
// local `git log`, is not touched. Not part of the shipped plugin.
import { appendFileSync } from "node:fs";
import childProcess from "node:child_process";
import dgram from "node:dgram";
import dns from "node:dns";
import { syncBuiltinESMExports } from "node:module";
import net from "node:net";
import { basename } from "node:path";

function refuse(what) {
  const marker = process.env.ORK_TEST_NETWORK_MARKER;
  if (marker) appendFileSync(marker, `${what}\n`);
  throw new Error(`network blocked by test: ${what}`);
}

globalThis.fetch = () => refuse("fetch");
net.Socket.prototype.connect = function connect() { return refuse("net.Socket.connect"); };
net.connect = () => refuse("net.connect");
net.createConnection = () => refuse("net.createConnection");

dgram.createSocket = () => refuse("dgram.createSocket");

for (const name of ["lookup", "lookupService", "resolve", "resolve4", "resolve6", "resolveAny", "resolveCname", "resolveMx", "resolveNs", "resolveTxt", "resolveSrv", "reverse"]) {
  if (typeof dns[name] === "function") dns[name] = () => refuse(`dns.${name}`);
  if (dns.promises && typeof dns.promises[name] === "function") dns.promises[name] = () => refuse(`dns.promises.${name}`);
}

const NETWORK_TOOLS = new Set(["curl", "wget", "nc", "ncat", "netcat", "ssh", "scp", "sftp", "ftp", "telnet", "nslookup", "dig", "ping", "rsync"]);
const NETWORK_GIT = new Set(["fetch", "pull", "push", "clone", "ls-remote", "remote", "submodule"]);

function networkCommand(command, args) {
  const name = basename(String(command ?? ""));
  if (NETWORK_TOOLS.has(name)) return name;
  if (name === "git") {
    const sub = (args ?? []).find((arg) => typeof arg === "string" && !arg.startsWith("-"));
    if (NETWORK_GIT.has(sub)) return `git ${sub}`;
  }
  return null;
}
function networkShell(line) {
  for (const word of String(line ?? "").split(/[\s;&|()]+/)) {
    const hit = networkCommand(word, []);
    if (hit) return hit;
  }
  return null;
}

for (const name of ["spawn", "spawnSync", "execFile", "execFileSync"]) {
  const real = childProcess[name];
  childProcess[name] = function guarded(command, ...rest) {
    const args = Array.isArray(rest[0]) ? rest[0] : [];
    const hit = networkCommand(command, args);
    if (hit) refuse(`child_process.${name} ${hit}`);
    return real.call(this, command, ...rest);
  };
}
for (const name of ["exec", "execSync"]) {
  const real = childProcess[name];
  childProcess[name] = function guarded(line, ...rest) {
    const hit = networkShell(line);
    if (hit) refuse(`child_process.${name} ${hit}`);
    return real.call(this, line, ...rest);
  };
}
// Named imports of the built-in modules read the patched functions from here on.
syncBuiltinESMExports();
