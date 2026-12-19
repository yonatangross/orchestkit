/**
 * Read the hook-output contract from the Agent SDK's type declarations.
 *
 * WHY. From CC 2.1.351 the CLI binary ships as Bun bytecode with its source
 * stripped, so the schema literals scripts/derive-cc-output-keys.mjs used to
 * read no longer exist as text. The npm package `@anthropic-ai/claude-agent-sdk`
 * is published with each CLI release (SDK 0.3.N for CLI 2.1.N; its package.json
 * names the CLI in `claudeCodeVersion`) and its `sdk.d.ts` declares, as plain
 * TypeScript, the same union the binary's schema held:
 *
 *   export declare type SyncHookJSONOutput = {
 *       ...
 *       hookSpecificOutput?: PreToolUseHookSpecificOutput | ... ;
 *   };
 *   export declare type StopHookSpecificOutput = {
 *       hookEventName: 'Stop';
 *       additionalContext?: string;
 *   };
 *
 * WHAT IT PROVES. A declared field is the SDK's typed contract: the parser
 * accepts it. It is the same class of evidence the binary's output-schema
 * union gave, not trace-and-observe proof that CC delivers it.
 *
 * Every shape this module does not recognise throws SdkShapeError, which the
 * caller reports as CANNOT-OBSERVE. It never returns an empty contract.
 */

export const SDK_PACKAGE = '@anthropic-ai/claude-agent-sdk';

export class SdkShapeError extends Error {}

/**
 * CLI 2.1.N ships with SDK 0.3.N. Measured from the npm registry publish
 * times and each SDK package.json `claudeCodeVersion` for 2.1.332 and
 * 2.1.351 to 2.1.353. The caller still checks `claudeCodeVersion`, so a
 * wrong guess here reads as CANNOT-OBSERVE, never as a pass.
 */
export function sdkVersionForCli(cliVersion) {
  const m = /^2\.1\.(\d+)$/.exec(cliVersion ?? '');
  return m ? `0.3.${m[1]}` : null;
}

/**
 * The public registry tarball for one SDK version. Fetched directly, so no
 * npm config (registry override, auth, proxy) and no package metadata
 * request is involved: one GET of a fixed URL.
 */
export function sdkTarballUrl(sdkVersion) {
  if (!/^\d+\.\d+\.\d+$/.test(sdkVersion)) throw new SdkShapeError(`not a version: ${sdkVersion}`);
  return `https://registry.npmjs.org/${SDK_PACKAGE}/-/claude-agent-sdk-${sdkVersion}.tgz`;
}

/**
 * Remove block comments and whole-line `//` comments. JSDoc prose carries
 * braces and apostrophes (`{kind:'human'}`, "can't") that would derail the
 * brace and quote walk below. A `//` after code on the same line is left
 * alone: a string literal type may hold a URL.
 */
export function stripComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^[ \t]*\/\/.*$/gm, '');
}

/** Index of the brace closing the one at `start`, quotes respected; -1 if none. */
function matchingBrace(text, start) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') quote = ch;
    else if (ch === '{') depth += 1;
    else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/** Body text (braces included) of `export declare type <name> = { ... }`, or null. */
export function typeBody(text, name) {
  const re = new RegExp(`(?:^|\\n)\\s*(?:export\\s+)?declare\\s+type\\s+${name}\\s*=\\s*\\{`);
  const m = re.exec(text);
  if (!m) return null;
  const open = m.index + m[0].length - 1;
  const close = matchingBrace(text, open);
  if (close === -1) return null;
  // Only a plain object type is understood. An intersection or union after
  // the brace (`{...} & {...}`) would carry fields this walk never sees, so
  // it is refused rather than read in part.
  const suffix = /^\s*(\S)/.exec(text.slice(close + 1));
  if (suffix && suffix[1] !== ';') {
    throw new SdkShapeError(
      `${name}: unsupported declaration suffix "${suffix[1]}" after the object type (only \`= { ... };\` is read)`,
    );
  }
  return text.slice(open, close + 1);
}

/**
 * Direct (depth 1) property declarations of an object type body, in order,
 * each as { name, value } where value is the raw type text up to the
 * property's `;` or `,` at depth 1. Nested object members are not returned.
 */
export function directProperties(body) {
  const props = [];
  let depth = 0;
  let quote = null;
  let expectKey = false;
  let current = null;
  for (let i = 0; i < body.length; i += 1) {
    const ch = body[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      if (current) current.value += ch;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      if (current) current.value += ch;
      continue;
    }
    if (ch === '{' || ch === '(' || ch === '[' || ch === '<') {
      depth += 1;
      if (depth === 1 && ch === '{') {
        expectKey = true;
        continue;
      }
      if (current) current.value += ch;
      continue;
    }
    if (ch === '}' || ch === ')' || ch === ']' || ch === '>') {
      // `=>` is an arrow, not a closing angle bracket
      if (ch === '>' && body[i - 1] === '=') {
        if (current) current.value += ch;
        continue;
      }
      depth -= 1;
      if (depth === 0) {
        if (current) props.push(finish(current));
        current = null;
        continue;
      }
      if (current) current.value += ch;
      continue;
    }
    // Members end at `;` or `,` (the declaration emitter always writes `;`),
    // or at the closing brace for the last one.
    if (depth === 1 && (ch === ';' || ch === ',')) {
      if (current) props.push(finish(current));
      current = null;
      expectKey = true;
      continue;
    }
    if (depth === 1 && expectKey && /[A-Za-z_$]/.test(ch)) {
      const id = /^[A-Za-z_$][\w$]*/.exec(body.slice(i))[0];
      let j = i + id.length;
      while (/\s/.test(body[j] ?? '')) j += 1;
      if (body[j] === '?') j += 1;
      while (/\s/.test(body[j] ?? '')) j += 1;
      if (body[j] === ':') {
        current = { name: id, value: '' };
        expectKey = false;
        i = j;
        continue;
      }
    }
    if (current) current.value += ch;
    if (!/\s/.test(ch)) expectKey = false;
  }
  return props;

  function finish(p) {
    return { name: p.name, value: p.value.trim() };
  }
}

/**
 * The hook-output contract the SDK declares.
 *
 * Returns Map<eventName, Set<fieldName>>: one entry per member of
 * SyncHookJSONOutput.hookSpecificOutput, keyed by the member's
 * `hookEventName: '<Event>'` literal, holding the member's direct fields
 * (hookEventName included). Throws SdkShapeError on any shape it does not
 * recognise, including an empty union.
 */
export function hookOutputContract(dtsText) {
  const text = stripComments(dtsText);
  const envelope = typeBody(text, 'SyncHookJSONOutput');
  if (!envelope) throw new SdkShapeError('no `SyncHookJSONOutput = {...}` type declaration');
  const hso = directProperties(envelope).find((p) => p.name === 'hookSpecificOutput');
  if (!hso) throw new SdkShapeError('SyncHookJSONOutput declares no hookSpecificOutput field');

  const members = hso.value.split('|').map((s) => s.trim()).filter(Boolean);
  if (members.length === 0) throw new SdkShapeError('hookSpecificOutput is an empty union');

  const contract = new Map();
  for (const member of members) {
    if (!/^[A-Za-z_$][\w$]*$/.test(member)) {
      throw new SdkShapeError(`hookSpecificOutput union member is not a named type: ${member.slice(0, 80)}`);
    }
    const body = typeBody(text, member);
    if (!body) throw new SdkShapeError(`union member ${member} has no object type declaration`);
    const fields = directProperties(body);
    const hen = fields.find((f) => f.name === 'hookEventName');
    const literal = hen && /^'([A-Za-z]+)'$/.exec(hen.value);
    if (!literal) throw new SdkShapeError(`${member} declares no hookEventName: '<Event>' literal`);
    if (contract.has(literal[1])) {
      throw new SdkShapeError(`two union members declare hookEventName '${literal[1]}'`);
    }
    contract.set(literal[1], new Set(fields.map((f) => f.name)));
  }
  return contract;
}

/** Events whose declared variant carries `field` as a direct member. */
export function eventsWithField(contract, field) {
  const out = new Set();
  for (const [event, fields] of contract) if (fields.has(field)) out.add(event);
  return out;
}
