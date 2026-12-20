/**
 * The first reading of walkRuns spends what main's walk spent before #5688 added a second one, to the unit. One
 * unit more and a command near the limit is asked about where main denies it. The numbers come from main's own
 * walk: `node scripts/ci/guard-verdict-diff.mjs --write-pins` writes them. Run it when the corpus changes.
 */
import { describe, expect, it } from 'vitest';
import { LIMITS, type Sink, walkRuns } from '../../lib/shell-runs.js';
import pins from '../fixtures/first-reading-pins.json' with { type: 'json' };
import { NEAR_LIMIT_WORDS, nearWorkLimit } from '../fixtures/near-limit-commands.js';
import { SHELL_SHAPES } from '../fixtures/shell-shape-corpus.js';

const SILENT: Sink = { run() {}, unreadable() {}, limit() {}, enter() {}, leave() {} };
// Only work may stop the walk, not the load of the machine.
const limits = { ...LIMITS, deadline: Number.POSITIVE_INFINITY };
const spend = (command: string): string => {
  const { work, runs, complete } = walkRuns(command, SILENT, limits);
  return `${work} ${runs} ${complete}`;
};

describe('the first reading spends the work of main (#5688)', () => {
  it('over every row of the shape corpus', () => {
    expect(Object.fromEntries(SHELL_SHAPES.map(({ name, command }) => [name, spend(command)]))).toEqual(pins.corpus);
  }, 30_000);

  it('over commands on both sides of the work limit', () => {
    const spent = Object.fromEntries(NEAR_LIMIT_WORDS.map((words) => [words, spend(nearWorkLimit(words))]));
    expect(spent).toEqual(pins.nearLimit);
    // The set crosses the limit, or it would prove nothing.
    expect(new Set(Object.values(spent).map((line) => line.split(' ')[2]))).toEqual(new Set(['true', 'false']));
  }, 30_000);
});
