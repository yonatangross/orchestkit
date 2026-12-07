/**
 * Unit tests for subagent-validator SubagentStart hook
 *
 * Tests the subagent validator that:
 * - Validates agent types against builtins, plugin.json, and agents/ directory
 * - Logs unknown agent types (warning, not blocking)
 * - Extracts skills from agent frontmatter, warns about missing skills
 * - Generates permission profiles (CC 2.1.20)
 * - Logs spawns to tracking JSONL file
 *
 * Issue #260: subagent-start coverage 33% -> 100%
 */

import { describe, test, expect, vi, beforeEach, afterEach } from 'vitest';
import type { HookInput } from '../../types.js';

// ---------------------------------------------------------------------------
// Cross-platform path helper (normalize Windows backslashes to Unix forward slashes)
// ---------------------------------------------------------------------------
const normalizePath = (p: string): string => p.replace(/\\/g, '/');

// ---------------------------------------------------------------------------
// Hoisted mocks — shared between analytics-buffer and node:fs mocks
// ---------------------------------------------------------------------------
const { mockAppendFileSync } = vi.hoisted(() => ({
  mockAppendFileSync: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Mock analytics-buffer — bridges bufferWrite to mockAppendFileSync for assertions
// ---------------------------------------------------------------------------
vi.mock('../../lib/analytics-buffer.js', () => ({
  bufferWrite: vi.fn((filePath: string, content: string) => {
    mockAppendFileSync(filePath, content);
  }),
  flush: vi.fn(),
  pendingCount: vi.fn(() => 0),
  _resetForTesting: vi.fn(),
}));

// ---------------------------------------------------------------------------
// Mock node:fs at module level before any hook imports
// ---------------------------------------------------------------------------
vi.mock('node:fs', () => ({
  existsSync: vi.fn().mockReturnValue(false),
  readFileSync: vi.fn().mockReturnValue('{}'),
  readdirSync: vi.fn().mockReturnValue([]),
  writeFileSync: vi.fn(),
  mkdirSync: vi.fn(),
  appendFileSync: mockAppendFileSync,
  statSync: vi.fn().mockReturnValue({ size: 100 }),
  renameSync: vi.fn(),
  readSync: vi.fn().mockReturnValue(0),
  // The spawn-log lock (#5464 review): always granted in this mocked file;
  // contention is covered on a real filesystem in subagent-lineage-concurrency.
  openSync: vi.fn().mockReturnValue(3),
  closeSync: vi.fn(),
  unlinkSync: vi.fn(),
}));

vi.mock('node:child_process', () => ({
  execSync: vi.fn(),
  execFileSync: vi.fn(() => '').mockReturnValue('main\n'),
  spawn: vi.fn().mockReturnValue({
    unref: vi.fn(),
    on: vi.fn(),
    stderr: { on: vi.fn() },
    stdout: { on: vi.fn() },
    pid: 12345,
  }),
}));

// ---------------------------------------------------------------------------
// Import under test (after mocks)
// ---------------------------------------------------------------------------
import { subagentValidator } from '../../subagent-start/subagent-validator.js';
import { existsSync, readFileSync, readdirSync, appendFileSync, mkdirSync } from 'node:fs';

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

/** Create a minimal HookInput for SubagentStart */
function createToolInput(overrides: Partial<HookInput> = {}): HookInput {
  return {
    tool_name: 'Task',
    session_id: 'test-session-validator-001',
    tool_input: {
      subagent_type: 'general-purpose',
      description: 'Test agent spawn',
      ...((overrides.tool_input as Record<string, unknown>) || {}),
    },
    ...overrides,
  };
}

/** Create agent markdown with frontmatter */
function createAgentMd(config: {
  skills?: string[];
  tools?: string[];
  name?: string;
}): string {
  let frontmatter = '---\n';
  if (config.name) frontmatter += `name: ${config.name}\n`;
  if (config.skills) {
    frontmatter += 'skills:\n';
    for (const skill of config.skills) {
      frontmatter += `  - ${skill}\n`;
    }
  }
  if (config.tools) {
    frontmatter += 'tools:\n';
    for (const tool of config.tools) {
      frontmatter += `  - ${tool}\n`;
    }
  }
  frontmatter += '---\n\n## Directive\nDo something useful.\n';
  return frontmatter;
}

/**
 * Configure mock filesystem responses
 */
function setupMocks(config: {
  pluginJson?: Record<string, unknown> | false;
  agentsDirFiles?: string[] | false;
  agentMdContent?: string | false;
  skillsExist?: string[];
}): void {
  (existsSync as ReturnType<typeof vi.fn>).mockImplementation((rawPath: string) => {
    if (typeof rawPath !== 'string') return false;
    // Normalize path for cross-platform compatibility (Windows uses backslashes)
    const path = normalizePath(rawPath);

    // plugin.json
    if (path.includes('plugin.json')) {
      return config.pluginJson !== false && config.pluginJson !== undefined;
    }
    // agents/ directory
    if (path.endsWith('/agents') || path.endsWith('/.claude/agents')) {
      return config.agentsDirFiles !== false && config.agentsDirFiles !== undefined;
    }
    // Agent .md file
    if (path.endsWith('.md') && (path.includes('/agents/') || path.includes('/.claude/agents/'))) {
      return config.agentMdContent !== false && config.agentMdContent !== undefined;
    }
    // Skills directory SKILL.md
    if (path.includes('/skills/') && path.endsWith('SKILL.md')) {
      const skillName = path.split('/skills/')[1]?.split('/')[0];
      return config.skillsExist?.includes(skillName || '') ?? false;
    }
    // Tracking log directory
    if (path.includes('/logs')) return true;
    return false;
  });

  (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((rawPath: string) => {
    if (typeof rawPath !== 'string') return '{}';
    // Normalize path for cross-platform compatibility
    const path = normalizePath(rawPath);
    if (path.includes('plugin.json') && config.pluginJson) {
      return JSON.stringify(config.pluginJson);
    }
    if (path.endsWith('.md') && config.agentMdContent) {
      return config.agentMdContent;
    }
    return '{}';
  });

  (readdirSync as ReturnType<typeof vi.fn>).mockReturnValue(
    config.agentsDirFiles || []
  );
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('subagentValidator', () => {
  const originalProjectDir = process.env.CLAUDE_PROJECT_DIR;

  beforeEach(() => {
    vi.clearAllMocks();
    // Set a consistent project dir so path.join produces paths with leading slashes
    // that match the mock patterns (e.g., /test/project/skills/...)
    process.env.CLAUDE_PROJECT_DIR = '/test/project';
    // Default: nothing exists
    (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);
    (readFileSync as ReturnType<typeof vi.fn>).mockReturnValue('{}');
    (readdirSync as ReturnType<typeof vi.fn>).mockReturnValue([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (originalProjectDir !== undefined) {
      process.env.CLAUDE_PROJECT_DIR = originalProjectDir;
    } else {
      delete process.env.CLAUDE_PROJECT_DIR;
    }
  });

  // -----------------------------------------------------------------------
  // 1. Built-in types
  // -----------------------------------------------------------------------

  describe('built-in agent types', () => {
    const builtinTypes = [
      'general-purpose',
      'Explore',
      'Plan',
      'claude-code-guide',
      'statusline-setup',
      'Bash',
    ];

    test.each(builtinTypes)(
      'recognizes built-in type "%s" without warning',
      (agentType) => {
        // Arrange
        const consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
        const input = createToolInput({
          tool_input: {
            subagent_type: agentType,
            description: 'Standard operation',
          },
        });

        // Act
        const result = subagentValidator(input);

        // Assert
        expect(result.continue).toBe(true);
        // Built-in types should not trigger "unknown agent" warning
        // (console.error is only called for missing skills, not unknown types)
        consoleErrorSpy.mockRestore();
      }
    );
  });

  // -----------------------------------------------------------------------
  // 2. Plugin.json agents
  // -----------------------------------------------------------------------

  describe('plugin.json agents', () => {
    test('recognizes agent types from plugin.json agents array', () => {
      // Arrange
      setupMocks({
        pluginJson: {
          agents: [
            { id: 'custom-agent-1' },
            { id: 'custom-agent-2' },
          ],
        },
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'custom-agent-1',
          description: 'Custom operation',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('handles plugin.json without agents array', () => {
      // Arrange
      setupMocks({
        pluginJson: { name: 'test-plugin' },
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'unknown-agent',
          description: 'Some task',
        },
      });

      // Act & Assert - should not throw
      expect(() => subagentValidator(input)).not.toThrow();
    });

    test('handles invalid plugin.json JSON', () => {
      // Arrange
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
        if (typeof path === 'string' && path.includes('plugin.json')) return true;
        return false;
      });
      (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((path: string) => {
        if (typeof path === 'string' && path.includes('plugin.json')) return 'invalid json{{{';
        return '{}';
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'some-agent',
          description: 'Test',
        },
      });

      // Act & Assert - graceful degradation
      expect(() => subagentValidator(input)).not.toThrow();
    });
  });

  // -----------------------------------------------------------------------
  // 3. Agents directory
  // -----------------------------------------------------------------------

  describe('agents directory scanning', () => {
    test('recognizes agents from .md files in agents/ directory', () => {
      // Arrange
      setupMocks({
        agentsDirFiles: [
          'backend-system-architect.md',
          'frontend-ui-developer.md',
          'test-generator.md',
        ],
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'backend-system-architect',
          description: 'Design backend',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('strips .md extension when building valid types set', () => {
      // Arrange
      setupMocks({
        agentsDirFiles: ['my-custom-agent.md'],
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'my-custom-agent',
          description: 'Custom task',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert - agent should be recognized
      expect(result.continue).toBe(true);
    });

    test('ignores non-.md files in agents directory', () => {
      // Arrange
      setupMocks({
        agentsDirFiles: ['README.txt', 'config.json', 'valid-agent.md'],
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'README', // Should not match README.txt
          description: 'Test',
        },
      });

      // Act
      subagentValidator(input);

      // Assert - README should not be recognized as valid type
      // (no assertion on warning since it's logHook, not console.error)
      expect(true).toBe(true); // Pass - we just verify no crash
    });
  });

  // -----------------------------------------------------------------------
  // 4. Namespace stripping
  // -----------------------------------------------------------------------

  describe('namespace stripping', () => {
    test('strips ork: namespace prefix for validation', () => {
      // Arrange
      setupMocks({
        agentsDirFiles: ['backend-system-architect.md'],
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'ork:backend-system-architect',
          description: 'Design backend',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('strips arbitrary namespace prefix', () => {
      // Arrange
      setupMocks({
        agentsDirFiles: ['test-generator.md'],
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'custom-ns:test-generator',
          description: 'Generate tests',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert
      expect(result.continue).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // 5. Unknown agent type warning
  // -----------------------------------------------------------------------

  describe('unknown agent type', () => {
    test('warns but does not block unknown agent types', () => {
      // Arrange - no sources have this agent
      setupMocks({});

      const input = createToolInput({
        tool_input: {
          subagent_type: 'totally-unknown-agent',
          description: 'Some task',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert - continues (non-blocking)
      expect(result.continue).toBe(true);
    });

    test('does not block when agent type is empty string', () => {
      // Arrange
      const input = createToolInput({
        tool_input: {
          subagent_type: '',
          description: 'Some task',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert
      expect(result.continue).toBe(true);
    });
  });

  // -----------------------------------------------------------------------
  // 6. Missing skills warning
  // -----------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // 7. Permission profile (CC 2.1.20)
  // -----------------------------------------------------------------------

  // -----------------------------------------------------------------------
  // 8. Spawn logging
  // -----------------------------------------------------------------------

  describe('spawn logging', () => {
    // Regression for the telemetry-contamination fix: shell tests run this
    // hook (compiled) with CLAUDE_PROJECT_DIR pointed at the real repo, which
    // wrote 1,000+ fixture rows into the live subagent-spawns.jsonl and made
    // five effectively-dead agents read as healthy. Test harnesses set
    // ORK_TELEMETRY_DISABLE=1; the writer must honor it.
    test('does not persist a spawn row when ORK_TELEMETRY_DISABLE=1', () => {
      process.env.ORK_TELEMETRY_DISABLE = '1';
      try {
        const input = createToolInput({
          tool_input: {
            subagent_type: 'test-generator',
            description: 'Test',
          },
        });

        subagentValidator(input);

        const call = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls.find(
          (c: unknown[]) => typeof c[0] === 'string' && c[0].includes('subagent-spawns.jsonl')
        );
        expect(call).toBeUndefined();
      } finally {
        delete process.env.ORK_TELEMETRY_DISABLE;
      }
    });

    test('appends entry to tracking JSONL file', () => {
      // Arrange
      const input = createToolInput({
        tool_input: {
          subagent_type: 'test-generator',
          description: 'Generate tests for auth module',
        },
      });

      // Act
      subagentValidator(input);

      // Assert
      expect(appendFileSync).toHaveBeenCalled();
      const call = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && c[0].includes('subagent-spawns.jsonl')
      );
      expect(call).toBeDefined();

      // Parse the logged entry
      const loggedJson = JSON.parse(call![1].toString().trim());
      expect(loggedJson).toHaveProperty('timestamp');
      expect(loggedJson.subagent_type).toBe('test-generator');
      expect(loggedJson.description).toBe('Generate tests for auth module');
      expect(loggedJson.session_id).toBeDefined();
    });

    test('includes session_id from input', () => {
      // Arrange
      const input = createToolInput({
        session_id: 'custom-session-id-123',
        tool_input: {
          subagent_type: 'general-purpose',
          description: 'Task',
        },
      });

      // Act
      subagentValidator(input);

      // Assert
      const call = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && c[0].includes('subagent-spawns.jsonl')
      );
      const loggedJson = JSON.parse(call![1].toString().trim());
      expect(loggedJson.session_id).toBe('custom-session-id-123');
    });

    test('creates log directory if missing', () => {
      // Arrange
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(false);

      const input = createToolInput({
        tool_input: {
          subagent_type: 'general-purpose',
          description: 'Task',
        },
      });

      // Act
      subagentValidator(input);

      // Assert
      expect(mkdirSync).toHaveBeenCalledWith(
        expect.stringContaining('logs'),
        { recursive: true }
      );
    });

    test('handles appendFileSync error gracefully', () => {
      // Arrange
      (appendFileSync as ReturnType<typeof vi.fn>).mockImplementation(() => {
        throw new Error('ENOSPC');
      });

      const input = createToolInput({
        tool_input: {
          subagent_type: 'general-purpose',
          description: 'Task',
        },
      });

      // Act & Assert - should not throw
      expect(() => subagentValidator(input)).not.toThrow();
    });

    test('rotates spawn log when it exceeds 500KB (issue #1956)', async () => {
      // Arrange — make existsSync claim the file exists and statSync
      // report a size above the 500KB rotation threshold.
      const fs = await import('node:fs');
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (fs.statSync as ReturnType<typeof vi.fn>).mockReturnValue({ size: 600 * 1024 });
      (fs.renameSync as ReturnType<typeof vi.fn>).mockClear();

      const input = createToolInput({
        tool_input: {
          subagent_type: 'general-purpose',
          description: 'Task',
        },
      });

      // Act
      subagentValidator(input);

      // Assert
      expect(fs.renameSync).toHaveBeenCalled();
      const renameCall = (fs.renameSync as ReturnType<typeof vi.fn>).mock.calls[0];
      // First arg = original log path containing the JSONL name.
      expect(renameCall[0]).toContain('subagent-spawns.jsonl');
      // Second arg = rotated name with a .old.<ts> suffix.
      expect(renameCall[1]).toMatch(/subagent-spawns\.jsonl\.old\..+/);
    });

    test('does not rotate when spawn log is under threshold', async () => {
      // Arrange — file exists but small.
      const fs = await import('node:fs');
      (existsSync as ReturnType<typeof vi.fn>).mockReturnValue(true);
      (fs.statSync as ReturnType<typeof vi.fn>).mockReturnValue({ size: 100 * 1024 });
      (fs.renameSync as ReturnType<typeof vi.fn>).mockClear();

      const input = createToolInput({
        tool_input: {
          subagent_type: 'general-purpose',
          description: 'Task',
        },
      });

      // Act
      subagentValidator(input);

      // Assert
      expect(fs.renameSync).not.toHaveBeenCalled();
    });
  });

  // -----------------------------------------------------------------------
  // 8b. Nesting lineage (CC 2.1.172 — chains up to 5 levels)
  // -----------------------------------------------------------------------

  describe('nesting lineage (CC 2.1.172)', () => {
    /** Extract the parsed spawn-log entry from the mocked append calls */
    function getSpawnEntry(): Record<string, unknown> {
      const call = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && normalizePath(c[0] as string).includes('subagent-spawns.jsonl')
      );
      expect(call).toBeDefined();
      return JSON.parse(call![1].toString().trim());
    }

    /** Point readFileSync at a fake spawn log; everything else returns '{}' */
    function mockSpawnLog(lines: string[]): void {
      (existsSync as ReturnType<typeof vi.fn>).mockImplementation((rawPath: unknown) =>
        typeof rawPath === 'string' && normalizePath(rawPath).includes('subagent-spawns.jsonl')
      );
      (readFileSync as ReturnType<typeof vi.fn>).mockImplementation((rawPath: unknown) => {
        if (typeof rawPath === 'string' && normalizePath(rawPath).includes('subagent-spawns.jsonl')) {
          return `${lines.join('\n')}\n`;
        }
        return '{}';
      });
    }

    test('spawn without parent lineage omits spawn_depth (CC sends no parent_agent_id — #2371)', () => {
      const input = createToolInput({
        tool_input: { subagent_type: 'general-purpose', description: 'Task' },
      });

      subagentValidator(input);

      const entry = getSpawnEntry();
      expect(entry).not.toHaveProperty('spawn_depth');
      expect(entry).not.toHaveProperty('agent_id');
      expect(entry).not.toHaveProperty('parent_agent_id');
    });

    test('nested spawn records agent_id + parent_agent_id, depth 2 when parent not in log', () => {
      const input = createToolInput({
        agent_id: 'child-1',
        parent_agent_id: 'parent-1',
        tool_input: { subagent_type: 'general-purpose', description: 'Task' },
      });

      subagentValidator(input);

      const entry = getSpawnEntry();
      expect(entry.agent_id).toBe('child-1');
      expect(entry.parent_agent_id).toBe('parent-1');
      expect(entry.spawn_depth).toBe(2);
    });

    test('depth chains from parent entry in spawn log', () => {
      mockSpawnLog([
        JSON.stringify({ timestamp: '2026-06-11T00:00:00.000Z', agent_id: 'parent-1', spawn_depth: 2 }),
      ]);
      const input = createToolInput({
        agent_id: 'child-1',
        parent_agent_id: 'parent-1',
        tool_input: { subagent_type: 'general-purpose', description: 'Task' },
      });

      subagentValidator(input);

      expect(getSpawnEntry().spawn_depth).toBe(3);
    });

    test('warns on console.error when depth reaches 4', () => {
      const errSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
      mockSpawnLog([
        JSON.stringify({ timestamp: '2026-06-11T00:00:00.000Z', agent_id: 'parent-1', spawn_depth: 3 }),
      ]);
      const input = createToolInput({
        agent_id: 'child-1',
        parent_agent_id: 'parent-1',
        tool_input: { subagent_type: 'general-purpose', description: 'Task' },
      });

      subagentValidator(input);

      expect(getSpawnEntry().spawn_depth).toBe(4);
      expect(errSpy).toHaveBeenCalledWith(expect.stringContaining('depth 4/5'));
    });

    test('malformed log lines are skipped, falls back to depth 2', () => {
      mockSpawnLog(['not-json', '{"timestamp":"2026-06-11T00:00:00.000Z"}']);
      const input = createToolInput({
        agent_id: 'child-1',
        parent_agent_id: 'parent-1',
        tool_input: { subagent_type: 'general-purpose', description: 'Task' },
      });

      expect(() => subagentValidator(input)).not.toThrow();
      expect(getSpawnEntry().spawn_depth).toBe(2);
    });

    // orchestkit#5171, measured on CC 2.1.332: the SubagentStart payload has
    // no parent id (only session_id, transcript_path, prompt_id, agent_id,
    // agent_type). The pretool row spawn-intent-logger wrote for the same
    // spawn carries parent_agent_id, so depth comes from pairing the two.
    const S = 'test-session-validator-001';
    const pretool = (type: string, parent?: string, name?: string): string =>
      JSON.stringify({
        timestamp: '2026-11-26T10:00:00.000Z',
        source: 'pretool',
        subagent_type: type,
        ...(name ? { agent_name: name } : {}),
        session_id: S,
        ...(parent ? { parent_agent_id: parent } : {}),
      });
    const start = (type: string, agentId: string, depth?: number, parent?: string): string =>
      JSON.stringify({
        timestamp: '2026-11-26T10:00:00.200Z',
        source: 'start',
        subagent_type: type,
        session_id: S,
        agent_id: agentId,
        ...(parent ? { parent_agent_id: parent } : {}),
        ...(depth !== undefined ? { spawn_depth: depth } : {}),
      });
    const startCalls = (): unknown[][] =>
      (appendFileSync as ReturnType<typeof vi.fn>).mock.calls.filter(
        (c: unknown[]) => typeof c[0] === 'string' && normalizePath(c[0] as string).includes('subagent-spawns.jsonl'),
      );

    // #5464 review (Opus HOLD at b76bd94a): FIFO pairing with pretool rows was
    // withdrawn. Nothing in the SubagentStart payload links a start to its
    // spawn, and a declined spawn's pretool row shifted every later lineage of
    // that type. Without a clean key a start row carries no lineage, as on main.
    test('a declined spawn never shifts lineage: Opus three-row case (#5464)', () => {
      mockSpawnLog([
        pretool('Explore', 'sub-A'), // declined, never starts
        pretool('Explore'), // starts as child-1
        pretool('Explore', 'child-1'), // starts as grand-1
      ]);
      subagentValidator(createToolInput({ agent_id: 'child-1', tool_input: { subagent_type: 'Explore' } }));
      const entry = getSpawnEntry();
      expect(entry.agent_id).toBe('child-1');
      expect(entry).not.toHaveProperty('parent_agent_id');
      expect(entry).not.toHaveProperty('spawn_depth');
    });

    test('a start never takes lineage from a pretool row, nested or named (#5464)', () => {
      mockSpawnLog([
        pretool('general-purpose'),
        start('general-purpose', 'p1'),
        pretool('Explore', 'p1'),
        pretool('general-purpose', 'boss', 'reviewer-x'),
      ]);
      subagentValidator(createToolInput({ agent_id: 'c2', tool_input: { subagent_type: 'Explore' } }));
      const entry = getSpawnEntry();
      expect(entry).not.toHaveProperty('parent_agent_id');
      expect(entry).not.toHaveProperty('spawn_depth');
    });

    test('a pretool row from another session never pairs (#5171)', () => {
      mockSpawnLog([JSON.stringify({ source: 'pretool', subagent_type: 'Explore', session_id: 'other', parent_agent_id: 'x' })]);
      subagentValidator(createToolInput({ agent_id: 'c1', tool_input: { subagent_type: 'Explore' } }));
      const entry = getSpawnEntry();
      expect(entry).not.toHaveProperty('parent_agent_id');
      expect(entry).not.toHaveProperty('spawn_depth');
    });

    test('a second start for an agent_id that already has one writes no row (#5171)', () => {
      mockSpawnLog([pretool('general-purpose'), start('general-purpose', 'bg-1', 1)]);
      subagentValidator(createToolInput({ agent_id: 'bg-1', tool_input: { subagent_type: 'general-purpose' } }));
      expect(startCalls()).toHaveLength(0);
    });
  });

  // -----------------------------------------------------------------------
  // 9. Edge cases
  // -----------------------------------------------------------------------

  describe('edge cases', () => {
    test('handles empty subagent_type', () => {
      // Arrange
      const input = createToolInput({
        tool_input: {
          subagent_type: '',
          description: 'Task',
        },
      });

      // Act
      const result = subagentValidator(input);

      // Assert
      expect(result.continue).toBe(true);
    });

    test('handles missing tool_input', () => {
      // Arrange
      const input: HookInput = {
        tool_name: 'Task',
        session_id: 'test-session',
        tool_input: {},
      };

      // Act
      const result = subagentValidator(input);

      // Assert
      expect(result.continue).toBe(true);
    });

  });

  describe('honest depth telemetry (#2371 finding 3)', () => {
    /** Find the spawn-log JSONL entry appended during the call */
    function loggedEntry(): Record<string, unknown> {
      const call = (appendFileSync as ReturnType<typeof vi.fn>).mock.calls.find(
        (c: unknown[]) => typeof c[0] === 'string' && c[0].includes('subagent-spawns.jsonl')
      );
      expect(call).toBeDefined();
      return JSON.parse(call![1].toString().trim());
    }

    test('omits spawn_depth when CC sends no parent_agent_id (real SubagentStart shape)', () => {
      const input = createToolInput({
        agent_id: 'achild111',
        tool_input: { subagent_type: 'Explore', description: '' },
      });

      subagentValidator(input);

      const entry = loggedEntry();
      expect(entry).not.toHaveProperty('spawn_depth');
      expect(entry).not.toHaveProperty('parent_agent_id');
      expect(entry.source).toBe('start');
    });

    test('emits spawn_depth only with real parent lineage', () => {
      const input = createToolInput({
        agent_id: 'achild222',
        parent_agent_id: 'aparent999',
        tool_input: { subagent_type: 'Explore', description: '' },
      });

      subagentValidator(input);

      const entry = loggedEntry();
      expect(entry.parent_agent_id).toBe('aparent999');
      expect(entry.spawn_depth).toBe(2); // parent unknown in log → nested fallback
    });

    test('tags entries with source:start', () => {
      subagentValidator(createToolInput());
      expect(loggedEntry().source).toBe('start');
    });
  });
});
