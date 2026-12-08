import { mkdirSync, mkdtempSync, rmSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { guards } from '../../pretool/guards.js';
import type { HookInput } from '../../types.js';

// A worktree outside every temp directory, so "outside the worktree" is real.
const base = mkdtempSync(join(process.cwd(), '.guard-test-'));
const repo = join(base, 'repo');
mkdirSync(join(repo, '.git'), { recursive: true });
mkdirSync(join(repo, 'build'), { recursive: true });
beforeAll(() => {
  vi.stubEnv('CLAUDE_PROJECT_DIR', repo);
});
afterAll(() => rmSync(base, { recursive: true, force: true }));

// Joined at run time so this file holds no secret shaped literal.
const KEY = ['ghp', 'a'.repeat(36)].join('_');

function decide(tool_name: string, tool_input: Record<string, string>): string {
  const input = { tool_name, tool_input, cwd: repo, project_dir: repo, session_id: 's' } as unknown as HookInput;
  return guards(input).hookSpecificOutput?.permissionDecision ?? 'allow';
}
const bash = (command: string): string => decide('Bash', { command });

describe('destructive guard', () => {
  it.each([
    `rm -rf ${join(base, 'other')}`,
    'rm -rf ~/Documents',
    'rm -rf "$HOME/x"',
    'sudo rm -r /etc/hosts.d',
    'rm -rf ..',
    'rm -rf .',
    'cd .. && rm -rf repo',
    'rm -rf /',
    'bash -c "rm -rf ~/x"',
    'terraform destroy -auto-approve',
    'terraform -chdir=infra apply -destroy',
    'tofu destroy',
    'op item delete abc --vault Dev',
    'rm .env.production',
  ])('denies %s', (command) => {
    expect(bash(command)).toBe('deny');
  });

  it.each([
    'rm -rf build',
    'rm -rf ./build/*',
    'rm -rf /tmp/scratch-123',
    'rm -rf "$TMPDIR/x"',
    'rm file.txt',
    'rm -rf "$DIR"',
    'rm -rf $(cat target)',
    'cd "$SOMEWHERE" && rm -rf out',
    'echo "rm -rf ~/x"',
    "cat > notes.md <<'EOF'\nterraform destroy\nrm -rf /\nEOF",
    '# rm -rf /',
    'echo "unterminated',
    'terraform plan -destroy',
    'op item get abc',
    'cat .env.production',
    'git status',
  ])('allows %s', (command) => {
    expect(bash(command)).toBe('allow');
  });

  it.each(["sed -i '' s/a/b/ .env.production", 'echo X=1 >> .env.prod', 'vercel env rm API_URL production'])('asks for %s', (command) => {
    expect(bash(command)).toBe('ask');
  });

  it('asks before a Write to a production env file', () => {
    expect(decide('Write', { file_path: join(repo, '.env.production'), content: 'X=1' })).toBe('ask');
    expect(decide('Write', { file_path: join(repo, '.env.example'), content: 'X=1' })).toBe('allow');
  });
});

describe('a shell that left the project', () => {
  it('does not turn the home directory into the worktree', () => {
    const home = homedir();
    const input = { tool_name: 'Bash', tool_input: { command: 'rm -rf Documents' }, cwd: home, project_dir: home, session_id: 's' } as unknown as HookInput;
    expect(guards(input).hookSpecificOutput?.permissionDecision).toBe('deny');
  });
});

describe('secret guard', () => {
  it.each([`echo ${KEY}`, `printf '%s' ${KEY} > .env`, 'echo $GITHUB_TOKEN', 'echo "key: ${API_KEY}"', 'printenv AWS_SECRET_ACCESS_KEY'])('denies %s', (command) => {
    expect(bash(command)).toBe('deny');
  });

  it.each([
    'echo "$GITHUB_TOKEN" | docker login --password-stdin ghcr.io',
    'echo $GITHUB_TOKEN > "$TMPDIR/t"',
    "echo '$GITHUB_TOKEN'",
    'echo ${GITHUB_TOKEN:+set}',
    'test -n "$GITHUB_TOKEN"',
    `curl -H "Authorization: token ${KEY}" https://api.github.com`,
  ])('allows %s', (command) => {
    expect(bash(command)).toBe('allow');
  });

  it('denies a key written into a source file and skips docs and fixtures', () => {
    expect(decide('Write', { file_path: '/r/src/a.ts', content: `const k = "${KEY}"` })).toBe('deny');
    expect(decide('Edit', { file_path: '/r/src/a.ts', new_string: KEY })).toBe('deny');
    expect(decide('Write', { file_path: '/r/README.md', content: KEY })).toBe('allow');
    expect(decide('Write', { file_path: '/r/__tests__/a.ts', content: KEY })).toBe('allow');
  });

  it('denies a hard coded assignment and a private key header', () => {
    expect(decide('Write', { file_path: '/r/a.ts', content: 'api_key = "abcdefghijklmnopqrstuv"' })).toBe('deny');
    expect(decide('Write', { file_path: '/r/a.pem', content: ['-----BEGIN', 'RSA PRIVATE KEY-----'].join(' ') })).toBe('deny');
  });
});
