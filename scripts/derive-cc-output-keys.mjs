#!/usr/bin/env node
/**
 * Derive the CC hook-output key contract from what CC ships (SDK types or binary).
 *
 * WHY
 *
 * The 2026-08-08 audit found one defect thirty-four times: OrchestKit writes to
 * CC contracts nobody verified against the binary. The guard meant to prevent
 * that held hand-typed allow-lists which had themselves drifted — it stripped
 * additionalContext from Stop, SubagentStop and PostToolBatch, all three of
 * which CC documents as consumers, silently deleting output from six live
 * hooks.
 *
 * This script closes that loop. CC ships its own hooks reference as string
 * literals inside the binary, so the contract is derivable rather than
 * remembered.
 *
 * MODES
 *
 *   node scripts/derive-cc-output-keys.mjs            compare and print the
 *                                                     findings; exits 2 when the
 *                                                     evidence is missing, else 0
 *   node scripts/derive-cc-output-keys.mjs --check    the same comparison, and
 *                                                     fail (1 or 3) on a finding
 *
 * The check-mode gate is BIDIRECTIONAL (#3418). It used to be missing-only:
 *
 *   binaryEvents.filter(e => !allowed.has(e))
 *
 * which fails when the binary names an event the allow-list LACKS, but is
 * structurally silent when the allow-list asserts an event the binary does
 * not name. 6 of the 9 EVENTS_WITH_ADDITIONAL_CONTEXT entries were exactly
 * that, uncorroborated in either direction, and one of them (PostCompact) had
 * independent evidence of being wrong. The gate now also fails on THAT
 * direction, with one escape hatch: an allow-list entry can be listed in
 * ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS (cc-output-keys.generated.mjs) if it
 * was settled by trace-and-observe evidence instead of binary prose. See
 * that Set's doc comment and spec/cc-output-keys.spec.yml's
 * additionalContext.reviewed_exceptions for the bar an exception must clear.
 * An uncorroborated entry with no reviewed exception fails check mode; this is
 * deliberate, not a bug to route around by adding more exceptions.
 *
 * The same bidirectional arbitration applies to EVENTS_WITH_HOOK_EVENT_NAME
 * (#4291). Truth is the hookEventName:R("Event") literals in the binary's
 * output-schema union (22 variants on CC 2.1.278). Escape hatch:
 * HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS, for entries settled without a matching
 * R("...") literal. Empty today: its one entry, PostCompact, was removed after
 * a live run showed Claude Code rejecting the envelope.
 *
 * EVIDENCE SOURCES (--source, or CC_PROBE_SOURCE; default sdk)
 *
 *   sdk     The Agent SDK's sdk.d.ts, from the npm release whose package.json
 *           `claudeCodeVersion` equals the CLI under test (SDK 0.3.N for CLI
 *           2.1.N; see scripts/lib/cc-sdk-hook-output.mjs). The CLI version
 *           comes from CC_OUTPUT_KEYS_CLI_VERSION or the located binary (never
 *           executed); the tarball is fetched from its public registry URL, or read from
 *           CC_OUTPUT_KEYS_SDK_DIR when set. A version mismatch, a failed fetch
 *           or an unrecognised declaration shape is CANNOT-OBSERVE (exit 2).
 *           Arbitrates EVENTS_WITH_HOOK_EVENT_NAME, EVENTS_WITH_ADDITIONAL_CONTEXT
 *           and, new with this source, KEY_EVENTS against the declared
 *           hookSpecificOutput union. Declared types are schema-class evidence:
 *           they never retire a trace-and-observe reviewed exception.
 *   binary  The original scan of the CLI binary below. From CC 2.1.351 the
 *           CLI ships as Bun bytecode and this source is CANNOT-OBSERVE; it
 *           stays for older CLIs and for reproducing older evidence records.
 *
 * WHERE IT RUNS
 *
 * Locally and on workflow_dispatch, NEVER in ci.yml — ci.yml does not install
 * the CC binary. CI verifies the committed generated module against the spec;
 * only this script talks to the binary. A gate that cannot find the binary
 * reports CANNOT-OBSERVE and exits 2. It never reports a pass it did not earn.
 */

import { execFileSync } from 'node:child_process';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  realpathSync,
  rmSync,
  statSync,
} from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { delimiter, join, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { gunzipSync } from 'node:zlib';
import {
  SdkShapeError,
  eventsWithField,
  hookOutputContract,
  sdkTarballUrl,
  sdkVersionForCli,
} from './lib/cc-sdk-hook-output.mjs';
import { fetchCapped, readRegularFile } from './lib/read-evidence.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const REPO = join(HERE, '..');
const GENERATED = join(REPO, 'src/hooks/bin/cc-output-keys.generated.mjs');
const SPEC = join(REPO, 'spec/cc-output-keys.spec.yml');

const EXIT_OK = 0;
const EXIT_DRIFT = 1;
const EXIT_CANNOT_OBSERVE = 2;
const EXIT_UNREVIEWED = 3;
const MAX_SCHEMA_SCAN_CHARS = 64 * 1024;
const MAX_SCHEMA_CANDIDATES = 128;
// Measured on SDK 0.3.353: 1.65 MB tarball, 5.6 MB unpacked, 0.7 MB sdk.d.ts.
const MAX_SDK_TARBALL_BYTES = 32 * 1024 * 1024;
const MAX_SDK_UNPACKED_BYTES = 128 * 1024 * 1024;
const MAX_SDK_FILE_BYTES = 16 * 1024 * 1024;

/**
 * End the run with `code`. It throws to main().catch, which sets
 * process.exitCode and lets Node end on its own: process.exit() can deadlock on
 * Node 24 while it joins V8's worker threads (nodejs/node#64274).
 */
class Stop extends Error {
  constructor(code) {
    super(`exit ${code}`);
    this.code = code;
  }
}

function stop(code) {
  throw new Stop(code);
}

/**
 * Resolve the real binary, not the shim. TWO layouts ship it and only one of
 * them was ever checked (#3409):
 *
 *   native installer   ~/.local/share/claude/versions/<x.y.z>
 *   npm install -g     <prefix>/lib/node_modules/@anthropic-ai/claude-code/bin/claude.exe
 *
 * The npm layout is what a GitHub runner has, and there NONE of the
 * ~/.local/share/claude paths exist at all. Measured on run 31402464119, where
 * this gate printed `/home/runner/.local/share/claude/versions: ABSENT` and
 * exited 2, so the nightly contract probe could never observe anything. The
 * package's own `install.cjs` writes its payload to
 * `join(__dirname, 'bin', 'claude.exe')` inside the package directory, delivered
 * through per-platform optionalDependencies, and it is the SAME artifact: 2.1.226
 * measures 279,661,952 bytes in both layouts.
 *
 * The shim risk the previous version of this comment named is real, and is
 * handled by the CALLER rather than here: it requires a `hookSpecificOutput`
 * literal in the extracted strings and reports CANNOT-OBSERVE when it is absent.
 * A wrapper script therefore cannot produce a vacuous pass, which matters
 * because the drift check is missing-only and an empty event set has an empty
 * difference. Do not remove that check on the assumption this function only ever
 * returns real binaries.
 */
function findBinary() {
  return binaryFromVersionsDir() ?? binaryFromPath();
}

/** Use a specific observed artifact when reproducing an evidence record. */
function binaryFromOverride(requested) {
  try {
    const path = realpathSync(requested);
    if (!statSync(path).isFile()) return null;
    return { path, version: versionNear(path) ?? 'unknown' };
  } catch {
    return null;
  }
}

/** The native installer's layout: a versioned file per release. */
function binaryFromVersionsDir() {
  const versions = join(homedir(), '.local/share/claude/versions');
  if (!existsSync(versions)) return null;
  const candidates = readdirSync(versions)
    .filter((n) => /^\d+\.\d+\.\d+$/.test(n))
    .sort((a, b) =>
      a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' })
    );
  if (candidates.length === 0) return null;
  const newest = join(versions, candidates[candidates.length - 1]);
  return statSync(newest).isFile() ? { path: newest, version: candidates[candidates.length - 1] } : null;
}

/**
 * Walk PATH for `claude` and follow symlinks to whatever it really is.
 *
 * PATH is scanned directly rather than shelling out, because `command -v` is a
 * shell builtin and not an executable, and `which` is not guaranteed present on
 * a minimal image. Directories and unreadable entries are skipped rather than
 * returned, so a `claude/` directory on PATH cannot masquerade as the binary.
 */
function binaryFromPath() {
  for (const dir of (process.env.PATH || '').split(delimiter).filter(Boolean)) {
    const candidate = join(dir, 'claude');
    if (!existsSync(candidate)) continue;
    try {
      const real = realpathSync(candidate);
      if (!statSync(real).isFile()) continue;
      return { path: real, version: versionNear(real) ?? 'unknown' };
    } catch {
      continue; // broken symlink or permission denied: keep looking
    }
  }
  return null;
}

/** Best-effort version for a resolved binary, by layout. */
function versionNear(binPath) {
  const native = binPath.match(/\/versions\/(\d+\.\d+\.\d+)$/);
  if (native) return native[1];

  // npm: <pkg>/bin/claude.exe sits two levels under <pkg>/package.json
  const pkgJson = join(dirname(dirname(binPath)), 'package.json');
  if (existsSync(pkgJson)) {
    try {
      const version = JSON.parse(readFileSync(pkgJson, 'utf8')).version;
      if (typeof version === 'string' && version) return version;
    } catch {
      // fall through to unknown: a version we cannot read is not fatal here,
      // the contract comes from the binary's strings, not from its version
    }
  }
  return null;
}

/**
 * Pull the documentation lines CC embeds about additionalContext consumers.
 * Returns the set of events the binary NAMES as reading additionalContext.
 */
function additionalContextEventsFrom(strings) {
  const found = new Set();

  // CC documents per-event consumers in prose, e.g.
  //   "Hook-specific output for the Stop event. additionalContext is non-error
  //    feedback delivered to the model..."
  const prose = /Hook-specific output for the (\w+) event\.\s*additionalContext/g;
  for (const m of strings.matchAll(prose)) found.add(m[1]);

  // And in imperative form for batched events:
  //   "Return additionalContext via hookSpecificOutput to inject context once
  //    for the whole batch."
  if (/Return additionalContext via hookSpecificOutput[\s\S]{0,80}whole batch/.test(strings)) {
    found.add('PostToolBatch');
  }
  return found;
}

/**
 * The zod literal helper is a MINIFIED name, so it is not stable across CC
 * releases: 2.1.293 shipped hookEventName:R("Event"), 2.1.295 and later ship
 * hookEventName:A("Event"). Pinning the letter made this gate CANNOT-OBSERVE
 * from 2026-10-09. Match any JS identifier in that slot; the event name in the
 * quotes is what the contract is about. A fresh RegExp per call, because /g
 * carries lastIndex state.
 */
function hookEventNameLiteral() {
  return /hookEventName:[A-Za-z_$][\w$]*\("([A-Za-z]+)"\)/g;
}

/**
 * Bun marks a module compiled to bytecode with a `// @bun @bytecode` banner.
 * From CC 2.1.351 at the latest (last green probe: 2.1.337 on 2026-12-10) the
 * CLI module is shipped that way with its source text stripped: event names
 * and key names survive only as interned string atoms, with no object literal
 * tying `hookEventName` to an event. No pattern over the strings can recover
 * the schema then, so the gate must say why it is blind, and stay blind
 * (exit 2), rather than report a contract it did not read.
 */
const BYTECODE_BANNER = '// @bun @bytecode';
const BYTECODE_ONLY_EXPLANATION = [
  `  The binary carries a Bun bytecode module ("${BYTECODE_BANNER}") and no`,
  '  source-form schema literal: CC ships its CLI as bytecode with the source',
  '  stripped, so event names exist only as string atoms. A regex cannot recover',
  '  the schema from that; this gate needs another evidence source.',
];

function shipsBytecodeOnly(strings) {
  return strings.includes(BYTECODE_BANNER);
}

/**
 * Events whose hookSpecificOutput schema declares hookEventName:R("X").
 * Measured on CC 2.1.278: 22 variants. This is the closed set the guard's
 * EVENTS_WITH_HOOK_EVENT_NAME must track (#4291). Presence proves the parser
 * ACCEPTS the envelope; it does not prove runtime delivery of every key.
 */
function hookEventNameEventsFrom(strings) {
  const found = new Set();
  const re = hookEventNameLiteral();
  for (const m of strings.matchAll(re)) found.add(m[1]);
  return found;
}

/**
 * Events whose output-schema variant accepts additionalContext.
 *
 * Find the event's enclosing object without relying on a minifier constructor
 * name. additionalContext must be a direct field of that object, so a key on a
 * neighbouring or nested object cannot satisfy the evidence gate.
 */
function additionalContextSchemaEventsFrom(strings) {
  const found = new Set();
  const event = hookEventNameLiteral();
  for (const m of strings.matchAll(event)) {
    const schemaObject = enclosingEventObject(strings, m.index);
    if (
      schemaObject &&
      (hasDirectProperty(schemaObject.source, 'additionalContext') ||
        hasAdditionalContextExtension(strings, schemaObject.end, 'additionalContext'))
    ) {
      found.add(m[1]);
    }
  }
  return found;
}

function enclosingEventObject(strings, eventIndex) {
  const minimumStart = Math.max(0, eventIndex - MAX_SCHEMA_SCAN_CHARS);
  const maximumEnd = Math.min(strings.length, eventIndex + MAX_SCHEMA_SCAN_CHARS);
  let start = strings.lastIndexOf('{', eventIndex);
  let candidates = 0;
  while (start >= minimumStart && candidates < MAX_SCHEMA_CANDIDATES) {
    const end = matchingBrace(strings, start, maximumEnd);
    if (end >= eventIndex && braceDepthAt(strings, start, eventIndex) === 1) {
      return { source: strings.slice(start, end + 1), end };
    }
    start = strings.lastIndexOf('{', start - 1);
    candidates += 1;
  }
  return null;
}

function matchingBrace(strings, start, maximumEnd = strings.length) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < maximumEnd; i += 1) {
    const ch = strings[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) return i;
    }
  }
  return -1;
}

/**
 * A schema generator may add a field with `u({...}).extend({...})`. The
 * extension is part of the same schema expression, so accept only a direct
 * property in the immediately chained extension object. Dynamic spreads stay
 * unproven because this extractor cannot safely resolve their source.
 */
function hasAdditionalContextExtension(strings, schemaEnd, property) {
  const suffixEnd = Math.min(strings.length, schemaEnd + MAX_SCHEMA_SCAN_CHARS);
  const suffix = strings.slice(schemaEnd + 1, suffixEnd);
  const extension = /^\s*\)\s*\.extend\s*\(\s*\{/.exec(suffix);
  if (!extension) return false;

  const extensionStart = schemaEnd + 1 + extension[0].lastIndexOf('{');
  const extensionEnd = matchingBrace(
    strings,
    extensionStart,
    Math.min(strings.length, extensionStart + MAX_SCHEMA_SCAN_CHARS),
  );
  return (
    extensionEnd >= 0 &&
    hasDirectProperty(strings.slice(extensionStart, extensionEnd + 1), property)
  );
}

function braceDepthAt(strings, start, index) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < index; i += 1) {
    const ch = strings[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
    }
  }
  return depth;
}

function hasDirectProperty(schemaObject, property) {
  let depth = 0;
  let quote = null;
  for (let i = 0; i < schemaObject.length; i += 1) {
    const ch = schemaObject[i];
    if (quote) {
      if (ch === '\\') i += 1;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === "'" || ch === '"' || ch === '`') {
      quote = ch;
      continue;
    }
    if (ch === '{') {
      depth += 1;
      continue;
    }
    if (ch === '}') {
      depth -= 1;
      continue;
    }
    if (depth !== 1 || !schemaObject.startsWith(property, i)) continue;
    const before = schemaObject[i - 1] ?? '';
    const after = schemaObject[i + property.length] ?? '';
    if (/[$\w]/.test(before) || /[$\w]/.test(after)) continue;
    let cursor = i + property.length;
    while (/\s/.test(schemaObject[cursor] ?? '')) cursor += 1;
    if (schemaObject[cursor] === ':') return true;
  }
  return false;
}

/**
 * The generated module is hand-mirrored from the spec (its header says so),
 * so a --check that never opens the spec can report OK with the spec emptied
 * or deleted. Measured 2026-09-06 (tests/ci/fault-arms/verify-cc-keys.sh):
 * control 0, spec emptied 0, spec missing 0. Same class as the 37 gates in
 * #3938 that passed on absent input. Refuse to judge without the declared
 * source of truth; a comment-only file counts as absent.
 */
function requireSpec() {
  if (!existsSync(SPEC)) {
    console.error(`CANNOT OBSERVE: ${SPEC} is missing.`);
    console.error('  The generated module is mirrored from that spec; without it there is');
    console.error('  no source of truth to check against. Refusing to report a pass.');
    stop(EXIT_CANNOT_OBSERVE);
  }
  const live = readFileSync(SPEC, 'utf8')
    .split('\n')
    .filter((line) => line.trim() !== '' && !line.trimStart().startsWith('#'));
  if (live.length === 0) {
    console.error(`CANNOT OBSERVE: ${SPEC} has no content beyond comments and blank lines.`);
    console.error('  An empty spec asserts nothing, so nothing here could be checked against it.');
    stop(EXIT_CANNOT_OBSERVE);
  }
}

/**
 * Exit with a finding. Report mode runs the same comparison and prints the
 * same findings, but does not fail on them; missing evidence (2) never comes
 * through here and fails in both modes.
 */
function finish(code, check) {
  if (!check) console.log(`\n(report mode: the findings above would exit ${code} with --check)`);
  stop(check ? code : EXIT_OK);
}

async function mainBinary() {
  const check = process.argv.includes('--check');
  requireSpec();

  const requestedBinary = process.env.CC_OUTPUT_KEYS_BINARY;
  const bin = requestedBinary ? binaryFromOverride(requestedBinary) : findBinary();
  if (!bin) {
    if (requestedBinary) {
      console.error(`CANNOT OBSERVE: CC_OUTPUT_KEYS_BINARY is not a usable file: ${requestedBinary}`);
      console.error('  The explicit binary pin is authoritative, so no fallback binary was used.');
      stop(EXIT_CANNOT_OBSERVE);
    }
    console.error('CANNOT OBSERVE: no CC binary found. Looked in both known layouts:');
    console.error(`    native: ${join(homedir(), '.local/share/claude/versions')}/<x.y.z>`);
    console.error('    npm:    `claude` on PATH, symlinks followed');
    console.error('  This script must run where CC is installed. ci.yml does not install it;');
    console.error('  CI verifies the committed generated module instead.');
    stop(EXIT_CANNOT_OBSERVE);
  }

  let strings;
  try {
    strings = execFileSync('strings', ['-a', '-n', '6', bin.path], {
      encoding: 'utf8',
      maxBuffer: 256 * 1024 * 1024,
    });
  } catch (err) {
    console.error(`CANNOT OBSERVE: strings failed on ${bin.path} — ${err.message}`);
    stop(EXIT_CANNOT_OBSERVE);
  }

  // Self-check: a run that finds nothing must not report a pass. This is the
  // same discipline as tests/unit/test-no-llm-in-ci.sh:40-45.
  if (!strings.includes('hookSpecificOutput')) {
    console.error('CANNOT OBSERVE: binary yielded no "hookSpecificOutput" literal.');
    console.error('  Either the extraction broke or CC stopped embedding its reference.');
    console.error('  Refusing to report a contract derived from nothing.');
    stop(EXIT_CANNOT_OBSERVE);
  }

  const binaryAdditionalContext = additionalContextEventsFrom(strings);
  const binaryHookEventName = hookEventNameEventsFrom(strings);
  const binaryAdditionalContextSchema = additionalContextSchemaEventsFrom(strings);

  // Same vacuous-pass bar for the hookEventName schema extract (#4291): an
  // empty set has an empty difference against any allow-list subset.
  if (binaryHookEventName.size === 0) {
    console.error('CANNOT OBSERVE: binary yielded no hookEventName:<helper>("...") literals.');
    if (shipsBytecodeOnly(strings)) {
      for (const line of BYTECODE_ONLY_EXPLANATION) console.error(line);
    }
    console.error('  Refusing to report EVENTS_WITH_HOOK_EVENT_NAME arbitration from nothing.');
    stop(EXIT_CANNOT_OBSERVE);
  }

  console.log(`CC ${bin.version} - events the binary NAMES as additionalContext consumers:`);
  for (const e of [...binaryAdditionalContext].sort()) console.log(`  ${e}`);
  console.log(`CC ${bin.version} - events with hookEventName:<helper>("...") in the output schema:`);
  for (const e of [...binaryHookEventName].sort()) console.log(`  ${e}`);
  console.log(`CC ${bin.version} - output-schema variants that accept additionalContext:`);
  for (const e of [...binaryAdditionalContextSchema].sort()) console.log(`  ${e}`);

  // Import the module and read the ACTUAL Set. An earlier version of this check
  // grepped the file text for `'Stop'`, which matched inside a comment and
  // inside KEY_EVENTS, so it reported OK against a deliberately broken
  // allow-list. A gate that cannot fail is not a gate.
  let generated;
  try {
    generated = await import(pathToFileURL(GENERATED).href + `?t=${process.hrtime.bigint()}`);
  } catch (err) {
    console.error(`CANNOT OBSERVE: failed to import ${GENERATED} - ${err.message}`);
    stop(EXIT_CANNOT_OBSERVE);
  }

  const reviewedAdditionalContext =
    generated.ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS instanceof Set
      ? generated.ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS
      : new Set();
  const schemaAcceptedAdditionalContext =
    generated.ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED instanceof Set
      ? generated.ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED
      : new Set();
  const acSchemaEvidence = inspectAdditionalContextSchemaEvidence({
    schemaAccepted: schemaAcceptedAdditionalContext,
    reviewedExceptions: reviewedAdditionalContext,
    schemaEvents: binaryAdditionalContextSchema,
    corroboratedEvents: binaryAdditionalContext,
  });
  printSchemaEvidence(schemaAcceptedAdditionalContext, binaryAdditionalContextSchema);

  const acDrift = arbitrateSet({
    label: 'EVENTS_WITH_ADDITIONAL_CONTEXT',
    key: 'additionalContext',
    allowed: generated.EVENTS_WITH_ADDITIONAL_CONTEXT,
    binaryEvents: binaryAdditionalContext,
    reviewedExceptions: reviewedAdditionalContext,
    schemaAccepted: schemaAcceptedAdditionalContext,
    missingHint: 'The guard would STRIP valid output on those events.',
    unreviewedHint:
      'Either settle by trace-and-observe and add to ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS,\n' +
      'or (schema shape only) add to ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED, or remove the\n' +
      'entry from EVENTS_WITH_ADDITIONAL_CONTEXT if it is not actually supported.',
    reviewedLogHint:
      'CONFIRMED by trace-and-observe, not binary prose (reviewed exception,\n' +
      'see spec/cc-output-keys.spec.yml additionalContext.reviewed_exceptions):',
    schemaAcceptedLogHint:
      'ACCEPTED BY SCHEMA (binary output schema declares additionalContext;\n' +
      'runtime delivery unproven; see additionalContext.schema_accepted):',
  });

  const henDrift = arbitrateSet({
    label: 'EVENTS_WITH_HOOK_EVENT_NAME',
    key: 'hookEventName',
    allowed: generated.EVENTS_WITH_HOOK_EVENT_NAME,
    binaryEvents: binaryHookEventName,
    reviewedExceptions:
      generated.HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS instanceof Set
        ? generated.HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS
        : new Set(),
    missingHint:
      'The guard would DROP the whole hookSpecificOutput envelope on those events.',
    unreviewedHint:
      'Either settle the event (binary R("...") miss with independent evidence) and\n' +
      'add it to HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS (mirroring\n' +
      'spec/cc-output-keys.spec.yml events_with_hook_specific_output reviewed_exceptions),\n' +
      'or remove the entry from EVENTS_WITH_HOOK_EVENT_NAME if it is not supported.',
    reviewedLogHint:
      'CONFIRMED without a matching hookEventName:R("...") literal (reviewed exception,\n' +
      'see spec/cc-output-keys.spec.yml events_with_hook_specific_output.reviewed_exceptions):',
  });

  if (acDrift.cannotObserve || henDrift.cannotObserve) {
    stop(EXIT_CANNOT_OBSERVE);
  }
  if (acDrift.missing || henDrift.missing) {
    finish(EXIT_DRIFT, check);
  }
  if (acDrift.unreviewed || henDrift.unreviewed || acSchemaEvidence.invalid) {
    finish(EXIT_UNREVIEWED, check);
  }

  console.log('\nOK: EVENTS_WITH_ADDITIONAL_CONTEXT and EVENTS_WITH_HOOK_EVENT_NAME both');
  console.log('match the binary (every binary event present; every uncorroborated entry reviewed).');
  stop(EXIT_OK);
}

/**
 * Pick the evidence source. `sdk` (default) reads the Agent SDK declarations;
 * `binary` is the original scan, still right for CLIs up to 2.1.350 and for
 * reproducing an older evidence record. `--source <name>` wins over the
 * CC_PROBE_SOURCE environment variable.
 */
function selectedSource() {
  const i = process.argv.indexOf('--source');
  const requested = i !== -1 ? process.argv[i + 1] : process.env.CC_PROBE_SOURCE;
  return requested || 'sdk';
}

async function main() {
  const source = selectedSource();
  if (source === 'binary') return mainBinary();
  if (source === 'sdk') return mainSdk();
  console.error(`CANNOT OBSERVE: unknown evidence source "${source}" (expected sdk or binary).`);
  stop(EXIT_CANNOT_OBSERVE);
}

/**
 * The CLI version under test: CC_OUTPUT_KEYS_CLI_VERSION when set, else the
 * version of the installed binary (CC_OUTPUT_KEYS_BINARY, then the two known
 * layouts). The binary is located, never executed.
 */
function cliVersionUnderTest() {
  const pinned = process.env.CC_OUTPUT_KEYS_CLI_VERSION;
  if (pinned) return { version: pinned, from: 'CC_OUTPUT_KEYS_CLI_VERSION' };
  const requestedBinary = process.env.CC_OUTPUT_KEYS_BINARY;
  const bin = requestedBinary ? binaryFromOverride(requestedBinary) : findBinary();
  if (!bin || bin.version === 'unknown') return null;
  return { version: bin.version, from: bin.path };
}

/**
 * Directory holding the SDK's package.json and sdk.d.ts. CC_OUTPUT_KEYS_SDK_DIR
 * is authoritative when set (tests, offline reruns); otherwise download the
 * SDK release that matches the CLI from its fixed public registry URL
 * (sdkTarballUrl) and unpack the two files. No npm process runs, so no npm
 * config, registry metadata request, install or lifecycle script is involved.
 */
async function sdkPackageDir(cliVersion) {
  const pinned = process.env.CC_OUTPUT_KEYS_SDK_DIR;
  if (pinned) return { dir: pinned, from: 'CC_OUTPUT_KEYS_SDK_DIR' };
  const sdkVersion = sdkVersionForCli(cliVersion);
  if (!sdkVersion) {
    throw new SdkShapeError(`no SDK version mapping for CLI ${cliVersion} (known: 2.1.N to 0.3.N)`);
  }
  const url = sdkTarballUrl(sdkVersion);
  const work = mkdtempSync(join(tmpdir(), 'ork-cc-sdk-'));
  process.on('exit', () => rmSync(work, { recursive: true, force: true }));
  try {
    const body = await fetchCapped(url, { maxBytes: MAX_SDK_TARBALL_BYTES, timeoutMs: 60_000 });
    // Unpack in memory first, under a cap, so a small archive cannot fill the
    // disk; tar then takes exactly two members from the bounded result.
    const archive = gunzipSync(body, { maxOutputLength: MAX_SDK_UNPACKED_BYTES });
    if (!isNpmArchive(archive)) throw new Error('the unpacked body is not a plain npm archive');
    execFileSync('tar', ['-xf', '-', '-C', work, 'package/package.json', 'package/sdk.d.ts'], {
      input: archive,
      stdio: ['pipe', 'pipe', 'pipe'],
    });
  } catch (err) {
    throw new SdkShapeError(`could not fetch ${url}: ${String(err.message).split('\n')[0]}`);
  }
  return { dir: join(work, 'package'), from: url, unpacked: true };
}

/**
 * The unpacked bytes must start as every npm tarball does: a tar header named
 * `package/...`. bsdtar decompresses its input again when it looks compressed,
 * which would step round the unpack cap. The `ustar` magic alone is not proof:
 * a gzip header can carry those bytes in its file name field. The leading
 * `package/` is, because no compressed format begins with it.
 */
function isNpmArchive(archive) {
  return (
    archive.length >= 512 &&
    archive.toString('latin1', 0, 8) === 'package/' &&
    archive.toString('latin1', 257, 262) === 'ustar'
  );
}

const VERSION = /^\d+\.\d+\.\d+$/;

/**
 * package.json `version` and `claudeCodeVersion`. Both are printed later, so
 * anything that is not a plain version is refused; the refusal never repeats
 * it, and neither does the JSON error (V8 quotes the text it failed on).
 */
function sdkVersions(text) {
  let pkg;
  try {
    pkg = JSON.parse(text);
  } catch {
    throw new SdkShapeError('the SDK package.json is not valid JSON');
  }
  for (const field of ['version', 'claudeCodeVersion']) {
    if (typeof pkg?.[field] !== 'string' || !VERSION.test(pkg[field])) {
      throw new SdkShapeError(`the SDK package.json has no plain x.y.z ${field}`);
    }
  }
  return pkg;
}

async function mainSdk() {
  const check = process.argv.includes('--check');
  requireSpec();

  const cli = cliVersionUnderTest();
  if (!cli) {
    console.error('CANNOT OBSERVE: no Claude Code version to lock the SDK declarations to.');
    console.error('  Set CC_OUTPUT_KEYS_CLI_VERSION, or install CC where the binary lookup finds it.');
    stop(EXIT_CANNOT_OBSERVE);
  }

  let contract;
  let sdk;
  try {
    sdk = await sdkPackageDir(cli.version);
    const pkgPath = join(sdk.dir, 'package.json');
    const dtsPath = join(sdk.dir, 'sdk.d.ts');
    if (!existsSync(pkgPath) || !existsSync(dtsPath)) {
      throw new SdkShapeError(`${sdk.dir} lacks package.json or sdk.d.ts`);
    }
    const file = { maxBytes: MAX_SDK_FILE_BYTES, unshared: sdk.unpacked };
    const pkg = sdkVersions(readRegularFile(pkgPath, { ...file, label: 'the SDK package.json' }));
    // The version lock: the declarations must be the ones shipped for this CLI.
    if (pkg.claudeCodeVersion !== cli.version) {
      throw new SdkShapeError(
        `SDK ${pkg.version} declares claudeCodeVersion ${pkg.claudeCodeVersion}, ` +
          `the CLI under test is ${cli.version}`,
      );
    }
    sdk.version = pkg.version;
    contract = hookOutputContract(readRegularFile(dtsPath, { ...file, label: 'sdk.d.ts' }));
  } catch (err) {
    // Every failure to read the evidence (shape, JSON, a directory where a
    // file should be, a permission error) is CANNOT-OBSERVE, never exit 1.
    console.error(`CANNOT OBSERVE: ${err.message}`);
    console.error('  Refusing to report a contract derived from SDK declarations that were not read.');
    stop(EXIT_CANNOT_OBSERVE);
  }

  const sourceName = `SDK ${sdk.version} (CC ${cli.version})`;
  const sdkHookEventName = new Set(contract.keys());
  const sdkAdditionalContext = eventsWithField(contract, 'additionalContext');
  console.log(`evidence: ${sourceName}, sdk.d.ts from ${sdk.from}, CLI version from ${cli.from}`);
  console.log(`${sourceName} - hookSpecificOutput union members (hookEventName):`);
  for (const e of [...sdkHookEventName].sort()) console.log(`  ${e}`);
  console.log(`${sourceName} - variants that declare additionalContext:`);
  for (const e of [...sdkAdditionalContext].sort()) console.log(`  ${e}`);

  let generated;
  try {
    generated = await import(pathToFileURL(GENERATED).href + `?t=${process.hrtime.bigint()}`);
  } catch (err) {
    console.error(`CANNOT OBSERVE: failed to import ${GENERATED} - ${err.message}`);
    stop(EXIT_CANNOT_OBSERVE);
  }
  const setOrEmpty = (v) => (v instanceof Set ? v : new Set());
  const reviewedAdditionalContext = setOrEmpty(generated.ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS);
  const schemaAcceptedAdditionalContext = setOrEmpty(generated.ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED);

  // Schema-accepted entries must still be declared; the overlap rule holds as
  // in binary mode. No STALE notice: a declared type is schema-class evidence,
  // the same class as these entries, so it never supersedes them.
  const acSchemaEvidence = inspectAdditionalContextSchemaEvidence({
    schemaAccepted: schemaAcceptedAdditionalContext,
    reviewedExceptions: reviewedAdditionalContext,
    schemaEvents: sdkAdditionalContext,
    corroboratedEvents: new Set(),
  });
  printSchemaEvidence(schemaAcceptedAdditionalContext, sdkAdditionalContext, `the ${sourceName} declared variant`);

  const acDrift = arbitrateSet({
    label: 'EVENTS_WITH_ADDITIONAL_CONTEXT',
    key: 'additionalContext',
    allowed: generated.EVENTS_WITH_ADDITIONAL_CONTEXT,
    binaryEvents: sdkAdditionalContext,
    reviewedExceptions: reviewedAdditionalContext,
    schemaAccepted: schemaAcceptedAdditionalContext,
    sourceName,
    staleNotice: false,
    missingHint: 'The guard would STRIP output the SDK declares on those events.',
    unreviewedHint:
      'Either settle by trace-and-observe and add to ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS,\n' +
      'or remove the entry from EVENTS_WITH_ADDITIONAL_CONTEXT if it is not actually supported.',
    reviewedLogHint: 'CONFIRMED by trace-and-observe (reviewed exception):',
    schemaAcceptedLogHint: 'ACCEPTED BY SCHEMA (schema_accepted):',
  });

  const henDrift = arbitrateSet({
    label: 'EVENTS_WITH_HOOK_EVENT_NAME',
    key: 'hookEventName',
    allowed: generated.EVENTS_WITH_HOOK_EVENT_NAME,
    binaryEvents: sdkHookEventName,
    reviewedExceptions: setOrEmpty(generated.HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS),
    sourceName,
    missingHint: 'The guard would DROP the whole hookSpecificOutput envelope on those events.',
    unreviewedHint:
      'Either settle the event with independent evidence and add it to\n' +
      'HOOK_EVENT_NAME_REVIEWED_EXCEPTIONS, or remove it from EVENTS_WITH_HOOK_EVENT_NAME.',
    reviewedLogHint:
      'CONFIRMED without an SDK union member (reviewed exception,\n' +
      'see spec/cc-output-keys.spec.yml events_with_hook_specific_output_reviewed_exceptions):',
  });

  const keyDrift = arbitrateKeyEvents(
    generated.KEY_EVENTS,
    generated.KEY_EVENTS_REVIEWED_EXCEPTIONS,
    generated.KEY_EVENTS_REVIEWED_EXCLUSIONS,
    contract,
    sourceName,
  );
  reportUnverifiedKeys(setOrEmpty(generated.UNVERIFIED_KEYS), contract, sourceName);
  reportUntrackedKeys(generated, contract, sourceName);

  if (acDrift.cannotObserve || henDrift.cannotObserve || keyDrift.cannotObserve) {
    stop(EXIT_CANNOT_OBSERVE);
  }
  if (acDrift.missing || henDrift.missing || keyDrift.missing) finish(EXIT_DRIFT, check);
  if (acDrift.unreviewed || henDrift.unreviewed || keyDrift.unreviewed || acSchemaEvidence.invalid) {
    finish(EXIT_UNREVIEWED, check);
  }
  console.log(`\nOK: EVENTS_WITH_ADDITIONAL_CONTEXT, EVENTS_WITH_HOOK_EVENT_NAME and KEY_EVENTS`);
  console.log(`match ${sourceName} (every declared pair of a tracked key is listed or excluded on review; every undeclared entry is reviewed).`);
  stop(EXIT_OK);
}

/**
 * KEY_EVENTS against the declared variants, both directions, one key at a
 * time. Only keys KEY_EVENTS tracks are judged: a field the SDK declares and
 * we never track is not drift. A declared (key, event) pair we lack is DRIFT
 * (exit 1: the recorded contract is missing a pair; output-guard.mjs does not
 * read KEY_EVENTS today, so nothing is stripped at runtime). A pair we assert
 * and the SDK does not declare is UNREVIEWED (exit 3) unless
 * KEY_EVENTS_REVIEWED_EXCEPTIONS holds it (settled by a live run). An
 * exception pair that KEY_EVENTS does not assert breaks that module's own
 * rule and is UNREVIEWED too; one the SDK now declares is reported STALE.
 *
 * KEY_EVENTS_REVIEWED_EXCLUSIONS is the other direction: a pair the SDK
 * declares and KEY_EVENTS leaves out on a live run is reported as reviewed,
 * not DRIFT; one the SDK no longer declares is reported STALE. A pair that is
 * both excluded and in KEY_EVENTS is UNREVIEWED (exit 3), and the exclusion
 * changes nothing about how the listed pair itself is judged.
 */
function arbitrateKeyEvents(keyEvents, reviewedExceptions, reviewedExclusions, contract, sourceName) {
  if (!(keyEvents instanceof Map) || keyEvents.size === 0) {
    console.error('CANNOT OBSERVE: KEY_EVENTS is not a non-empty Map.');
    return { cannotObserve: true };
  }
  const reviewed = reviewedExceptions instanceof Map ? reviewedExceptions : new Map();
  const isReviewed = (key, event) => reviewed.get(key)?.has(event) === true;
  const excluded = reviewedExclusions instanceof Map ? reviewedExclusions : new Map();
  const isExcluded = (key, event) => excluded.get(key)?.has(event) === true;
  let missing = false;
  let unreviewed = false;
  let pairs = 0;
  let matched = 0;
  const reviewedPairs = [];
  for (const [key, ours] of [...keyEvents].sort(([a], [b]) => a.localeCompare(b))) {
    const declared = eventsWithField(contract, key);
    pairs += ours.size;
    const lacking = [...declared].filter((e) => !ours.has(e) && !isExcluded(key, e)).sort();
    const undeclared = [...ours].filter((e) => !declared.has(e)).sort();
    matched += ours.size - undeclared.length;
    for (const e of undeclared.filter((x) => isReviewed(key, x))) reviewedPairs.push(`${key} @ ${e}`);
    const open = undeclared.filter((e) => !isReviewed(key, e));
    if (lacking.length > 0) {
      missing = true;
      console.error(`\nDRIFT [KEY_EVENTS / key=${key}]: ${sourceName} declares it on events KEY_EVENTS lacks:`);
      for (const e of lacking) console.error(`  ${e}`);
      console.error('The recorded contract omits a pair the SDK declares. Settle it with a live run, spec first: add the');
      console.error('pair, or record why it is left out in KEY_EVENTS_REVIEWED_EXCLUSIONS.');
    }
    if (open.length > 0) {
      unreviewed = true;
      console.error(`\nUNREVIEWED [KEY_EVENTS / key=${key}]: KEY_EVENTS asserts it on events ${sourceName} does not declare:`);
      for (const e of open) console.error(`  ${e}`);
      console.error('Settle with live evidence and add it to KEY_EVENTS_REVIEWED_EXCEPTIONS, or remove the pair.');
    }
  }

  const orphans = [];
  const stale = [];
  for (const [key, events] of reviewed) {
    for (const e of events) {
      if (!keyEvents.get(key)?.has(e)) orphans.push(`${key} @ ${e}`);
      else if (eventsWithField(contract, key).has(e)) stale.push(`${key} @ ${e}`);
    }
  }
  if (orphans.length > 0) {
    unreviewed = true;
    console.error('\nUNREVIEWED [KEY_EVENTS_REVIEWED_EXCEPTIONS]: pairs KEY_EVENTS does not assert (every exception must be in KEY_EVENTS):');
    for (const p of orphans.sort()) console.error(`  ${p}`);
  }

  const excludedPairs = [];
  const staleExclusions = [];
  const contradictions = [];
  for (const [key, events] of excluded) {
    for (const e of events) {
      if (keyEvents.get(key)?.has(e)) contradictions.push(`${key} @ ${e}`);
      else if (eventsWithField(contract, key).has(e)) excludedPairs.push(`${key} @ ${e}`);
      else staleExclusions.push(`${key} @ ${e}`);
    }
  }
  if (contradictions.length > 0) {
    unreviewed = true;
    console.error('\nUNREVIEWED [KEY_EVENTS_REVIEWED_EXCLUSIONS]: pairs KEY_EVENTS also asserts (a pair is listed or excluded, never both):');
    for (const p of contradictions.sort()) console.error(`  ${p}`);
  }

  console.log(
    `\nKEY_EVENTS: ${pairs} (key, event) pairs asserted / ${matched} declared by ${sourceName} / ${reviewedPairs.length} reviewed exception / ${excludedPairs.length} reviewed exclusion`,
  );
  if (reviewedPairs.length > 0) {
    console.log('\nCONFIRMED by a live run, not declared by the SDK (KEY_EVENTS_REVIEWED_EXCEPTIONS):');
    for (const p of reviewedPairs.sort()) console.log(`  ${p}`);
  }
  if (stale.length > 0) {
    console.log(`\nSTALE [KEY_EVENTS_REVIEWED_EXCEPTIONS]: ${sourceName} now declares these; remove them from the exception list:`);
    for (const p of stale.sort()) console.log(`  ${p}`);
  }
  if (excludedPairs.length > 0) {
    console.log('\nEXCLUDED on a live run, declared by the SDK (KEY_EVENTS_REVIEWED_EXCLUSIONS, reasons in the spec):');
    for (const p of excludedPairs.sort()) console.log(`  ${p}`);
  }
  if (staleExclusions.length > 0) {
    console.log(`\nSTALE [KEY_EVENTS_REVIEWED_EXCLUSIONS]: ${sourceName} no longer declares these; remove them from the exclusion list:`);
    for (const p of staleExclusions.sort()) console.log(`  ${p}`);
  }
  return { missing, unreviewed };
}

/** UNVERIFIED_KEYS stay unverified by policy; print where the SDK declares each. */
function reportUnverifiedKeys(keys, contract, sourceName) {
  if (keys.size === 0) return;
  console.log(`\nUNVERIFIED_KEYS (informational, not judged) as direct fields in ${sourceName}:`);
  for (const key of [...keys].sort()) {
    const where = [...eventsWithField(contract, key)].sort();
    console.log(`  ${key}: ${where.length ? where.join(', ') : '(not a direct field of any variant)'}`);
  }
}

/**
 * Declared keys the recorded contract has no entry for at all. They are not
 * judged (KEY_EVENTS is a list of tracked keys, not of every key), so print
 * them: a new key in the SDK must be visible here even though it passes.
 */
function reportUntrackedKeys(generated, contract, sourceName) {
  const known = new Set(['hookEventName', 'additionalContext']);
  for (const k of generated.KEY_EVENTS instanceof Map ? generated.KEY_EVENTS.keys() : []) known.add(k);
  for (const k of generated.UNVERIFIED_KEYS instanceof Set ? generated.UNVERIFIED_KEYS : []) known.add(k);
  const untracked = new Set([...contract.values()].flatMap((fields) => [...fields]).filter((k) => !known.has(k)));
  if (untracked.size === 0) return;
  console.log(`\nUNTRACKED KEYS (informational, not judged) declared by ${sourceName}, absent from KEY_EVENTS:`);
  for (const key of [...untracked].sort()) {
    console.log(`  ${key}: ${[...eventsWithField(contract, key)].sort().join(', ')}`);
  }
}

/**
 * Validate the distinct evidence classes for additionalContext exemptions.
 * Schema acceptance proves parser shape only. Reviewed exceptions require
 * trace-and-observe evidence, so membership in both classes is contradictory.
 */
function inspectAdditionalContextSchemaEvidence({
  schemaAccepted,
  reviewedExceptions,
  schemaEvents,
  corroboratedEvents,
}) {
  const overlap = [...schemaAccepted].filter((e) => reviewedExceptions.has(e)).sort();
  if (overlap.length > 0) {
    console.error(
      '\nDRIFT [ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED]: entries also appear in ADDITIONAL_CONTEXT_REVIEWED_EXCEPTIONS:',
    );
    for (const e of overlap) console.error(`  ${e}`);
  }

  const missingSchema = [...schemaAccepted].filter((e) => !schemaEvents.has(e)).sort();
  if (missingSchema.length > 0) {
    console.error(
      '\nDRIFT [ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED]: no output-schema additionalContext variant for:',
    );
    for (const e of missingSchema) console.error(`  ${e}`);
  }

  const staleSchema = [...schemaAccepted].filter((e) => corroboratedEvents.has(e)).sort();
  if (staleSchema.length > 0) {
    console.log(
      '\nSTALE [ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED]: schema-accepted entry is now corroborated by binary prose; remove it from the schema-accepted set:',
    );
    for (const e of staleSchema) console.log(`  ${e}`);
  }

  return { invalid: overlap.length > 0 || missingSchema.length > 0 };
}

function printSchemaEvidence(schemaAccepted, schemaEvents, where = 'this binary output-schema variant') {
  console.log('\nSCHEMA EVIDENCE [ADDITIONAL_CONTEXT_SCHEMA_ACCEPTED]:');
  for (const event of [...schemaAccepted].sort()) {
    const verdict = schemaEvents.has(event)
      ? `resolved in ${where}`
      : `MISSING from ${where}`;
    console.log(`  ${event}: ${verdict}`);
  }
}

/**
 * Bidirectional arbitration of one generated Set against binary-derived events.
 * Prints DRIFT lines naming each drifting event and the key under arbitration.
 * Returns flags; caller exits with the highest-severity code across sets.
 *
 * Escape hatches (disjoint by convention):
 *   reviewedExceptions  — trace-and-observe (or equivalent) proof
 *   schemaAccepted      — binary output schema declares the key; NOT traced
 */
function arbitrateSet({
  label,
  key,
  allowed,
  binaryEvents,
  reviewedExceptions,
  schemaAccepted = new Set(),
  missingHint,
  unreviewedHint,
  reviewedLogHint,
  schemaAcceptedLogHint,
  sourceName = 'the binary',
  staleNotice = true,
}) {
  if (!(allowed instanceof Set) || allowed.size === 0) {
    console.error(`CANNOT OBSERVE: ${label} is not a non-empty Set.`);
    return { cannotObserve: true };
  }

  const missing = [...binaryEvents].filter((e) => !allowed.has(e)).sort();
  if (missing.length > 0) {
    console.error(`\nDRIFT [${label} / key=${key}]: ${sourceName} has these events, generated set does not:`);
    for (const e of missing) console.error(`  ${e}`);
    console.error(`\n${missingHint}`);
    console.error('Update spec/cc-output-keys.spec.yml and regenerate.');
  }

  const uncorroborated = [...allowed].filter((e) => !binaryEvents.has(e)).sort();
  const reviewed = uncorroborated.filter((e) => reviewedExceptions.has(e));
  const schemaOk = uncorroborated.filter(
    (e) => !reviewedExceptions.has(e) && schemaAccepted.has(e),
  );
  const unreviewed = uncorroborated.filter(
    (e) => !reviewedExceptions.has(e) && !schemaAccepted.has(e),
  );

  console.log(
    `\n${label}: ${allowed.size} asserted / ${allowed.size - uncorroborated.length} corroborated by ${sourceName} / ${reviewed.length} reviewed exception / ${schemaOk.length} schema-accepted / ${unreviewed.length} unreviewed`,
  );

  if (reviewed.length > 0) {
    console.log(`\n${reviewedLogHint}`);
    for (const e of reviewed) console.log(`  ${e}`);
  }

  if (schemaOk.length > 0 && schemaAcceptedLogHint) {
    console.log(`\n${schemaAcceptedLogHint}`);
    for (const e of schemaOk) console.log(`  ${e}`);
  }

  // Stale escape hatch: listed as exception but the binary now corroborates it.
  const staleReviewed = staleNotice
    ? [...reviewedExceptions].filter((e) => binaryEvents.has(e)).sort()
    : [];
  if (staleReviewed.length > 0) {
    console.log(
      `\nSTALE [${label} / key=${key}]: reviewed exception now corroborated by ${sourceName}; remove from the exception set:`,
    );
    for (const e of staleReviewed) console.log(`  ${e}`);
  }

  if (unreviewed.length > 0) {
    console.error(
      `\nDRIFT [${label} / key=${key}]: generated set has these events, ${sourceName} does not,` +
        ' and they carry no reviewed exception or schema-accepted entry:',
    );
    for (const e of unreviewed) console.error(`  ${e}`);
    console.error(`\n${unreviewedHint}`);
  }

  return {
    missing: missing.length > 0,
    unreviewed: unreviewed.length > 0,
  };
}

// An uncaught exception exits 1, which the workflow reads as DRIFT, a finding
// this run never made. Anything not classified above is CANNOT-OBSERVE.
main().catch((err) => {
  if (err instanceof Stop) {
    process.exitCode = err.code;
    return;
  }
  console.error(`CANNOT OBSERVE: unexpected error, nothing was verified: ${err?.stack ?? err}`);
  process.exitCode = EXIT_CANNOT_OBSERVE;
});
