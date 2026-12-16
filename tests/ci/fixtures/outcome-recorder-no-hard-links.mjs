// Loaded with `node --import` before outcomes.mjs: every link() fails the way a filesystem without hard links
// answers (the code comes from ORK_TEST_LINK_ERRNO, EPERM by default), so a test can run a CLI command on such a
// filesystem. Not part of the shipped plugin.
import fs from "node:fs";
import { syncBuiltinESMExports } from "node:module";

const code = process.env.ORK_TEST_LINK_ERRNO || "EPERM";
fs.linkSync = (from, to) => {
  const error = new Error(`${code}: operation not permitted, link '${from}' -> '${to}'`);
  error.code = code;
  throw error;
};
syncBuiltinESMExports();
