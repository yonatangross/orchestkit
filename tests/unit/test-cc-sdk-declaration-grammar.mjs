#!/usr/bin/env node
/**
 * The SDK declaration reader must never skip a member it cannot read.
 *
 * Generated table: take a declaration file the probe accepts (exit 0), plant
 * one extra key on one variant in every TypeScript spelling listed here, and
 * run the real script. Each planting must give 1 (DRIFT: the key was read) or
 * 2 (CANNOT-OBSERVE: the shape was refused). 0 means drift went unseen.
 *
 * The planted key is permissionDecision on Stop: KEY_EVENTS tracks the key and
 * does not list it there, so reading it is always drift.
 *
 * Default input: the synthetic fixture (no network). To run the same table on
 * a published SDK, set CC_SDK_GRAMMAR_DIR to its unpacked `package/` and
 * CC_SDK_GRAMMAR_CLI to its claudeCodeVersion; that uses the real contract module.
 */
import { spawnSync } from 'node:child_process';
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = join(dirname(fileURLToPath(import.meta.url)), '../..');
const FIXTURES = join(REPO, 'tests/fixtures/cc-probe-sdk');
const realDir = process.env.CC_SDK_GRAMMAR_DIR;
const sdkDir = realDir ?? join(FIXTURES, 'sdk-clean');
const cli = process.env.CC_SDK_GRAMMAR_CLI ?? '2.1.900';

const work = mkdtempSync(join(tmpdir(), 'ork-sdk-grammar-'));
process.on('exit', () => rmSync(work, { recursive: true, force: true }));
const tree = join(work, 'tree');
for (const d of ['scripts', 'src/hooks/bin', 'spec']) mkdirSync(join(tree, d), { recursive: true });
cpSync(join(REPO, 'scripts/derive-cc-output-keys.mjs'), join(tree, 'scripts/derive-cc-output-keys.mjs'));
cpSync(join(REPO, 'scripts/lib'), join(tree, 'scripts/lib'), { recursive: true });
cpSync(
  realDir ? join(REPO, 'src/hooks/bin/cc-output-keys.generated.mjs') : join(FIXTURES, 'generated.mjs'),
  join(tree, 'src/hooks/bin/cc-output-keys.generated.mjs'),
);
cpSync(join(FIXTURES, 'spec.yml'), join(tree, 'spec/cc-output-keys.spec.yml'));
const sdk = join(work, 'sdk');
mkdirSync(sdk);
cpSync(join(sdkDir, 'package.json'), join(sdk, 'package.json'));
const base = readFileSync(join(sdkDir, 'sdk.d.ts'), 'utf8');

function run(text) {
  writeFileSync(join(sdk, 'sdk.d.ts'), text);
  const started = Date.now();
  const r = spawnSync(process.execPath, ['scripts/derive-cc-output-keys.mjs', '--check'], {
    cwd: tree,
    encoding: 'utf8',
    env: { ...process.env, CC_PROBE_SOURCE: 'sdk', CC_OUTPUT_KEYS_SDK_DIR: sdk, CC_OUTPUT_KEYS_CLI_VERSION: cli },
  });
  return { rc: r.status, out: r.stdout + r.stderr, ms: Date.now() - started };
}

let pass = 0;
let fail = 0;
function check(label, ok, detail = '') {
  if (ok) pass += 1;
  else fail += 1;
  console.log(`  ${ok ? 'PASS' : 'FAIL'}: ${label}${ok ? '' : ` ${detail}`}`);
}

/** Replace one exact anchor; a miss is an error, never a silent no-op arm. */
function swap(text, from, to) {
  if (!text.includes(from)) throw new Error(`anchor not found: ${from}`);
  return text.replace(from, () => to);
}

const HEN = "hookEventName: 'Stop';";
const DECL = 'export declare type StopHookSpecificOutput = {';
// The rest of the Stop declaration, whatever blank lines the file has in it.
const bodyStart = base.indexOf(DECL) + DECL.length;
const TAIL = base.slice(bodyStart, base.indexOf('\n};', bodyStart) + 3);
const UNION = '| StopHookSpecificOutput |';
const K = 'permissionDecision';
const PAIR = 'AsyncHookJSONOutput | SyncHookJSONOutput';
const RETURNS = '=> Promise<HookJSONOutput>;';
const SYNC = 'export declare type SyncHookJSONOutput = {';
/** Like swap, for the first `from` after the declaration `anchor`. */
function after(text, anchor, from, to) {
  const at = text.indexOf(anchor);
  if (at === -1) throw new Error(`anchor not found: ${anchor}`);
  return text.slice(0, at) + swap(text.slice(at), from, to);
}
const ASYNC = 'export declare type AsyncHookJSONOutput = {';

// Members planted right after hookEventName: spelling -> source text.
const members = {
  plain: `${K}?: string;`,
  required: `${K}: string;`,
  readonly: `readonly ${K}?: string;`,
  '+readonly': `+readonly ${K}?: string;`,
  '-readonly': `-readonly ${K}?: string;`,
  'single-quoted': `'${K}'?: string;`,
  'double-quoted': `"${K}"?: string;`,
  'readonly quoted': `readonly '${K}'?: string;`,
  'quoted with an escape': `'\\u0070ermissionDecision'?: string;`,
  'identifier with an escape': `\\u0070ermissionDecision?: string;`,
  'computed string': `['${K}']?: string;`,
  'computed template': `[\`${K}\`]?: string;`,
  'computed constant': `[KEY]?: string;`,
  'computed enum member': `[Keys.Decision]?: string;`,
  'index signature': `[key: string]: unknown;`,
  'readonly index signature': `readonly [key: string]: unknown;`,
  'mapped member': `[P in '${K}']?: string;`,
  method: `${K}(): string;`,
  'optional method': `${K}?(): string;`,
  'quoted method': `'${K}'(): string;`,
  'generic method': `${K}<T>(): T;`,
  getter: `get ${K}(): string;`,
  setter: `set ${K}(v: string);`,
  'call signature': `(): string;`,
  'construct signature': `new (): string;`,
  'private name': `#${K}?: string;`,
  'number key': `0?: string;`,
  'modifier from a class': `public ${K}?: string;`,
  'definite assignment': `${K}!: string;`,
  'no type': `${K};`,
  'comma separated': `other?: string, ${K}?: string;`,
  'newline separated': `other?: string\n    ${K}?: string;`,
  'newline separated after a name type': `other?: Foo\n    ${K}?: string;`,
  'newline separated after an array': `other?: string[]\n    ${K}?: string;`,
  'newline separated after an object': `other?: { a: string; }\n    ${K}?: string;`,
  'comment between key and colon': `${K} /* a: */ ? /* ; */ : string;`,
  'after a line comment': `// note\n    ${K}?: string;`,
  'after a line comment ended by CR': `// note\r    ${K}?: string;`,
  'after a line comment ended by U+2028': `// note\u2028    ${K}?: string;`,
  'between strings holding comment marks': `a?: '/*'; ${K}?: string; b?: '*/';`,
  'between double-quoted comment marks': `a?: "/*"; ${K}?: string; b?: "*/";`,
  'between templates holding comment marks': `a?: \`/*\`; ${K}?: string; b?: \`*/\`;`,
  'after a string holding a line comment': `a?: '//'; ${K}?: string;`,
  'after a string holding a brace': `a?: '}'; ${K}?: string;`,
  'after a template holding a brace': `a?: \`\${'}'}\`; ${K}?: string;`,
  'after an escaped quote': `a?: '\\''; ${K}?: string;`,
  'after a function type': `a?: (x: string) => void; ${K}?: string;`,
  'after a conditional type': `a?: T extends string ? 1 : 2; ${K}?: string;`,
  'after typeof import': `a?: typeof import('x'); ${K}?: string;`,
  'after a tuple': `a?: [string, number]; ${K}?: string;`,
  'after an indexed access': `a?: Foo['b']; ${K}?: string;`,
  'after a repeated key': `hookEventName: 'Stop'; ${K}?: string;`,
  'zero-width space in the key': `${K}\u200b?: string;`,
  'unterminated comment': `${K}?: string; /* open`,
  'unterminated string': `${K}?: 'open;`,
};

// Whole-declaration and union forms: label -> transform.
const DEF = `{ ${K}?: string; }`;
const declarations = {
  'intersection suffix': (t) => swap(t, TAIL, TAIL.replace('};', `} & ${DEF};`)),
  'union suffix': (t) => swap(t, TAIL, TAIL.replace('};', `} | ${DEF};`)),
  'array suffix': (t) => swap(t, TAIL, TAIL.replace('};', '}[];')),
  'indexed suffix': (t) => swap(t, TAIL, TAIL.replace('};', "}['x'];")),
  'missing final semicolon before another type': (t) => swap(t, TAIL, TAIL.replace('};', `}\n& ${DEF};`)),
  'intersection prefix': (t) => swap(t, DECL, DECL.replace('= {', '= Extra & {')),
  'leading bar': (t) => swap(t, DECL, DECL.replace('= {', '= | {')),
  'parenthesised body': (t) => swap(swap(t, DECL, DECL.replace('= {', '= ({')), TAIL, TAIL.replace('};', '});')),
  'generic declaration': (t) => swap(t, DECL, DECL.replace(' = ', '<T> = ')),
  'mapped type': (t) => swap(t, `${DECL}${TAIL}`, `export declare type StopHookSpecificOutput = { [P in '${K}']?: string; };`),
  'alias of another type': (t) =>
    `${swap(t, DECL, 'export declare type StopBase = {')}\nexport declare type StopHookSpecificOutput = StopBase & ${DEF};\n`,
  'interface instead of type': (t) => swap(swap(t, DECL, 'export declare interface StopHookSpecificOutput {'), TAIL, TAIL),
  'interface with extends': (t) => swap(t, DECL, 'export declare interface StopHookSpecificOutput extends Extra {'),
  'merged interface added': (t) => `${t}\ninterface StopHookSpecificOutput ${DEF}\n`,
  'second type added before': (t) => `export declare type StopHookSpecificOutput = ${DEF};\n${t}`,
  'second type added after': (t) => `${t}\nexport declare type StopHookSpecificOutput = ${DEF};\n`,
  'class added': (t) => `${t}\nexport declare class StopHookSpecificOutput ${DEF}\n`,
  'declaration inside a module block': (t) =>
    `${swap(t, DECL, `declare module 'x' { ${DECL}`)}\n}\n`,
  'real declaration commented out, spoof in a string': (t) =>
    swap(t, DECL, `declare const s: "${DECL} ${HEN} };";\nexport declare type StopHookSpecificOutput = { ${K}?: string;`),
  'union member inline object': (t) => swap(t, UNION, `| { ${HEN} ${K}?: string; } |`),
  'union member intersection': (t) => swap(t, UNION, `| StopHookSpecificOutput & ${DEF} |`),
  'union member with type arguments': (t) => swap(t, UNION, "| Extend<StopHookSpecificOutput, 'x'> |"),
  'union member parenthesised': (t) => swap(t, UNION, `| (StopHookSpecificOutput & ${DEF}) |`),
  'union member qualified name': (t) => swap(t, UNION, '| NS.StopHookSpecificOutput |'),
  'union member array': (t) => swap(t, UNION, '| StopHookSpecificOutput[] |'),
  'union member string': (t) => swap(t, UNION, "| 'x' | StopHookSpecificOutput |"),
  'union member imported type': (t) => swap(t, UNION, "| import('x').Extra | StopHookSpecificOutput |"),
  'union member unknown': (t) => swap(t, UNION, '| unknown | StopHookSpecificOutput |'),
  'union member repeated': (t) => swap(t, UNION, '| StopHookSpecificOutput | StopHookSpecificOutput |'),
  'event name widened': (t) => swap(t, HEN, "hookEventName: 'Stop' | 'SessionEnd';"),
  'event name optional': (t) => swap(t, HEN, "hookEventName?: 'Stop';"),
  'envelope merged interface': (t) => `${t}\ninterface SyncHookJSONOutput { hookSpecificOutput?: Extra; }\n`,
  'event type outside the union, unreferenced': (t) =>
    `${t}\nexport declare type NewHookSpecificOutput = {\n    hookEventName: 'New';\n    ${K}?: string;\n};\n`,
  'event interface outside the union': (t) => `${t}\nexport declare interface NewHookSpecificOutput { hookEventName: 'New'; }\n`,
  'event type dropped from the union': (t) => swap(t, UNION, '|'),
  'third member of HookJSONOutput': (t) =>
    `${swap(t, PAIR, `${PAIR} | NewHookJSONOutput`)}\nexport declare type NewHookJSONOutput = { hookSpecificOutput?: { ${K}?: string; }; };\n`,
  'third member holding a new event type': (t) =>
    `${swap(t, PAIR, `${PAIR} | NewHookJSONOutput`)}\nexport declare type NewHookJSONOutput = { hookSpecificOutput?: NewHookSpecificOutput; };\nexport declare type NewHookSpecificOutput = { hookEventName: 'New'; ${K}?: string; };\n`,
  'HookJSONOutput without the sync member': (t) => swap(t, PAIR, 'AsyncHookJSONOutput'),
  'HookJSONOutput with the sync member twice': (t) => swap(t, PAIR, 'SyncHookJSONOutput | SyncHookJSONOutput'),
  'HookJSONOutput with an intersection': (t) => swap(t, PAIR, `${PAIR} & ${DEF}`),
  'HookJSONOutput with an inline member': (t) => swap(t, PAIR, `${PAIR} | ${DEF}`),
  'HookJSONOutput with an array member': (t) => swap(t, PAIR, 'AsyncHookJSONOutput | SyncHookJSONOutput[]'),
  'HookJSONOutput missing': (t) => swap(t, 'declare type HookJSONOutput =', 'declare type OtherJSONOutput ='),
  'HookJSONOutput declared twice': (t) => `${t}\nexport declare type HookJSONOutput = ${PAIR};\n`,
  'async output gains hookSpecificOutput': (t) =>
    swap(t, ASYNC, `${ASYNC}\n    hookSpecificOutput?: { ${K}?: string; };`),
  'async output declared elsewhere': (t) => swap(t, ASYNC, ASYNC.replace('AsyncHookJSONOutput', 'OtherHookJSONOutput')),
  'sync output gains a sibling field with an event': (t) =>
    swap(t, SYNC, `${SYNC}\n    nextOutput?: { hookEventName: 'New'; ${K}?: string; };`),
  'sync output gains a plain field': (t) => swap(t, SYNC, `${SYNC}\n    nextOutput?: string;`),
  'async output gains a sibling field with an event': (t) =>
    swap(t, ASYNC, `${ASYNC}\n    nextOutput?: { hookEventName: 'New'; ${K}?: string; };`),
  'sync field retyped to hold an event': (t) =>
    `${after(t, SYNC, 'systemMessage?: string;', 'systemMessage?: string | NewOutput;')}\nexport declare type NewOutput = { hookEventName: 'New'; ${K}?: string; };\n`,
  'async field retyped to an object': (t) => after(t, ASYNC, 'asyncTimeout?: number;', `asyncTimeout?: ${DEF};`),
  'callback returns another type': (t) => swap(t, RETURNS, '=> Promise<NewOutput>;'),
  'callback returns one more type': (t) => swap(t, RETURNS, '=> Promise<HookJSONOutput | NewOutput>;'),
  'callback return has a union suffix': (t) => swap(t, RETURNS, '=> Promise<HookJSONOutput> | NewOutput;'),
  'callback gains an overload': (t) => swap(t, RETURNS, '=> Promise<HookJSONOutput>) & ((x: string) => NewOutput);'),
  'callback declared twice': (t) => `${t}\nexport declare type HookCallback = () => Promise<HookJSONOutput>;\n`,
  'callback missing': (t) => swap(t, 'declare type HookCallback =', 'declare type OtherCallback ='),
  'envelope field repeated': (t) =>
    swap(t, 'export declare type SyncHookJSONOutput = {', 'export declare type SyncHookJSONOutput = {\n    hookSpecificOutput?: StopHookSpecificOutput;'),
};

console.log(`SDK declaration grammar (${realDir ?? 'synthetic fixture'})`);
const control = run(base);
check('control: the untouched file exits 0', control.rc === 0, `exit ${control.rc}\n${control.out}`);

const plainRead = new Set(['plain', 'required', 'readonly', 'single-quoted', 'double-quoted', 'readonly quoted']);
for (const [label, text] of Object.entries(members)) {
  const r = run(swap(base, HEN, `${HEN}\n    ${text}`));
  // The spellings the reader claims to parse must be read as drift, not refused.
  const ok = plainRead.has(label) ? r.rc === 1 : r.rc === 1 || r.rc === 2;
  check(`member, ${label}: exit ${r.rc}`, ok, `(want ${plainRead.has(label) ? '1' : '1 or 2'})`);
}
for (const [label, plant] of Object.entries(declarations)) {
  const r = run(plant(base));
  check(`declaration, ${label}: exit ${r.rc}`, r.rc === 1 || r.rc === 2, '(want 1 or 2)');
}

// What a hook receives is not what it returns: new callback parameters pass.
const params = run(after(base, 'type HookCallback =', 'signal: AbortSignal;', 'signal: AbortSignal; extra?: (x: string) => void;'));
check(`a new callback parameter passes: exit ${params.rc}`, params.rc === 0, params.out);

// A refusal names a place, never the file's own text.
const marker = 'SECRET_MARKER_TEXT';
for (const [label, text] of Object.entries({
  'member name': `${marker} ${marker};`,
  'string key': `'${marker} x'?: string;`,
  'member type': `a?: ${marker}.b;`,
})) {
  const r = run(swap(base, HEN, `${HEN}\n    ${text}`));
  check(`refusal does not quote the file (${label}): exit ${r.rc}`, r.rc === 2 && !r.out.includes(marker), r.out);
}
const union = run(swap(base, UNION, `| ${marker} | StopHookSpecificOutput |`));
check(`refusal does not quote the file (union member): exit ${union.rc}`, union.rc === 2 && !union.out.includes(marker), union.out);

// Linear time: hostile input of about 600 KB must be refused in seconds.
for (const [label, text] of Object.entries({
  'unclosed comments': '/* '.repeat(200_000),
  'open braces': '{'.repeat(600_000),
  'spaces before type names': ' type'.repeat(120_000),
  'nested object types': `${'export declare type X = '}${'{a:'.repeat(150_000)}`,
})) {
  const r = run(`${base}\n${text}`);
  // Stray names are valid tokens outside every hook type; only time counts there.
  const refused = r.rc === 2 || label === 'spaces before type names';
  check(`600 KB of ${label}: exit ${r.rc} in ${r.ms} ms`, refused && r.ms < 5000, '(want exit 2 under 5000 ms)');
}

console.log(`\nSDK declaration grammar: ${pass} passed, ${fail} failed`);
process.exit(fail === 0 ? 0 : 1);
