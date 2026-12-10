// Preloaded with `node --import` by tests/ci/test-outcome-recorder.mjs. Any attempt to open a network
// connection is written to the file named by ORK_TEST_NETWORK_MARKER and then refused, so the test can
// tell "no attempt" (no file) from "attempt" (file with the caller). Not part of the shipped plugin.
import { appendFileSync } from "node:fs";
import net from "node:net";

function refuse(what) {
  const marker = process.env.ORK_TEST_NETWORK_MARKER;
  if (marker) appendFileSync(marker, `${what}\n`);
  throw new Error(`network blocked by test: ${what}`);
}

globalThis.fetch = () => refuse("fetch");
net.Socket.prototype.connect = function connect() { return refuse("net.Socket.connect"); };
net.connect = () => refuse("net.connect");
net.createConnection = () => refuse("net.createConnection");
