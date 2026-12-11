// Preload (node --import) that models a platform without O_NOFOLLOW (native Windows: libuv defines no such flag).
// `fs.constants` cannot be redefined, so a resolve hook gives the module under test, and only it, a `node:fs` whose
// `constants` has no O_NOFOLLOW. ORK_TEST_NOFOLLOW_LOG records that the replacement was really used.
import { register } from "node:module";

const hooks = `
const REAL = "node:fs";
export async function resolve(specifier, context, next) {
  if (specifier === REAL && String(context.parentURL).endsWith("/outcomes.mjs")) {
    return { url: "ork-test:fs-without-nofollow", shortCircuit: true };
  }
  return next(specifier, context);
}
export async function load(url, context, next) {
  if (url !== "ork-test:fs-without-nofollow") return next(url, context);
  const source = [
    'import fs from "node:fs";',
    'export * from "node:fs";',
    'const copy = { ...fs.constants };',
    'delete copy.O_NOFOLLOW;',
    'export const constants = copy;',
    'if (process.env.ORK_TEST_NOFOLLOW_LOG) fs.appendFileSync(process.env.ORK_TEST_NOFOLLOW_LOG, "replaced\\\\n");',
  ].join("\\n");
  return { format: "module", source, shortCircuit: true };
}
`;
register(`data:text/javascript,${encodeURIComponent(hooks)}`);
