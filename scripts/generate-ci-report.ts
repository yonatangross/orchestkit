#!/usr/bin/env npx ts-node
/**
 * CI/CD Assessment Dashboard Report Generator
 *
 * Generates an interactive HTML report consolidating all CI pipeline results:
 * - Build status and errors
 * - Test results (pass/fail/skip)
 * - Lint warnings and errors
 * - Security scan findings
 * - Coverage changes
 *
 * Usage:
 *   npx ts-node scripts/generate-ci-report.ts [--output <path>]
 *
 * Environment variables:
 *   CI_BUILD_STATUS     - "success" | "failure"
 *   CI_BUILD_ERRORS     - JSON array of error messages
 *   CI_TEST_RESULTS     - JSON with { passed, failed, skipped, total }
 *   CI_LINT_RESULTS     - JSON with { errors, warnings, files }
 *   CI_SECURITY_RESULTS - the JSON line .github/scripts/osv-counts.sh prints
 *   CI_COVERAGE         - JSON with { lines, functions, branches, statements }
 *   CI_TEST_GATE        - Outcome of the hook tests and coverage step
 *   CI_COMMIT_SHA       - Git commit SHA
 *   CI_BRANCH           - Git branch name
 *   CI_PR_NUMBER        - Pull request number (if applicable)
 *
 * @see https://github.com/yonatangross/orchestkit/issues/317
 */

import { writeFileSync, existsSync, readFileSync } from 'fs';
import { execSync } from 'child_process';
// path module not currently needed

// =============================================================================
// Types
// =============================================================================

interface BuildResult {
  status: 'success' | 'failure' | 'unknown';
  errors: string[];
  warnings: string[];
  duration?: number;
}

interface TestResult {
  gateFailed?: boolean;
  passed: number;
  failed: number;
  skipped: number;
  total: number;
  fileCount?: number;
  failures: Array<{ name: string; error: string; file?: string }>;
  duration?: number;
}

interface LintResult {
  errors: number;
  warnings: number;
  files: number;
  issues: Array<{ file: string; line: number; message: string; severity: 'error' | 'warning' }>;
}

// Two shapes on purpose: without a finished scan there is no count to print, so no code
// path can show 0 for a scan that did not run. Written by .github/scripts/osv-counts.sh.
type SecurityResult =
  | {
      measured: true;
      critical: number;
      high: number;
      medium: number;
      low: number;
      trees: number;
    }
  | { measured: false; reason: string };

interface CoverageResult {
  measured: boolean;
  current: number;
  previous: number;
  delta: number;
  lines: number;
  functions: number;
  branches: number;
  statements: number;
  scope: string;
  files?: Array<{ file: string; coverage: number; delta: number }>;
}

interface CIReport {
  timestamp: string;
  commit: string;
  branch: string;
  prNumber?: number;
  build: BuildResult;
  tests: TestResult;
  testLabel: string;
  lint: LintResult;
  security: SecurityResult;
  securityLabel: string;
  coverage: CoverageResult;
  overallStatus: 'success' | 'warning' | 'failure';
  score: number;
}

// =============================================================================
// Data Collection
// =============================================================================

function getEnvJson<T>(key: string, defaultValue: T): T {
  const value = process.env[key];
  if (!value) return defaultValue;
  try {
    return JSON.parse(value);
  } catch {
    return defaultValue;
  }
}

function collectBuildResults(): BuildResult {
  const status = (process.env.CI_BUILD_STATUS as BuildResult['status']) || 'unknown';
  const errors = getEnvJson<string[]>('CI_BUILD_ERRORS', []);
  const warnings = getEnvJson<string[]>('CI_BUILD_WARNINGS', []);

  // Try to collect from npm run build output
  if (status === 'unknown') {
    try {
      execSync('npm run build 2>&1', { encoding: 'utf-8', timeout: 120000 });
      return { status: 'success', errors: [], warnings: [] };
    } catch (e: any) {
      return {
        status: 'failure',
        errors: [e.message || 'Build failed'],
        warnings: [],
      };
    }
  }

  return { status, errors, warnings };
}

function collectTestResults(): TestResult {
  const envResult = getEnvJson<TestResult>('CI_TEST_RESULTS', {
    passed: 0,
    failed: 0,
    skipped: 0,
    total: 0,
    failures: [],
  });

  // Always recompute total from components (workflow may pass wrong value)
  envResult.total = envResult.passed + envResult.failed + envResult.skipped;
  // A crashed CI run has no counts. Do not replace it with a second test run.
  if (process.env.CI_TEST_GATE) {
    return { ...envResult, gateFailed: process.env.CI_TEST_GATE === 'failure' };
  }
  if (envResult.total > 0) return envResult;

  // Try to collect from npm test output
  try {
    const output = execSync('npm test 2>&1 || true', { encoding: 'utf-8', timeout: 300000 });

    // Parse test output (basic heuristics)
    const passedMatch = output.match(/(\d+)\s*(?:passing|passed)/i);
    const failedMatch = output.match(/(\d+)\s*(?:failing|failed)/i);
    const skippedMatch = output.match(/(\d+)\s*(?:skipped|pending)/i);

    const passed = passedMatch ? parseInt(passedMatch[1], 10) : 0;
    const failed = failedMatch ? parseInt(failedMatch[1], 10) : 0;
    const skipped = skippedMatch ? parseInt(skippedMatch[1], 10) : 0;

    return {
      passed,
      failed,
      skipped,
      total: passed + failed + skipped,
      failures: [],
    };
  } catch {
    return { passed: 0, failed: 0, skipped: 0, total: 0, failures: [] };
  }
}

function collectLintResults(): LintResult {
  const envResult = getEnvJson<LintResult>('CI_LINT_RESULTS', {
    errors: 0,
    warnings: 0,
    files: 0,
    issues: [],
  });

  if (envResult.files > 0) return envResult;

  // Try to run linting
  try {
    const output = execSync('npm run lint 2>&1 || true', { encoding: 'utf-8', timeout: 120000 });

    const errorMatch = output.match(/(\d+)\s*errors?/i);
    const warningMatch = output.match(/(\d+)\s*warnings?/i);

    return {
      errors: errorMatch ? parseInt(errorMatch[1], 10) : 0,
      warnings: warningMatch ? parseInt(warningMatch[1], 10) : 0,
      files: 0,
      issues: [],
    };
  } catch {
    return { errors: 0, warnings: 0, files: 0, issues: [] };
  }
}

// Anything but a complete answer is "not measured": an npm error object, a report with a
// count missing, text that is not JSON, or counts with no tree behind them.
function parseSecurityResults(raw: string): SecurityResult {
  let data: Record<string, unknown> | null = null;
  try {
    data = JSON.parse(raw);
  } catch {
    // handled below: data stays null
  }
  if (data?.measured === false) {
    return { measured: false, reason: String(data.reason ?? 'the scan gave no reason') };
  }
  const count = (key: string): number => {
    const value = data?.[key];
    return typeof value === 'number' && Number.isInteger(value) && value >= 0 ? value : NaN;
  };
  const result = {
    measured: true as const,
    critical: count('critical'),
    high: count('high'),
    medium: count('medium'),
    low: count('low'),
    trees: count('trees'),
  };
  const complete = [result.critical, result.high, result.medium, result.low].every(Number.isInteger);
  if (data?.measured !== true || !complete || !(result.trees > 0)) {
    return { measured: false, reason: 'the scan result was missing or incomplete' };
  }
  return result;
}

function collectSecurityResults(): SecurityResult {
  if (process.env.CI_SECURITY_RESULTS !== undefined) {
    return parseSecurityResults(process.env.CI_SECURITY_RESULTS);
  }
  try {
    const output = execSync('bash .github/scripts/osv-counts.sh', {
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore'],
      timeout: 300000,
    });
    return parseSecurityResults(output);
  } catch {
    return { measured: false, reason: 'the OSV scan could not be started' };
  }
}

// The one wording of the security row: the job summary, the PR comment and the log use it.
function describeSecurity(security: SecurityResult): string {
  if (!security.measured) return `⚠️ not measured (${security.reason})`;
  const { critical, high, medium, low, trees } = security;
  const emoji = critical > 0 ? '❌' : high > 0 ? '⚠️' : '✅';
  const scope = `OSV scan, ${trees} bun.lock tree${trees === 1 ? '' : 's'}`;
  return `${emoji} ${critical} critical, ${high} high, ${medium} medium, ${low} low (${scope})`;
}

function collectCoverageResults(): CoverageResult {
  const defaultResult: CoverageResult = {
    measured: false,
    current: 0,
    previous: 0,
    delta: 0,
    lines: 0,
    functions: 0,
    branches: 0,
    statements: 0,
    scope: 'TypeScript hooks (src/hooks/src/)',
  };

  // Try CI_COVERAGE env var first (detailed format from vitest)
  const envResult = getEnvJson<Partial<CoverageResult>>('CI_COVERAGE', {});

  const { lines, functions, branches, statements } = envResult;
  if (typeof lines === 'number' && typeof functions === 'number' &&
      typeof branches === 'number' && typeof statements === 'number') {
    return {
      ...defaultResult, measured: true, lines, functions, branches, statements,
      current: (lines + functions + branches + statements) / 4,
    };
  }
  // The later advisory suite may have left unrelated files in the workspace.
  if (process.env.CI_TEST_GATE) return defaultResult;

  // Try to read coverage from common locations
  const coveragePaths = [
    'coverage-summary.json',
    'coverage/coverage-summary.json',
    'src/hooks/coverage/coverage-summary.json',
    '.nyc_output/coverage-summary.json',
  ];

  for (const path of coveragePaths) {
    if (existsSync(path)) {
      try {
        const content = readFileSync(path, 'utf-8');
        const data = JSON.parse(content);

        if (data.total) {
          const lines = data.total.lines?.pct || 0;
          const functions = data.total.functions?.pct || 0;
          const branches = data.total.branches?.pct || 0;
          const statements = data.total.statements?.pct || 0;
          const current = (lines + functions + branches + statements) / 4;

          return {
            measured: true,
            current,
            previous: 0,
            delta: 0,
            lines,
            functions,
            branches,
            statements,
            scope: 'TypeScript hooks (src/hooks/src/)',
          };
        }
      } catch {
        continue;
      }
    }
  }

  return defaultResult;
}

function getGitInfo(): { commit: string; branch: string } {
  let commit = process.env.CI_COMMIT_SHA || process.env.GITHUB_SHA || '';
  let branch = process.env.CI_BRANCH || process.env.GITHUB_REF_NAME || '';

  if (!commit) {
    try {
      commit = execSync('git rev-parse HEAD', { encoding: 'utf-8' }).trim();
    } catch {
      commit = 'unknown';
    }
  }

  if (!branch) {
    try {
      branch = execSync('git branch --show-current', { encoding: 'utf-8' }).trim();
    } catch {
      branch = 'unknown';
    }
  }

  return { commit: commit.slice(0, 7), branch };
}

// =============================================================================
// Report Generation
// =============================================================================

const NOT_MEASURED_PENALTY = 10;
// A failed test or coverage gate is never a passing grade.
const GATE_FAILED_MAX_SCORE = 59;

function calculateScore(report: CIReport): number {
  let score = 100;

  // Build failures: -30
  if (report.build.status === 'failure') score -= 30;

  // Test failures: -5 per failure (max -30)
  score -= Math.min(30, report.tests.failed * 5);

  // Skipped tests: -2 per skip (max -20) — skipped tests hide risk
  score -= Math.min(20, report.tests.skipped * 2);

  // Lint errors: -3 per error (max -30)
  score -= Math.min(30, report.lint.errors * 3);

  // Lint warnings: -1 per 3 warnings (max -10)
  score -= Math.min(10, Math.floor(report.lint.warnings / 3));

  // Security issues: -10 critical, -5 high, -2 medium, -1 low.
  // Not measured costs as much as one critical: unknown is never as good as clean.
  if (report.security.measured) {
    score -= report.security.critical * 10;
    score -= report.security.high * 5;
    score -= report.security.medium * 2;
    score -= Math.min(5, report.security.low);
  } else {
    score -= NOT_MEASURED_PENALTY;
  }

  // Coverage scoring (graduated, honest thresholds)
  if (report.coverage.measured) {
    if (report.coverage.current < 50) score -= 25;
    else if (report.coverage.current < 60) score -= 20;
    else if (report.coverage.current < 70) score -= 18;
    else if (report.coverage.current < 80) score -= 12;
    else if (report.coverage.current < 90) score -= 5;
    // 90%+ = no penalty
  }

  // Coverage decrease: -5
  if (report.coverage.delta < -1) score -= 5;

  if (report.tests.gateFailed || report.tests.failed > 0) score = Math.min(score, GATE_FAILED_MAX_SCORE);

  return Math.max(0, Math.min(100, score));
}

function determineOverallStatus(report: CIReport): CIReport['overallStatus'] {
  if (report.build.status === 'failure') return 'failure';
  if (report.tests.gateFailed || report.tests.failed > 0) return 'failure';
  if (report.security.measured && report.security.critical > 0) return 'failure';
  if (report.lint.errors > 0) return 'warning';
  if (!report.security.measured || report.security.high > 0) return 'warning';
  if (report.coverage.measured && report.coverage.current < 70) return 'warning';
  return 'success';
}

function describeTests(tests: TestResult): string {
  if (!tests.total) return 'not measured';
  const parts = [`${tests.passed}/${tests.total} passed`];
  if (tests.failed) parts.push(`${tests.failed} failed`);
  if (tests.skipped) parts.push(`${tests.skipped} skipped`);
  if (tests.fileCount) parts.push(`${tests.fileCount} ${tests.fileCount === 1 ? 'file' : 'files'}`);
  if (tests.gateFailed && !tests.failed) parts.push('test or coverage gate failed');
  return parts.join(', ');
}

function coverageLabel(coverage: CoverageResult): string {
  return coverage.measured ? `${coverage.current.toFixed(1)}%` : 'not measured';
}

function generateReport(): CIReport {
  const { commit, branch } = getGitInfo();
  const security = collectSecurityResults();
  const tests = collectTestResults();

  const report: CIReport = {
    timestamp: new Date().toISOString(),
    commit,
    branch,
    prNumber: process.env.CI_PR_NUMBER ? parseInt(process.env.CI_PR_NUMBER, 10) : undefined,
    build: collectBuildResults(),
    tests,
    testLabel: describeTests(tests),
    lint: collectLintResults(),
    security,
    securityLabel: describeSecurity(security),
    coverage: collectCoverageResults(),
    overallStatus: 'success',
    score: 0,
  };

  report.overallStatus = determineOverallStatus(report);
  report.score = calculateScore(report);

  return report;
}

// =============================================================================
// HTML Generation
// =============================================================================

function securityTile(security: SecurityResult): string {
  if (!security.measured) {
    return `<div class="text-2xl font-bold text-ci-yellow">?</div>
        <div class="text-sm text-gray-400">Vulnerabilities not measured</div>`;
  }
  const { critical, high, medium, low } = security;
  const color = critical > 0 ? 'text-ci-red' : high > 0 ? 'text-ci-yellow' : 'text-ci-green';
  return `<div class="text-2xl font-bold ${color}">
          ${critical + high + medium + low}
        </div>
        <div class="text-sm text-gray-400">Vulnerabilities</div>
        ${critical > 0 ? `<div class="text-xs text-ci-red mt-1">${critical} critical</div>` : ''}
        ${high > 0 ? `<div class="text-xs text-ci-yellow mt-1">${high} high</div>` : ''}`;
}

function securityPanel(security: SecurityResult): string {
  if (!security.measured) {
    return '<p class="text-ci-yellow">The scan did not finish, so this report has no counts: not measured.</p>';
  }
  const cell = (box: string, text: string, value: number, label: string): string =>
    `<div class="p-2 ${box} rounded">
            <div class="text-xl font-bold ${text}">${value}</div>
            <div class="text-xs text-gray-500">${label}</div>
          </div>`;
  return `<div class="grid grid-cols-4 gap-3 text-center">
          ${cell('bg-red-500/10', 'text-ci-red', security.critical, 'Critical')}
          ${cell('bg-yellow-500/10', 'text-ci-yellow', security.high, 'High')}
          ${cell('bg-blue-500/10', 'text-ci-blue', security.medium, 'Medium')}
          ${cell('bg-gray-700', 'text-gray-400', security.low, 'Low')}
        </div>`;
}

function generateHtml(report: CIReport): string {
  const statusColor =
    report.overallStatus === 'success'
      ? '#10B981'
      : report.overallStatus === 'warning'
        ? '#F59E0B'
        : '#EF4444';

  const statusEmoji =
    report.overallStatus === 'success' ? '✅' : report.overallStatus === 'warning' ? '⚠️' : '❌';

  const grade =
    report.score >= 90
      ? 'A'
      : report.score >= 80
        ? 'B'
        : report.score >= 70
          ? 'C'
          : report.score >= 60
            ? 'D'
            : 'F';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8">
  <meta name="viewport" content="width=device-width, initial-scale=1.0">
  <title>CI Report - ${report.branch}@${report.commit}</title>
  <script src="https://cdn.tailwindcss.com"></script>
  <script>
    tailwind.config = {
      darkMode: 'class',
      theme: {
        extend: {
          colors: {
            'ci-green': '#10B981',
            'ci-yellow': '#F59E0B',
            'ci-red': '#EF4444',
            'ci-blue': '#3B82F6',
          }
        }
      }
    }
  </script>
  <style>
    @keyframes fadeIn { from { opacity: 0; transform: translateY(10px); } to { opacity: 1; transform: translateY(0); } }
    .fade-in { animation: fadeIn 0.3s ease-out forwards; }
    .card-hover { transition: all 0.2s ease; }
    .card-hover:hover { transform: translateY(-2px); box-shadow: 0 10px 40px -10px rgba(0,0,0,0.3); }
  </style>
</head>
<body class="bg-gray-950 text-gray-100 min-h-screen">
  <div class="max-w-6xl mx-auto px-4 py-8">

    <!-- Header -->
    <header class="mb-8">
      <div class="flex items-center justify-between">
        <div>
          <h1 class="text-3xl font-bold">CI Assessment Report</h1>
          <p class="text-gray-400 mt-1">
            <code class="bg-gray-800 px-2 py-0.5 rounded">${report.branch}</code>
            @ <code class="bg-gray-800 px-2 py-0.5 rounded">${report.commit}</code>
            ${report.prNumber ? `• PR #${report.prNumber}` : ''}
          </p>
          <p class="text-gray-500 text-sm mt-1">${new Date(report.timestamp).toLocaleString()}</p>
        </div>
        <div class="text-right">
          <div class="text-5xl font-bold" style="color: ${statusColor}">${report.score}</div>
          <div class="text-sm text-gray-500">Score (Grade ${grade})</div>
          <div class="text-2xl mt-1">${statusEmoji} ${report.overallStatus.toUpperCase()}</div>
        </div>
      </div>
    </header>

    <!-- Summary Cards -->
    <div class="grid grid-cols-5 gap-4 mb-8">
      <!-- Build -->
      <div class="bg-gray-900 rounded-xl p-4 border border-gray-800 card-hover">
        <div class="text-2xl font-bold ${report.build.status === 'success' ? 'text-ci-green' : 'text-ci-red'}">
          ${report.build.status === 'success' ? '✓' : '✗'}
        </div>
        <div class="text-sm text-gray-400">Build</div>
        ${report.build.errors.length > 0 ? `<div class="text-xs text-ci-red mt-1">${report.build.errors.length} errors</div>` : ''}
      </div>

      <!-- Tests -->
      <div class="bg-gray-900 rounded-xl p-4 border border-gray-800 card-hover">
        <div class="text-2xl font-bold ${report.tests.gateFailed || report.tests.failed > 0 ? 'text-ci-red' : 'text-ci-green'}">
          ${report.tests.total ? `${report.tests.passed}/${report.tests.total}` : 'not measured'}
        </div>
        <div class="text-sm text-gray-400">Hook tests passed</div>
        ${report.tests.gateFailed && !report.tests.failed ? '<div class="text-xs text-ci-red">Test or coverage gate failed</div>' : ''}
        ${report.tests.failed > 0 ? `<div class="text-xs text-ci-red mt-1">${report.tests.failed} failed</div>` : ''}
        ${report.tests.skipped > 0 ? `<div class="text-xs text-ci-yellow mt-1">${report.tests.skipped} skipped</div>` : ''}
      </div>

      <!-- Lint -->
      <div class="bg-gray-900 rounded-xl p-4 border border-gray-800 card-hover">
        <div class="text-2xl font-bold ${report.lint.errors > 0 ? 'text-ci-red' : report.lint.warnings > 0 ? 'text-ci-yellow' : 'text-ci-green'}">
          ${report.lint.errors + report.lint.warnings}
        </div>
        <div class="text-sm text-gray-400">Lint Issues</div>
        ${report.lint.errors > 0 ? `<div class="text-xs text-ci-red mt-1">${report.lint.errors} errors</div>` : ''}
        ${report.lint.warnings > 0 ? `<div class="text-xs text-ci-yellow mt-1">${report.lint.warnings} warnings</div>` : ''}
      </div>

      <!-- Security -->
      <div class="bg-gray-900 rounded-xl p-4 border border-gray-800 card-hover">
        ${securityTile(report.security)}
      </div>

      <!-- Coverage -->
      <div class="bg-gray-900 rounded-xl p-4 border border-gray-800 card-hover">
        <div class="text-2xl font-bold ${report.coverage.current >= 90 ? 'text-ci-green' : report.coverage.current >= 70 ? 'text-ci-yellow' : 'text-ci-red'}">
          ${coverageLabel(report.coverage)}
        </div>
        <div class="text-sm text-gray-400">Coverage (hooks only)</div>
        ${report.coverage.delta !== 0 ? `<div class="text-xs ${report.coverage.delta >= 0 ? 'text-ci-green' : 'text-ci-red'} mt-1">${report.coverage.delta >= 0 ? '+' : ''}${report.coverage.delta.toFixed(1)}%</div>` : ''}
      </div>
    </div>

    <!-- Coverage Details (Full Width) -->
    ${
      report.coverage.measured
        ? `
    <div class="bg-gray-900 rounded-xl p-6 border border-gray-800 mb-6">
      <h2 class="text-lg font-semibold mb-4">📊 Coverage Breakdown (vitest + @vitest/coverage-v8)</h2>
      <div class="grid grid-cols-4 gap-4">
        <!-- Lines -->
        <div>
          <div class="flex justify-between mb-1">
            <span class="text-sm text-gray-400">Lines</span>
            <span class="text-sm font-medium ${report.coverage.lines >= 90 ? 'text-ci-green' : report.coverage.lines >= 70 ? 'text-ci-yellow' : 'text-ci-red'}">${report.coverage.lines.toFixed(1)}%</span>
          </div>
          <div class="w-full bg-gray-700 rounded-full h-3">
            <div class="${report.coverage.lines >= 90 ? 'bg-ci-green' : report.coverage.lines >= 70 ? 'bg-ci-yellow' : 'bg-ci-red'} h-3 rounded-full transition-all" style="width: ${Math.min(100, report.coverage.lines)}%"></div>
          </div>
        </div>
        <!-- Functions -->
        <div>
          <div class="flex justify-between mb-1">
            <span class="text-sm text-gray-400">Functions</span>
            <span class="text-sm font-medium ${report.coverage.functions >= 90 ? 'text-ci-green' : report.coverage.functions >= 70 ? 'text-ci-yellow' : 'text-ci-red'}">${report.coverage.functions.toFixed(1)}%</span>
          </div>
          <div class="w-full bg-gray-700 rounded-full h-3">
            <div class="${report.coverage.functions >= 90 ? 'bg-ci-green' : report.coverage.functions >= 70 ? 'bg-ci-yellow' : 'bg-ci-red'} h-3 rounded-full transition-all" style="width: ${Math.min(100, report.coverage.functions)}%"></div>
          </div>
        </div>
        <!-- Branches -->
        <div>
          <div class="flex justify-between mb-1">
            <span class="text-sm text-gray-400">Branches</span>
            <span class="text-sm font-medium ${report.coverage.branches >= 90 ? 'text-ci-green' : report.coverage.branches >= 70 ? 'text-ci-yellow' : 'text-ci-red'}">${report.coverage.branches.toFixed(1)}%</span>
          </div>
          <div class="w-full bg-gray-700 rounded-full h-3">
            <div class="${report.coverage.branches >= 90 ? 'bg-ci-green' : report.coverage.branches >= 70 ? 'bg-ci-yellow' : 'bg-ci-red'} h-3 rounded-full transition-all" style="width: ${Math.min(100, report.coverage.branches)}%"></div>
          </div>
        </div>
        <!-- Statements -->
        <div>
          <div class="flex justify-between mb-1">
            <span class="text-sm text-gray-400">Statements</span>
            <span class="text-sm font-medium ${report.coverage.statements >= 90 ? 'text-ci-green' : report.coverage.statements >= 70 ? 'text-ci-yellow' : 'text-ci-red'}">${report.coverage.statements.toFixed(1)}%</span>
          </div>
          <div class="w-full bg-gray-700 rounded-full h-3">
            <div class="${report.coverage.statements >= 90 ? 'bg-ci-green' : report.coverage.statements >= 70 ? 'bg-ci-yellow' : 'bg-ci-red'} h-3 rounded-full transition-all" style="width: ${Math.min(100, report.coverage.statements)}%"></div>
          </div>
        </div>
      </div>
      <div class="mt-4 text-xs text-gray-500">
        Thresholds: <span class="text-ci-green">≥90% Good</span> • <span class="text-ci-yellow">≥70% Warning</span> • <span class="text-ci-red">&lt;70% Needs Improvement</span>
      </div>
    </div>
    `
        : ''
    }

    <!-- Details Sections -->
    <div class="grid grid-cols-2 gap-6">

      <!-- Build Details -->
      <div class="bg-gray-900 rounded-xl p-6 border border-gray-800">
        <h2 class="text-lg font-semibold mb-4">Build Status</h2>
        ${
          report.build.status === 'success'
            ? '<div class="text-ci-green">Build completed successfully</div>'
            : `
          <div class="space-y-2">
            ${report.build.errors.map((e) => `<div class="p-3 bg-red-500/10 border border-red-500/30 rounded text-sm text-red-300"><code>${e}</code></div>`).join('')}
          </div>
        `
        }
      </div>

      <!-- Test Details -->
      <div class="bg-gray-900 rounded-xl p-6 border border-gray-800">
        <h2 class="text-lg font-semibold mb-4">Test Results</h2>
        <div class="space-y-2">
          <div class="flex justify-between">
            <span class="text-gray-400">Passed</span>
            <span class="text-ci-green font-medium">${report.tests.passed}</span>
          </div>
          <div class="flex justify-between">
            <span class="text-gray-400">Failed</span>
            <span class="${report.tests.failed > 0 ? 'text-ci-red' : 'text-gray-400'} font-medium">${report.tests.failed}</span>
          </div>
          <div class="flex justify-between">
            <span class="text-gray-400">Skipped</span>
            <span class="${report.tests.skipped > 0 ? 'text-ci-yellow' : 'text-gray-400'} font-medium">${report.tests.skipped}</span>
          </div>
          <div class="w-full bg-gray-700 rounded-full h-2 mt-3">
            <div class="bg-ci-green h-2 rounded-full" style="width: ${report.tests.total > 0 ? (report.tests.passed / report.tests.total) * 100 : 0}%"></div>
          </div>
        </div>
      </div>

      <!-- Security Details -->
      <div class="bg-gray-900 rounded-xl p-6 border border-gray-800">
        <h2 class="text-lg font-semibold mb-4">Security Scan</h2>
        ${securityPanel(report.security)}
      </div>

      <!-- Lint Details -->
      <div class="bg-gray-900 rounded-xl p-6 border border-gray-800">
        <h2 class="text-lg font-semibold mb-4">Lint Results</h2>
        ${
          report.lint.errors + report.lint.warnings === 0
            ? '<div class="text-ci-green">No lint issues found</div>'
            : `
          <div class="space-y-2">
            <div class="flex justify-between">
              <span class="text-gray-400">Errors</span>
              <span class="${report.lint.errors > 0 ? 'text-ci-red' : 'text-gray-400'} font-medium">${report.lint.errors}</span>
            </div>
            <div class="flex justify-between">
              <span class="text-gray-400">Warnings</span>
              <span class="${report.lint.warnings > 0 ? 'text-ci-yellow' : 'text-gray-400'} font-medium">${report.lint.warnings}</span>
            </div>
          </div>
        `
        }
      </div>

    </div>

    <!-- Footer -->
    <footer class="mt-8 pt-6 border-t border-gray-800 text-center text-gray-500 text-sm">
      Generated by OrchestKit CI Report Generator • ${new Date().toISOString()}
    </footer>

  </div>
</body>
</html>`;
}

// =============================================================================
// Markdown Generation (for GitHub Job Summary)
// =============================================================================

function generateMarkdown(report: CIReport): string {
  const statusEmoji =
    report.overallStatus === 'success' ? '✅' : report.overallStatus === 'warning' ? '⚠️' : '❌';

  const grade =
    report.score >= 90
      ? 'A'
      : report.score >= 80
        ? 'B'
        : report.score >= 70
          ? 'C'
          : report.score >= 60
            ? 'D'
            : 'F';

  const buildEmoji = report.build.status === 'success' ? '✅' : '❌';
  const testEmoji = report.tests.gateFailed || report.tests.failed > 0 ? '❌' : '✅';
  const lintEmoji = report.lint.errors > 0 ? '❌' : report.lint.warnings > 0 ? '⚠️' : '✅';
  const covEmoji =
    report.coverage.current >= 90 ? '✅' : report.coverage.current >= 70 ? '⚠️' : '❌';

  // Score breakdown — show what got deducted
  const deductions: string[] = [];
  if (report.build.status === 'failure') deductions.push('Build failure: -30');
  if (report.tests.failed > 0)
    deductions.push(`${report.tests.failed} test failures: -${Math.min(30, report.tests.failed * 5)}`);
  if (report.tests.skipped > 0)
    deductions.push(`${report.tests.skipped} skipped tests: -${Math.min(20, report.tests.skipped * 2)}`);
  if (report.lint.errors > 0)
    deductions.push(`${report.lint.errors} lint errors: -${Math.min(30, report.lint.errors * 3)}`);
  if (report.lint.warnings > 0) {
    const penalty = Math.min(10, Math.floor(report.lint.warnings / 3));
    if (penalty > 0) deductions.push(`${report.lint.warnings} lint warnings: -${penalty}`);
  }
  if (report.tests.gateFailed || report.tests.failed > 0) deductions.push(`Test or coverage gate failed: at most ${GATE_FAILED_MAX_SCORE}`);
  if (report.security.measured) {
    const { critical, high, medium, low } = report.security;
    if (critical > 0) deductions.push(`${critical} critical vulns: -${critical * 10}`);
    if (high > 0) deductions.push(`${high} high vulns: -${high * 5}`);
    if (medium > 0) deductions.push(`${medium} medium vulns: -${medium * 2}`);
    if (low > 0) deductions.push(`${low} low vulns: -${Math.min(5, low)}`);
  } else {
    deductions.push(`Security not measured: -${NOT_MEASURED_PENALTY}`);
  }
  if (report.coverage.measured && report.coverage.current < 90) {
    const covPenalty =
      report.coverage.current < 50
        ? 25
        : report.coverage.current < 60
          ? 20
          : report.coverage.current < 70
            ? 18
            : report.coverage.current < 80
              ? 12
              : 5;
    deductions.push(`Coverage ${coverageLabel(report.coverage)} (< 90%): -${covPenalty}`);
  }
  if (report.coverage.delta < -1)
    deductions.push(`Coverage decreased ${report.coverage.delta.toFixed(1)}%: -5`);

  const scoreBreakdown =
    deductions.length > 0
      ? `\n<details>\n<summary>Score breakdown</summary>\n\nStarting from 100:\n${deductions.map((d) => `- ${d}`).join('\n')}\n\n**Final: ${report.score}/100**\n</details>\n`
      : '';

  const coverageTable =
    report.coverage.measured
      ? `\n### Coverage Breakdown\n\n| Metric | Coverage | Status |\n|--------|----------|--------|\n| Lines | ${report.coverage.lines.toFixed(1)}% | ${report.coverage.lines >= 80 ? '✅' : report.coverage.lines >= 60 ? '⚠️' : '❌'} |\n| Functions | ${report.coverage.functions.toFixed(1)}% | ${report.coverage.functions >= 80 ? '✅' : report.coverage.functions >= 60 ? '⚠️' : '❌'} |\n| Branches | ${report.coverage.branches.toFixed(1)}% | ${report.coverage.branches >= 80 ? '✅' : report.coverage.branches >= 60 ? '⚠️' : '❌'} |\n| Statements | ${report.coverage.statements.toFixed(1)}% | ${report.coverage.statements >= 80 ? '✅' : report.coverage.statements >= 60 ? '⚠️' : '❌'} |\n`
      : '';

  return `## ${statusEmoji} CI Assessment Report

**Score:** ${report.score}/100 (Grade ${grade}) | **Status:** ${report.overallStatus.toUpperCase()}
**Branch:** \`${report.branch}\` @ \`${report.commit}\`${report.prNumber ? ` | PR #${report.prNumber}` : ''}

| Check | Result |
|-------|--------|
| Build | ${buildEmoji} ${report.build.status === 'success' ? 'Passed' : 'Failed'} |
| Hook tests | ${testEmoji} ${report.testLabel} |
| Lint | ${lintEmoji} ${report.lint.errors} errors, ${report.lint.warnings} warnings |
| Security | ${report.securityLabel} |
| Coverage | ${covEmoji} ${coverageLabel(report.coverage)} (hooks only) |
${coverageTable}${scoreBreakdown}
---
*Generated by OrchestKit CI Report • vitest + @vitest/coverage-v8*
`;
}

// =============================================================================
// Main
// =============================================================================

function main() {
  const args = process.argv.slice(2);
  const outputIndex = args.indexOf('--output');
  const outputPath =
    outputIndex !== -1 && args[outputIndex + 1]
      ? args[outputIndex + 1]
      : 'ci-report.html';

  console.log('Collecting CI results...');
  const report = generateReport();

  console.log(`\nCI Report Summary:`);
  console.log(`  Status: ${report.overallStatus.toUpperCase()}`);
  console.log(`  Score: ${report.score}/100`);
  console.log(`  Build: ${report.build.status}`);
  console.log(`  Tests: ${report.testLabel}`);
  console.log(`  Lint: ${report.lint.errors} errors, ${report.lint.warnings} warnings`);
  console.log(`  Security: ${report.securityLabel}`);
  console.log(`  Coverage: ${coverageLabel(report.coverage)}`);

  console.log(`\nGenerating HTML report...`);
  const html = generateHtml(report);
  writeFileSync(outputPath, html);
  console.log(`Report written to: ${outputPath}`);

  // Output JSON for programmatic use
  const jsonPath = outputPath.replace('.html', '.json');
  writeFileSync(jsonPath, JSON.stringify(report, null, 2));
  console.log(`JSON data written to: ${jsonPath}`);

  // Output Markdown for GitHub Job Summary
  console.log(`\nGenerating Markdown summary...`);
  const markdown = generateMarkdown(report);
  const mdPath = outputPath.replace('.html', '.md');
  writeFileSync(mdPath, markdown);
  console.log(`Markdown summary written to: ${mdPath}`);

  // Exit with appropriate code
  if (report.overallStatus === 'failure') {
    process.exit(1);
  }
}

main();
