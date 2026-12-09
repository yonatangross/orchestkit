/**
 * Tests for the pure helpers of the Smart Session ID Generator.
 *
 * No module is mocked. What reads a git HEAD, the id cache or CLAUDE_SESSION_ID (branch mapping,
 * the 24 hour cache, priority, the #1250 JSON-leak guard) is driven through the real hook runner
 * in integration/runner-session-id-and-log-dir.test.ts. Here: the string rules, and the date and
 * time formatters with an injected Date, which a spawned runner cannot be given.
 */

import { describe, it, expect, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';

import {
  getProjectName,
  formatDateComponent,
  formatTimeComponent,
  generateShortHash,
  sanitizeName,
  generateSmartSessionId,
} from '../../lib/session-id-generator.js';

describe('Smart Session ID Generator', () => {
  beforeEach(() => {
    delete process.env.CLAUDE_PROJECT_DIR;
    delete process.env.CLAUDE_SESSION_ID;
    delete process.env.ORCHESTKIT_SESSION_BRANCH;
  });

  describe('getProjectName', () => {
    it('should extract project name from directory path', () => {
      process.env.CLAUDE_PROJECT_DIR = '/Users/test/projects/my-awesome-project';

      expect(getProjectName()).toBe('my-awesome-project');
    });

    it('should sanitize special characters', () => {
      process.env.CLAUDE_PROJECT_DIR = '/path/to/My Project (2024)';

      expect(getProjectName()).toBe('my-project-2024');
    });

    it('should truncate long project names', () => {
      process.env.CLAUDE_PROJECT_DIR = '/path/to/this-is-a-very-long-project-name-that-exceeds-limit';

      expect(getProjectName().length).toBeLessThanOrEqual(20);
    });

    it('should use provided project directory', () => {
      expect(getProjectName('/custom/path/orchestkit')).toBe('orchestkit');
    });

    it('getProjectName falls back to cwd basename when env is JSON (#1250)', () => {
      process.env.CLAUDE_PROJECT_DIR = '{"continue":true,"suppressOutput":true}';

      const name = getProjectName();

      expect(name).not.toContain('{');
      expect(name).not.toContain('"');
    });
  });

  describe('formatDateComponent', () => {
    it('should format date as MMDD', () => {
      expect(formatDateComponent(new Date(2026, 0, 30))).toBe('0130');
    });

    it('should pad single-digit months', () => {
      expect(formatDateComponent(new Date(2026, 4, 5))).toBe('0505');
    });

    it('should handle December', () => {
      expect(formatDateComponent(new Date(2026, 11, 25))).toBe('1225');
    });
  });

  describe('formatTimeComponent', () => {
    it('should format time as HHMM', () => {
      expect(formatTimeComponent(new Date(2026, 0, 30, 17, 45))).toBe('1745');
    });

    it('should pad single-digit hours', () => {
      expect(formatTimeComponent(new Date(2026, 0, 30, 9, 5))).toBe('0905');
    });

    it('should handle midnight', () => {
      expect(formatTimeComponent(new Date(2026, 0, 30, 0, 0))).toBe('0000');
    });
  });

  describe('generateShortHash', () => {
    it('should generate 4-character hex hash', () => {
      const hash = generateShortHash();

      expect(hash).toHaveLength(4);
      expect(hash).toMatch(/^[a-f0-9]{4}$/);
    });

    it('should generate different hashes on subsequent calls', () => {
      // With random component, these should differ
      expect(generateShortHash()).not.toBe(generateShortHash());
    });
  });

  describe('sanitizeName', () => {
    it('should lowercase input', () => {
      expect(sanitizeName('HELLO', 20)).toBe('hello');
    });

    it('should replace spaces with dashes', () => {
      expect(sanitizeName('my project', 20)).toBe('my-project');
    });

    it('should replace special characters with dashes', () => {
      expect(sanitizeName('feat/123_test', 20)).toBe('feat-123-test');
    });

    it('should collapse multiple dashes', () => {
      expect(sanitizeName('a--b---c', 20)).toBe('a-b-c');
    });

    it('should trim leading and trailing dashes', () => {
      expect(sanitizeName('-test-', 20)).toBe('test');
    });

    it('should truncate to max length', () => {
      expect(sanitizeName('this-is-very-long', 10)).toBe('this-is-ve');
    });
  });

  describe('generateSmartSessionId', () => {
    // ORCHESTKIT_SESSION_BRANCH is the branch cache the module itself honours, so no git repo is read.
    it('should generate valid session ID format from the injected date', () => {
      process.env.CLAUDE_PROJECT_DIR = '/path/to/orchestkit';
      process.env.ORCHESTKIT_SESSION_BRANCH = 'main';

      const sessionId = generateSmartSessionId(undefined, new Date(2026, 0, 30, 17, 45));

      expect(sessionId).toMatch(/^orchestkit-main-0130-1745-[a-f0-9]{4}$/);
    });
  });

  // #2970 regression: this module must not spawn a subprocess at all.
  // Asserted STATICALLY: reading the source proves the import is GONE, not merely unexercised.
  it('should not import child_process at all', () => {
    const src = readFileSync(new URL('../../lib/session-id-generator.ts', import.meta.url), 'utf8');

    // Match the IMPORT, not the bare word: a comment may legitimately name the call this replaced.
    const imports = [...src.matchAll(/^import .*? from '([^']+)';$/gm)].map((m) => m[1]);
    expect(imports).not.toContain('node:child_process');
  });
});
