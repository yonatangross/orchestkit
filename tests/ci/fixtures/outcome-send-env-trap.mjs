// Preload for the send tests (node --import): wraps process.env in a Proxy that appends every name the script reads
// to the file named by ORK_TEST_ENV_TRAP_LOG. A read counts even when the value is never used, so a silent read of a
// URL or token name is seen (the canary-value test cannot see one). Enumerating the environment is logged too.
import { appendFileSync } from "node:fs";

const log = process.env.ORK_TEST_ENV_TRAP_LOG;
const note = (line) => {
  if (log) appendFileSync(log, `${line}\n`);
};
process.env = new Proxy(process.env, {
  get(target, key, receiver) {
    if (typeof key === "string") note(`get:${key}`);
    return Reflect.get(target, key, receiver);
  },
  has(target, key) {
    if (typeof key === "string") note(`has:${key}`);
    return Reflect.has(target, key);
  },
  ownKeys(target) {
    note("enumerate");
    return Reflect.ownKeys(target);
  },
});
