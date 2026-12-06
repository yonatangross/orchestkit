/**
 * Subagent Quality Gate - SubagentStop Hook
 * CC 2.1.7 Compliant: includes continue field in all outputs
 *
 * Validates subagent output quality:
 * 1. Error-presence check (existing gate)
 * 2. Score pattern extraction and threshold validation
 * 3. Output structure validation (evidence/findings presence)
 *
 * Version: 2.0.0 (TypeScript port + schema validation)
 */

import { existsSync, readFileSync } from 'node:fs';
import { atomicWriteSync } from '../lib/atomic-write.js';
import { join } from 'node:path';
import type { HookInput, HookResult , HookContext} from '../types.js';
import { outputSilentSuccess, outputWarning, outputStopBlock, logHook, getProjectDir } from '../lib/common.js';
import { getSubagentResult } from '../lib/subagent-result.js';
import { getMetricsFile } from '../lib/paths.js';
import { NOOP_CTX } from '../lib/context.js';

// -----------------------------------------------------------------------------
// Configuration
// -----------------------------------------------------------------------------

const METRICS_FILE = getMetricsFile();

interface VerificationPolicy {
  thresholds?: {
    security_minimum?: number;
    general_minimum?: number;
    [dimension: string]: number | undefined;
  };
}

// Security is 9.0 for every project, a hard block no policy file lowers
// (operator decision 2026-09-25, #4424). A policy may raise it, never lower it.
const SECURITY_FLOOR = 9.0;
const SECURITY_DIMENSION = /security|vuln|cve|owasp/i;

const DEFAULT_THRESHOLDS = {
  security_minimum: SECURITY_FLOOR,
  general_minimum: 3.0,
};

/** Clamp a security threshold to the floor. A missing or non-numeric value is the floor. */
function clampSecurity(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(SECURITY_FLOOR, n) : SECURITY_FLOOR;
}

// -----------------------------------------------------------------------------
// Score Extraction
// -----------------------------------------------------------------------------

/** Parsed score from subagent output */
interface ExtractedScore {
  value: number;
  max: number;
  dimension: string | null;
}

/**
 * Extract score patterns from subagent output text.
 * Matches: "Score: 7.5/10", "**Score:** 8/10", '"score": 7.5', "Security: 4/10"
 */
function extractScores(text: string): ExtractedScore[] {
  const scores: ExtractedScore[] = [];
  if (!text) return scores;

  // Pattern 1: "Dimension: N/M" or "**Dimension:** N/M"
  const slashPattern = /\*{0,2}(\w[\w\s]{0,30}?)\*{0,2}\s*:\s*(\d+(?:\.\d+)?)\s*\/\s*(\d+)/g;

  for (const match of text.matchAll(slashPattern)) {
    const dimension = match[1].trim().toLowerCase();
    const value = parseFloat(match[2]);
    const max = parseFloat(match[3]);
    if (!Number.isNaN(value) && !Number.isNaN(max) && max > 0) {
      scores.push({ value, max, dimension: dimension === 'score' ? null : dimension });
    }
  }

  // Pattern 2: JSON-style "score": N or "score": N.N
  const jsonPattern = /"(\w+_?score|score)"\s*:\s*(\d+(?:\.\d+)?)/gi;
  for (const match of text.matchAll(jsonPattern)) {
    const key = match[1].toLowerCase();
    const value = parseFloat(match[2]);
    if (!Number.isNaN(value)) {
      const dimension = key === 'score' ? null : key.replace(/_score$/, '');
      scores.push({ value, max: 10, dimension });
    }
  }

  return scores;
}

// -----------------------------------------------------------------------------
// Policy Loading
// -----------------------------------------------------------------------------

function loadPolicy(): VerificationPolicy {
  const projectDir = getProjectDir();
  if (!projectDir || projectDir === '.') return {};

  const policyPath = join(projectDir, '.claude', 'policies', 'verification-policy.json');
  if (!existsSync(policyPath)) return {};

  try {
    return JSON.parse(readFileSync(policyPath, 'utf8')) as VerificationPolicy;
  } catch {
    logHook('subagent-quality-gate', 'Failed to parse verification-policy.json', 'warn');
    return {};
  }
}

function getThreshold(dimension: string | null, policy: VerificationPolicy): number {
  const thresholds: Record<string, number> = { ...DEFAULT_THRESHOLDS, ...policy.thresholds };

  if (dimension) {
    const isSecurity = SECURITY_DIMENSION.test(dimension);
    const dimKey = `${dimension}_minimum`;
    if (dimKey in thresholds) {
      const value = thresholds[dimKey] ?? DEFAULT_THRESHOLDS.general_minimum;
      // A dimension key may tighten a security dimension, never drop it below the floor.
      return isSecurity
        ? Math.max(clampSecurity(thresholds.security_minimum), clampSecurity(value))
        : value;
    }
    // Security-related dimensions use security threshold
    if (isSecurity) {
      return clampSecurity(thresholds.security_minimum);
    }
  }

  return thresholds.general_minimum ?? DEFAULT_THRESHOLDS.general_minimum;
}

// -----------------------------------------------------------------------------
// Structure Validation
// -----------------------------------------------------------------------------

/**
 * Check if the output contains structured evidence/findings.
 * Returns true if evidence is present or output is too short to expect structure.
 */
function hasStructuredOutput(text: string): boolean {
  if (!text || text.length < 200) return true; // Too short to expect structure

  const evidencePatterns = [
    /\bfinding/i,
    /\bevidence/i,
    /\brecommendation/i,
    /\bissue/i,
    /\bresult/i,
    /\bsummary/i,
    /^[-*]\s/m, // Bullet points
    /^\d+\.\s/m, // Numbered lists
    /^#{1,3}\s/m, // Markdown headers
  ];

  return evidencePatterns.some((p) => p.test(text));
}

// -----------------------------------------------------------------------------
// Metrics
// -----------------------------------------------------------------------------

interface Metrics {
  errors: number;
  quality_checks: number;
  threshold_failures: number;
  [key: string]: unknown;
}

function updateMetrics(type: 'error' | 'threshold_failure' | 'check'): void {
  if (!existsSync(METRICS_FILE)) return;

  try {
    const metrics: Metrics = JSON.parse(readFileSync(METRICS_FILE, 'utf8'));

    if (type === 'error') {
      metrics.errors = (metrics.errors || 0) + 1;
    } else if (type === 'threshold_failure') {
      metrics.threshold_failures = (metrics.threshold_failures || 0) + 1;
    }
    metrics.quality_checks = (metrics.quality_checks || 0) + 1;

    atomicWriteSync(METRICS_FILE, JSON.stringify(metrics, null, 2));
  } catch {
    // Ignore
  }
}

// -----------------------------------------------------------------------------
// Hook Implementation
// -----------------------------------------------------------------------------

/** Validates subagent output quality with score thresholds and structure checks. */
export function subagentQualityGate(input: HookInput, ctx: HookContext = NOOP_CTX): HookResult {
  const agentId = input.agent_id || '';
  const subagentType = input.subagent_type || '';
  const error = input.error || '';
  // GH-4158: shared reader, last_assistant_message first (the field CC
  // 2.1.272 actually sends), legacy names after it.
  const outputText = getSubagentResult(input);

  ctx.log('subagent-quality-gate', `Quality gate check: ${subagentType} (${agentId})`);

  // Gate 1: Error presence check (existing behavior)
  if (error && error !== 'null') {
    ctx.log('subagent-quality-gate', `ERROR: Subagent failed - ${error}`);
    updateMetrics('error');
    return outputWarning(`Subagent ${subagentType} failed: ${error}`);
  }

  // Gate 2: Score threshold validation
  const scores = extractScores(outputText);
  if (scores.length > 0) {
    const policy = loadPolicy();

    for (const score of scores) {
      const normalized = (score.value / score.max) * 10; // Normalize to 0-10 scale
      const threshold = getThreshold(score.dimension, policy);
      const label = score.dimension || 'overall';

      if (normalized < threshold) {
        const isSecurityDimension = score.dimension !== null &&
          SECURITY_DIMENSION.test(score.dimension);

        ctx.log(
          'subagent-quality-gate',
          `Score below threshold: ${label}=${normalized.toFixed(1)}/10 (min: ${threshold})${isSecurityDimension ? ' [SECURITY — BLOCKING]' : ''}`,
          'warn',
        );
        updateMetrics('threshold_failure');

        // Security dimensions BLOCK, non-security dimensions WARN. For a security
        // dimension `threshold` is already clamped to at least SECURITY_FLOOR.
        if (isSecurityDimension) {
          return outputStopBlock(
            `Security: ${label} ${score.value}/${score.max} (${normalized.toFixed(1)}/10) ` +
              `below minimum ${threshold}/10. Resolve before proceeding.`,
          );
        }

        return outputWarning(
          `Quality gate: ${label} score ${score.value}/${score.max} ` +
            `(${normalized.toFixed(1)}/10) is below minimum ${threshold}/10. ` +
            `Review the ${label} findings before proceeding.`,
        );
      }
    }
  }

  // Gate 3: Output structure validation (advisory only for long outputs)
  if (outputText.length > 200 && !hasStructuredOutput(outputText)) {
    ctx.log(
      'subagent-quality-gate',
      `Subagent ${subagentType} output lacks structured findings`,
      'info',
    );
    // Don't block — just warn. Missing structure is a quality signal, not a hard gate.
  }

  return outputSilentSuccess();
}
