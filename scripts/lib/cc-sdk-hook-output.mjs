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
 * HOW IT READS. A tokenizer that knows strings, templates and comments, then a
 * grammar closed over what the published file uses for these types:
 *
 *   Declaration  export declare type NAME = { Member* } ;
 *   Member       [readonly] (NAME | 'name') [?] : Type ;
 *   Alias        export declare type HookJSONOutput = Type ;
 *   Type         |-separated: NAME, NAME<Type, ...>, 'literal', { Member* },
 *                each with optional [] suffixes
 *
 * Nothing is skipped: any other token where the grammar expects one of these
 * throws SdkShapeError, which the caller reports as CANNOT-OBSERVE. So do a
 * repeated member and a name declared twice (an interface merges fields in).
 * What a hook can return is closed too, from the callback down:
 *   - HookCallback returns exactly Promise<HookJSONOutput>
 *   - HookJSONOutput is exactly the async and sync pair
 *   - both outputs declare only the fields listed below, and every one except
 *     hookSpecificOutput holds plain values
 *   - every declared type named *HookSpecificOutput is in the sync union
 * Not covered: an output type that none of these reach and whose name has
 * another ending, and the types nested inside a variant's own fields. All four
 * were the same in the nine SDK releases read from 0.3.150 to 0.3.353.
 * When the SDK starts using a new form, extend the grammar; do not loosen it.
 * Errors give a line number and never quote the file. Time is linear in the
 * input. tests/unit/test-cc-sdk-declaration-grammar.mjs plants a key in every
 * member spelling it lists and fails if one is missed.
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

const IDENT = /[A-Za-z_$][A-Za-z0-9_$]*/y;
const SPACE = /\s+/y;
const NUMBER = /[0-9][A-Za-z0-9_.]*/y;
const NAME = /^[A-Za-z_$][A-Za-z0-9_$]*$/;
// What TypeScript ends a `//` comment and an unterminated string on.
const LINE_END = /[\n\r\u2028\u2029]/g;
const MAX_TYPE_DEPTH = 32;

/**
 * Split declaration text into tokens { kind, value, at }: `name`, `string`
 * (value between the quotes, `escaped` set when it holds a backslash),
 * `template`, `number`, or `punct` (one ASCII character). Comments and
 * whitespace are dropped. Anything else, and anything unterminated, throws.
 */
export function tokenize(text) {
  const tokens = [];
  // One entry per open `${`: the brace depth at which its `}` closes it.
  const templates = [];
  let braces = 0;
  let i = text.charCodeAt(0) === 0xfeff ? 1 : 0;

  const sticky = (re) => {
    re.lastIndex = i;
    return re.exec(text)?.[0];
  };
  // Reads template text from i up to the closing backtick or the next `${`.
  const templateChunk = (from) => {
    for (; i < text.length; i += 1) {
      if (text[i] === '\\') i += 1;
      else if (text[i] === '`') {
        i += 1;
        return;
      } else if (text[i] === '$' && text[i + 1] === '{') {
        i += 2;
        templates.push(braces);
        return;
      }
    }
    throw shapeError(text, from, 'unterminated template literal');
  };

  while (i < text.length) {
    const ch = text[i];
    const at = i;
    const space = sticky(SPACE);
    if (space) {
      i += space.length;
      continue;
    }
    if (ch === '/' && text[i + 1] === '*') {
      const end = text.indexOf('*/', i + 2);
      if (end === -1) throw shapeError(text, at, 'unterminated comment');
      i = end + 2;
      continue;
    }
    if (ch === '/' && text[i + 1] === '/') {
      LINE_END.lastIndex = i;
      i = LINE_END.exec(text)?.index ?? text.length;
      continue;
    }
    if (ch === "'" || ch === '"') {
      let escaped = false;
      for (i += 1; text[i] !== ch; i += 1) {
        if (i >= text.length || text[i] === '\n' || text[i] === '\r') {
          throw shapeError(text, at, 'unterminated string');
        }
        if (text[i] === '\\') {
          escaped = true;
          i += 1;
        }
      }
      tokens.push({ kind: 'string', value: text.slice(at + 1, i), escaped, at });
      i += 1;
      continue;
    }
    if (ch === '`') {
      i += 1;
      tokens.push({ kind: 'template', value: '', at });
      templateChunk(at);
      continue;
    }
    if (ch === '}' && templates.length > 0 && templates[templates.length - 1] === braces) {
      templates.pop();
      i += 1;
      templateChunk(at);
      continue;
    }
    const name = sticky(IDENT);
    if (name) {
      tokens.push({ kind: 'name', value: name, at });
      i += name.length;
      continue;
    }
    const number = sticky(NUMBER);
    if (number) {
      tokens.push({ kind: 'number', value: number, at });
      i += number.length;
      continue;
    }
    // `/` outside a comment and `\` outside a string have no place in a
    // declaration file; a regex or an escaped name would confuse this walk.
    if (ch === '/' || ch === '\\' || ch < '!' || ch > '~') {
      throw shapeError(text, at, 'unexpected character');
    }
    if (ch === '{') braces += 1;
    if (ch === '}') braces -= 1;
    if (braces < 0) throw shapeError(text, at, 'unbalanced closing brace');
    tokens.push({ kind: 'punct', value: ch, at });
    i += 1;
  }
  if (braces !== 0 || templates.length > 0) throw shapeError(text, text.length, 'unbalanced braces');
  return tokens;
}

/** Names the line, never the text: an error message must not quote the file. */
function shapeError(text, at, what) {
  let line = 1;
  for (let k = text.indexOf('\n'); k !== -1 && k < at; k = text.indexOf('\n', k + 1)) line += 1;
  return new SdkShapeError(`${what} (sdk.d.ts line ${line})`);
}

const SYNC_FIELDS = new Set([
  'continue',
  'suppressOutput',
  'stopReason',
  'decision',
  'systemMessage',
  'terminalSequence',
  'reason',
  'hookSpecificOutput',
]);
const ASYNC_FIELDS = new Set(['async', 'asyncTimeout']);
const PLAIN_TYPES = new Set(['string', 'number', 'boolean', 'true', 'false']);

const DECLARING = new Set(['type', 'interface', 'class', 'enum', 'namespace', 'module']);

/**
 * Parser over one file's tokens. `declaredType(name)` returns the members of
 * `export declare type name = { ... };` as Map<memberName, { optional, type }>,
 * `declaredUnion(name)` the alternatives of `export declare type name = A | B;`,
 * `callbackReturn(name)` whether a function type alias ends in exactly the given
 * return type, `declaredNames()` every declared name with its first token index.
 */
export function declarationReader(text) {
  const tokens = tokenize(text);

  // Every place a name is declared, with its brace depth, in one pass.
  const declared = new Map();
  let depth = 0;
  for (let k = 0; k < tokens.length; k += 1) {
    const t = tokens[k];
    if (t.kind === 'punct' && t.value === '{') depth += 1;
    else if (t.kind === 'punct' && t.value === '}') depth -= 1;
    else if (t.kind === 'name' && DECLARING.has(t.value) && tokens[k + 1]?.kind === 'name') {
      const name = tokens[k + 1].value;
      const places = declared.get(name) ?? [];
      places.push({ index: k, depth });
      declared.set(name, places);
    }
  }

  let pos = 0;
  const fail = (what) => shapeError(text, tokens[pos]?.at ?? text.length, what);
  const isPunct = (value, ahead = 0) => {
    const t = tokens[pos + ahead];
    return t?.kind === 'punct' && t.value === value;
  };
  const accept = (value) => {
    if (!isPunct(value)) return false;
    pos += 1;
    return true;
  };
  const expect = (value, where) => {
    if (!accept(value)) throw fail(`unsupported declaration: expected \`${value}\` ${where}`);
  };

  /** Object type from `{` to its `}`. */
  function objectMembers(level) {
    if (level > MAX_TYPE_DEPTH) throw fail('unsupported declaration: object types nested too deep');
    expect('{', 'to open an object type');
    const members = new Map();
    while (!accept('}')) {
      // `readonly` is a modifier only when a key follows; alone it is a key.
      if (tokens[pos]?.kind === 'name' && tokens[pos].value === 'readonly' && !isPunct(':', 1) && !isPunct('?', 1)) {
        pos += 1;
      }
      const key = tokens[pos];
      const plain = key?.kind === 'name' || (key?.kind === 'string' && !key.escaped && NAME.test(key.value));
      if (!plain) throw fail('unsupported declaration: member key is not a plain or quoted name');
      if (members.has(key.value)) throw fail('unsupported declaration: member declared twice');
      pos += 1;
      const optional = accept('?');
      expect(':', 'after a member name');
      const type = parseType(level);
      expect(';', 'after a member type');
      members.set(key.value, { optional, type });
    }
    return members;
  }

  /** Union of primaries; returns the list of its alternatives. */
  function parseType(level) {
    const alternatives = [];
    do alternatives.push(primary(level));
    while (accept('|'));
    return alternatives;
  }

  function primary(level) {
    if (level > MAX_TYPE_DEPTH) throw fail('unsupported declaration: types nested too deep');
    const t = tokens[pos];
    let result;
    if (isPunct('{')) {
      objectMembers(level + 1);
      result = { kind: 'object' };
    } else if (t?.kind === 'string' && !t.escaped) {
      pos += 1;
      result = { kind: 'literal', value: t.value };
    } else if (t?.kind === 'name') {
      pos += 1;
      result = { kind: 'name', value: t.value };
      if (accept('<')) {
        do parseType(level + 1);
        while (accept(','));
        expect('>', 'after type arguments');
        result = { kind: 'generic' };
      }
    } else {
      throw fail('unsupported declaration: type form not recognised');
    }
    while (accept('[')) {
      expect(']', 'in an array type');
      result = { kind: 'array' };
    }
    return result;
  }

  /** Moves past `export declare type NAME =`; the token index of `type`, or null. */
  function enterDeclaration(name) {
    const places = declared.get(name) ?? [];
    if (places.length === 0) return null;
    const [{ index, depth: at }] = places;
    pos = index;
    if (places.length > 1) {
      pos = places[1].index;
      throw fail('unsupported declaration: a hook output type is declared more than once');
    }
    const before = [tokens[index - 2]?.value, tokens[index - 1]?.value];
    if (at !== 0 || tokens[index].value !== 'type' || before[0] !== 'export' || before[1] !== 'declare') {
      throw fail('unsupported declaration: expected a top-level `export declare type`');
    }
    pos = index + 2;
    expect('=', 'after the type name');
    return index;
  }

  return {
    declaredNames: () => [...declared].map(([name, places]) => ({ name, index: places[0].index })),
    declaredUnion(name) {
      const index = enterDeclaration(name);
      if (index === null) return null;
      const alternatives = parseType(0);
      expect(';', 'after the type');
      return { alternatives, index };
    },
    /** `export declare type NAME = ( ... ) => RETURNS ;`; parameters are not read. */
    callbackReturn(name, returns) {
      const index = enterDeclaration(name);
      if (index === null) return null;
      expect('(', 'to open the callback parameters');
      for (let open = 1; open > 0; pos += 1) {
        if (pos >= tokens.length) throw fail('unsupported declaration: callback parameters do not close');
        if (isPunct('(')) open += 1;
        else if (isPunct(')')) open -= 1;
      }
      const tail = tokens.slice(pos, pos + returns.length);
      return { index, matches: tail.length === returns.length && tail.every((t, k) => t.kind !== 'string' && t.value === returns[k]) };
    },
    failAt: (index, what) => shapeError(text, tokens[index]?.at ?? text.length, what),
    declaredType(name) {
      const index = enterDeclaration(name);
      if (index === null) return null;
      const members = objectMembers(0);
      // An intersection, union, array or index suffix would change the fields.
      expect(';', 'right after the object type');
      return { members, index };
    },
  };
}

/**
 * The hook-output contract the SDK declares.
 *
 * Returns Map<eventName, Set<fieldName>>: one entry per member of
 * SyncHookJSONOutput.hookSpecificOutput, keyed by the member's
 * `hookEventName: '<Event>'` literal, holding the member's direct fields
 * (hookEventName included). Throws SdkShapeError on any shape it does not
 * recognise, and on an event type declared outside that union.
 */
export function hookOutputContract(dtsText) {
  const reader = declarationReader(dtsText);
  const envelope = reader.declaredType('SyncHookJSONOutput');
  if (!envelope) throw new SdkShapeError('no `SyncHookJSONOutput = {...}` type declaration');
  const hso = envelope.members.get('hookSpecificOutput');
  if (!hso) throw new SdkShapeError('SyncHookJSONOutput declares no hookSpecificOutput field');

  const contract = new Map();
  for (const [n, member] of hso.type.entries()) {
    const where = `hookSpecificOutput union member ${n + 1}`;
    if (member.kind !== 'name') throw new SdkShapeError(`${where} is not a named type`);
    const variant = reader.declaredType(member.value);
    if (!variant) throw new SdkShapeError(`${where} has no object type declaration`);
    const hen = variant.members.get('hookEventName');
    const literal = hen?.type.length === 1 && !hen.optional && hen.type[0].kind === 'literal' ? hen.type[0].value : '';
    if (!/^[A-Za-z]+$/.test(literal)) {
      throw reader.failAt(variant.index, `${where} declares no hookEventName: '<Event>' literal`);
    }
    if (contract.has(literal)) throw reader.failAt(variant.index, `${where} repeats an event name`);
    contract.set(literal, new Set(variant.members.keys()));
  }

  // Nothing above looks outside the sync union, so prove there is nothing there
  // a hook callback could return.
  const callback = reader.callbackReturn('HookCallback', ['=', '>', 'Promise', '<', 'HookJSONOutput', '>', ';']);
  if (!callback) throw new SdkShapeError('no `HookCallback = ...` type declaration');
  if (!callback.matches) throw reader.failAt(callback.index, 'HookCallback does not return exactly Promise<HookJSONOutput>');
  const output = reader.declaredUnion('HookJSONOutput');
  if (!output) throw new SdkShapeError('no `HookJSONOutput = ...` type declaration');
  const pair = output.alternatives.map((t) => (t.kind === 'name' ? t.value : '')).sort();
  if (pair.length !== 2 || pair[0] !== 'AsyncHookJSONOutput' || pair[1] !== 'SyncHookJSONOutput') {
    throw reader.failAt(output.index, 'HookJSONOutput is not exactly the async and sync pair');
  }
  const async = reader.declaredType('AsyncHookJSONOutput');
  if (!async) throw new SdkShapeError('no `AsyncHookJSONOutput = {...}` type declaration');
  for (const [declared, fields] of [[envelope, SYNC_FIELDS], [async, ASYNC_FIELDS]]) {
    for (const [field, { type }] of declared.members) {
      if (!fields.has(field)) throw reader.failAt(declared.index, 'a hook output type declares a field this reader does not know');
      const plain = type.every((t) => t.kind === 'literal' || (t.kind === 'name' && PLAIN_TYPES.has(t.value)));
      if (field !== 'hookSpecificOutput' && !plain) {
        throw reader.failAt(declared.index, 'a hook output field other than hookSpecificOutput is not a plain value');
      }
    }
  }
  const inUnion = new Set(hso.type.map((member) => member.value));
  for (const { name, index } of reader.declaredNames()) {
    if (name.endsWith('HookSpecificOutput') && !inUnion.has(name)) {
      throw reader.failAt(index, 'a hook-specific output type is declared outside the hookSpecificOutput union');
    }
  }
  return contract;
}

/** Events whose declared variant carries `field` as a direct member. */
export function eventsWithField(contract, field) {
  const out = new Set();
  for (const [event, fields] of contract) if (fields.has(field)) out.add(event);
  return out;
}
