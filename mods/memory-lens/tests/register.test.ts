/**
 * Unit tests for the shipped hooks module (hooks/register.ts).
 *
 * Drives the real register(on) export with a captured on() and a fake $ shaped
 * like the CC 2.1.283 mods API, then calls the registered hooks directly.
 */

import { describe, test, expect, beforeEach } from 'vitest';
import { register } from '../hooks/register.js';

type Hook = (...args: unknown[]) => Promise<unknown>;

const HOME = '/home/lens-tester';
const CWD = '/work/repo/.worktrees/lane-1';
const MEMDIR = `${HOME}/.claude/projects/-work-repo/memory`;

const FILES: Record<string, string> = {
  [`${MEMDIR}/MEMORY.md`]: '- index line agent-browser agent-browser',
  [`${MEMDIR}/feedback_portless.md`]: '---\nname: feedback_portless\ndescription: portless by default; never open the page yourself with agent-browser\n---\nbody',
  [`${MEMDIR}/project_acme.md`]: '---\nname: project_acme_lane\ndescription: acme roadmap for this week\n---\nbody',
  ...Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`${MEMDIR}/filler_${i}.md`, `---\nname: filler_${i}\ndescription: databases and queues ${i}\n---\n`])),
  [`${HOME}/.claude/memory-lens/private.json`]: JSON.stringify({ clientTerms: ['acme'] }),
  [`${HOME}/.claude/memory-lens/mirror--work-repo.json`]: JSON.stringify({ items: [{ id: 'kb-9', title: 'Deploy runbook for staging', summary: 'staging deploy steps', source: 'kb' }] }),
};

function fake$() {
  const logs: Array<{ text: string; to?: string }> = [];
  const $ = {
    env: { get: async (n: string) => (n === 'HOME' ? HOME : undefined) },
    fs: {
      read: async (p: string) => {
        if (!(p in FILES)) throw new Error(`ENOENT ${p}`);
        return FILES[p];
      },
      list: async (p: string) => {
        const prefix = p.endsWith('/') ? p : p + '/';
        const names = Object.keys(FILES).filter((f) => f.startsWith(prefix) && !f.slice(prefix.length).includes('/'));
        return names.length ? names.map((f) => ({ name: f.slice(prefix.length), kind: 'file' as const })) : null;
      },
    },
    ui: { log: async (text: string, o?: { to?: string }) => void logs.push({ text, to: o?.to }) },
    command: { register: async () => undefined },
    clock: { after: (ms: number, fn: () => void) => { const t = setTimeout(fn, ms); return { cancel: () => clearTimeout(t) }; } },
  };
  return { $, logs };
}

const catches: Record<string, (...args: unknown[]) => unknown> = {};

function capture() {
  const hooks: Record<string, Hook> = {};
  register((event: string, a: unknown, b?: unknown) => {
    hooks[event] = (typeof a === 'function' ? a : b) as Hook;
    // The engine's registration: on() returns an object that takes one .catch.
    return { catch: (handler: (...args: unknown[]) => unknown) => void (catches[event] = handler) };
  });
  return hooks;
}

async function start(hooks: Record<string, Hook>, $: unknown) {
  await hooks['session.start']($, { cwd: CWD }, async (e: unknown) => e);
  // the index builds in the background; the stats command awaits it
  await hooks['command.run']($, { args: 'stats' });
}

describe('memory-lens hooks', () => {
  let hooks: Record<string, Hook>;
  let f: ReturnType<typeof fake$>;
  beforeEach(async () => {
    hooks = capture();
    f = fake$();
    await start(hooks, f.$);
  });

  test('registers the four events', () => {
    expect(Object.keys(hooks).sort()).toEqual(['command.run', 'prompt.submit', 'session.start', 'tool.call']);
  });

  // #4691: prompt.submit and tool.call are gating sites; `claude plugin validate
  // --json` lists them with hasCatch:false unless the registration takes a .catch.
  // Advisory hooks, so the last resort is the event as it would have run, never a
  // deny. A hook that failed before calling next gets next(e) run once by the engine.
  test.each(['prompt.submit', 'tool.call'])('%s carries a .catch that runs the rest of the chain', async (event) => {
    const handler = catches[event];
    expect(handler).toBeTypeOf('function');
    const beneath = { text: 'ran' };
    const next = Object.assign(async () => beneath, { called: false, error: { kind: 'throw' as const, message: 'runtime stopped the hook', budget: 1000 } });
    expect(await handler({}, { text: 'x' }, next)).toBe(beneath);
  });

  // The registration-level .catch must keep what next(e) settled to: a refusal from
  // another mod's guard or the runtime may arrive as a rejection, and the real result
  // is not the hook's to replace. Inside a .catch handler `next` is replay-safe
  // (claude-code's CatchHandler and Caught types).
  const replayOf = (settled: () => Promise<unknown>) =>
    Object.assign(async () => settled(), { called: true, error: { kind: 'throw' as const, message: 'hook failed', budget: 1000 } });
  const PROMPT = { text: 'why not do it yourself with agent-browser' };
  const TOOL = { tool: 'Write', file_path: '/work/repo/src/a.ts' };

  describe.each([
    ['prompt.submit', PROMPT, { drop: 'blocked beneath' }],
    ['tool.call', TOOL, { deny: 'secrets-veil: withheld' }],
  ] as const)('%s .catch keeps what next(e) settled to', (event, e, refusal) => {
    test('1. a rejection from next(e) is not turned into a no-op answer', async () => {
      const boom = new Error('refused beneath: another mod guard');
      await expect(hooks[event](f.$, e, async () => { throw boom })).rejects.toBe(boom);
      const handler = catches[event] as (...a: unknown[]) => unknown;
      await expect(Promise.resolve().then(() => handler(f.$, e, replayOf(() => Promise.reject(boom))))).rejects.toBe(boom);
    });

    test('2. a refusal-shaped value from next(e) passes through unchanged', async () => {
      expect(await hooks[event](f.$, e, async () => refusal)).toEqual(refusal);
      expect(await (catches[event] as (...a: unknown[]) => Promise<unknown>)(f.$, e, replayOf(async () => refusal))).toEqual(refusal);
    });

    test('3. the hook failing after next(e) resolved keeps the real result', async () => {
      const real = { text: 'REAL', result: 'REAL OUTPUT', context: ['kept'] };
      expect(await (catches[event] as (...a: unknown[]) => Promise<unknown>)(f.$, e, replayOf(async () => real))).toBe(real);
    });
  });

  test('a matching prompt gets one context entry and no line in the pane', async () => {
    const r = (await hooks['prompt.submit'](f.$, { text: 'why not do it yourself with agent-browser' }, async (e: unknown) => e)) as { text: string; context: string[] };
    expect(r.text).toBe('why not do it yourself with agent-browser');
    expect(r.context).toHaveLength(1);
    expect(r.context[0]).toContain('feedback_portless');
    expect(r.context[0]).not.toContain('MEMORY.md');
    // pane-noise-1 (2026-11-19): the model gets the context, the person's pane gets nothing drawn.
    // Only a debug log is allowed; `/memory-lens show` still prints a recalled memory on request.
    expect(f.logs.filter((l) => l.to !== 'debug')).toHaveLength(0);
  });

  test('context from an earlier hook is kept, not replaced', async () => {
    const r = (await hooks['prompt.submit'](f.$, { text: 'agent-browser yourself' }, async () => ({ text: 'agent-browser yourself', context: ['earlier'] }))) as { context: string[] };
    expect(r.context[0]).toBe('earlier');
    expect(r.context).toHaveLength(2);
  });

  test('a vague prompt passes through untouched', async () => {
    const r = (await hooks['prompt.submit'](f.$, { text: 'ok continue, fix all' }, async (e: unknown) => e)) as Record<string, unknown>;
    expect(r.context).toBeUndefined();
  });

  test('a dropped prompt is left alone', async () => {
    const drop = { drop: 'no' };
    expect(await hooks['prompt.submit'](f.$, { text: 'agent-browser yourself' }, async () => drop)).toBe(drop);
  });

  test('client memories reach the model but not the screen', async () => {
    const r = (await hooks['prompt.submit'](f.$, { text: 'show me the acme roadmap this week' }, async (e: unknown) => e)) as { context: string[] };
    expect(r.context[0]).toContain('project_acme_lane');
    // nothing is drawn, and no log of any kind (debug included) carries the client name
    expect(f.logs.filter((l) => l.to !== 'debug')).toHaveLength(0);
    expect(f.logs.map((l) => l.text).join('\n')).not.toMatch(/acme/i);
  });

  test('mirrored remote titles are recalled with their store id', async () => {
    const r = (await hooks['prompt.submit'](f.$, { text: 'staging deploy runbook' }, async (e: unknown) => e)) as { context: string[] };
    expect(r.context[0]).toContain('kb id kb-9');
  });

  test('a file tool call is not a query: a Read whose path matches a memory passes through untouched', async () => {
    const res = { text: 'file' };
    const r = await hooks['tool.call'](f.$, { tool: 'Read', file_path: '/work/repo/docs/agent-browser/yourself.md' }, async () => res);
    expect(r).toBe(res);
  });

  test('a task notification, a peer message and a meta prompt recall nothing', async () => {
    for (const origin of [{ kind: 'task-notification' }, { kind: 'peer-send-message' }, { kind: 'scheduled-trigger' }]) {
      const r = (await hooks['prompt.submit'](f.$, { text: 'why not do it yourself with agent-browser', origin }, async (e: unknown) => e)) as Record<string, unknown>;
      expect(r.context).toBeUndefined();
    }
    const meta = (await hooks['prompt.submit'](f.$, { text: 'why not do it yourself with agent-browser', isMeta: true }, async (e: unknown) => e)) as Record<string, unknown>;
    expect(meta.context).toBeUndefined();
    const cmd = (await hooks['prompt.submit'](f.$, { text: '/review agent-browser yourself', command: { name: 'review' } }, async (e: unknown) => e)) as Record<string, unknown>;
    expect(cmd.context).toBeUndefined();
    expect(f.logs.filter((l) => l.to !== 'debug')).toHaveLength(0);
  });

  test("the person's own prompt from the terminal or the desktop app still recalls", async () => {
    for (const kind of ['composer', 'sdk']) {
      await start(hooks, f.$); // a fresh session: recalled memories are not offered twice
      const r = (await hooks['prompt.submit'](f.$, { text: 'why not do it yourself with agent-browser', origin: { kind } }, async (e: unknown) => e)) as { context?: string[] };
      expect(r.context?.[0]).toContain('feedback_portless');
    }
  });

  test('other tools pass through', async () => {
    const res = { stdout: 'x' };
    expect(await hooks['tool.call'](f.$, { tool: 'Bash', command: 'agent-browser yourself' }, async () => res)).toBe(res);
  });

  test('writing a memory re-indexes it for the next prompt', async () => {
    const path = `${MEMDIR}/feedback_new_lesson.md`;
    FILES[path] = '---\nname: feedback_new_lesson\ndescription: zebracorn gates must never skip\n---\n';
    await hooks['tool.call'](f.$, { tool: 'Write', file_path: path }, async () => ({ ok: true }));
    const r = (await hooks['prompt.submit'](f.$, { text: 'zebracorn gates' }, async (e: unknown) => e)) as { context?: string[] };
    expect(r.context?.[0]).toContain('feedback_new_lesson');
    delete FILES[path];
  });

  test('stats and show commands', async () => {
    await hooks['prompt.submit'](f.$, { text: 'acme roadmap this week' }, async (e: unknown) => e);
    const stats = (await hooks['command.run'](f.$, { args: 'stats' })) as { text: string };
    // Claude Code prefixes the plugin name on command output; the text must not repeat it
    expect(stats.text).toMatch(/^33 memories/);
    expect(stats.text).not.toContain('memory-lens:');
    const show = (await hooks['command.run'](f.$, { args: 'show 1' })) as { text: string };
    expect(show.text).toContain('project_acme_lane');
  });

  test('the first prompt waits for an index still building', async () => {
    const h = capture();
    const g = fake$();
    await h['session.start'](g.$, { cwd: CWD }, async (e: unknown) => e);
    // no stats call here: the build has not been awaited yet
    const r = (await h['prompt.submit'](g.$, { text: 'why not do it yourself with agent-browser' }, async (e: unknown) => e)) as { context?: string[] };
    expect(r.context?.[0]).toContain('feedback_portless');
  });

  test('the context travels down the chain before next() runs', async () => {
    let seen: unknown;
    await hooks['prompt.submit'](f.$, { text: 'agent-browser yourself' }, async (e: unknown) => { seen = e; return e; });
    expect((seen as { context?: string[] }).context?.[0]).toContain('feedback_portless');
  });

  test('no memory folder: prompts pass through', async () => {
    const h = capture();
    const g = fake$();
    await h['session.start'](g.$, { cwd: '/nowhere' }, async (e: unknown) => e);
    await h['command.run'](g.$, { args: 'stats' });
    const r = (await h['prompt.submit'](g.$, { text: 'agent-browser yourself' }, async (e: unknown) => e)) as Record<string, unknown>;
    expect(r.context).toBeUndefined();
  });
});
