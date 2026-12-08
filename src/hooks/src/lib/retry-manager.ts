/**
 * Retry Manager - Intelligent retry decisions for failed agents
 * Issue #197: Agent Orchestration Layer
 *
 * Provides:
 * - Exponential backoff retry logic
 * - Alternative agent suggestions
 * - Failure pattern detection
 * - Max retry limits
 */

import { logHook } from './common.js';
import type {
  RetryDecision,
  ExecutionAttempt,
  AgentOutcome,
  DispatchedAgent,
  StructuredError,
} from './orchestration-types.js';

// -----------------------------------------------------------------------------
// Retry budget rationale
// -----------------------------------------------------------------------------
// DEFAULT_MAX_RETRIES=3 is sized for agent orchestration failures, not tool
// errors. Opus 4.7 has fewer tool errors than 4.6 per Anthropic's release
// notes — but this constant governs *agent* retry (task failure / timeout /
// alternative-agent fallback), which is a separate dimension. Keep 3: each
// retry attempts a different alternative agent (see ALTERNATIVE_AGENTS below)
// so 3 is "primary + two fallbacks," not "same call thrice."
// Exponential backoff with 1s base / 30s cap rate-limits the retry storm
// without starving long-running orchestrations.
// Audited 2026-04-16 for CC 2.1.111 + Opus 4.7 — retained.
// -----------------------------------------------------------------------------

const DEFAULT_MAX_RETRIES = 3;
const DEFAULT_BASE_DELAY_MS = 1000;
const MAX_DELAY_MS = 30000;

/** Alternative agent mappings for common failure scenarios */
const ALTERNATIVE_AGENTS: Record<string, string[]> = {
  // If backend architect fails, try these
  'backend-system-architect': ['database-engineer', 'api-designer'],
  // If frontend fails, try the design system architect
  'frontend-ui-developer': ['design-system-architect'],
  // If test generator fails, try debug investigator
  'test-generator': ['debug-investigator', 'code-quality-reviewer'],
  // If security auditor fails, try the code quality reviewer
  'security-auditor': ['code-quality-reviewer'],
  // If workflow architect fails, try LLM integrator
  'workflow-architect': ['llm-integrator', 'data-pipeline-engineer'],
};

/** Error patterns that indicate retry is unlikely to help */
const NON_RETRYABLE_ERRORS: Array<{ test: (s: string) => boolean }> = [
  { test: (s) => /permission denied/i.test(s) },
  { test: (s) => /access denied/i.test(s) },
  { test: (s) => /not found/i.test(s) && /file|module|package/i.test(s) },
  { test: (s) => /(?:file|module|package)\s+not\s+found/i.test(s) },
  { test: (s) => /missing required/i.test(s) },
  { test: (s) => /invalid (?:api|token|key)/i.test(s) },
  { test: (s) => /authentication failed/i.test(s) },
  { test: (s) => /quota exceeded/i.test(s) },
  { test: (s) => /rate limit/i.test(s) },
];

/** Error patterns that suggest trying an alternative agent */
const ALTERNATIVE_SUGGESTING_ERRORS = [
  /not my specialization/i,
  /outside my scope/i,
  /better suited for/i,
  /consider using/i,
  /specialized agent/i,
];

// -----------------------------------------------------------------------------
// Structured Error Extraction (RFC 9457)
// -----------------------------------------------------------------------------

/**
 * Attempt to extract an RFC 9457 structured error from an error message.
 * Returns null if the error is not structured JSON with the required fields.
 */
export function extractStructuredError(error: string): StructuredError | null {
  try {
    const parsed = JSON.parse(error);
    // Must have the agent-facing extension fields to qualify
    if (
      parsed &&
      typeof parsed.type === 'string' &&
      typeof parsed.status === 'number' &&
      typeof parsed.retryable === 'boolean' &&
      typeof parsed.error_category === 'string'
    ) {
      return parsed as StructuredError;
    }
  } catch {
    // Not JSON — fall through to regex-based classification
  }
  return null;
}

// -----------------------------------------------------------------------------
// Retry Logic
// -----------------------------------------------------------------------------

/**
 * Calculate exponential backoff delay
 */
export function calculateBackoffDelay(
  attemptNumber: number,
  baseDelayMs: number = DEFAULT_BASE_DELAY_MS
): number {
  // Exponential backoff with jitter
  const exponentialDelay = baseDelayMs * 2 ** (attemptNumber - 1);
  const jitter = Math.random() * 0.1 * exponentialDelay; // 10% jitter
  return Math.min(exponentialDelay + jitter, MAX_DELAY_MS);
}

/**
 * Check if error is retryable
 */
export function isRetryableError(error: string): boolean {
  for (const pattern of NON_RETRYABLE_ERRORS) {
    if (pattern.test(error)) {
      return false;
    }
  }
  return true;
}

/**
 * Check if error suggests alternative agent
 */
export function suggestsAlternative(error: string): boolean {
  for (const pattern of ALTERNATIVE_SUGGESTING_ERRORS) {
    if (pattern.test(error)) {
      return true;
    }
  }
  return false;
}

/**
 * Get alternative agent for a given agent
 */
export function getAlternativeAgent(agent: string, triedAgents: string[] = []): string | undefined {
  const normalizedAgent = agent.replace(/^ork:/, '');
  const normalizedTried = triedAgents.map(t => t.replace(/^ork:/, ''));
  const alternatives = ALTERNATIVE_AGENTS[agent] || ALTERNATIVE_AGENTS[normalizedAgent];
  if (!alternatives) return undefined;

  // Return first alternative not yet tried
  for (const alt of alternatives) {
    if (!normalizedTried.includes(alt)) {
      return alt;
    }
  }

  return undefined;
}

/**
 * Make retry decision based on execution history and error.
 *
 * When the error contains an RFC 9457 structured response (JSON with
 * retryable, error_category, retry_after), uses those fields directly
 * for deterministic decisions. Falls back to regex pattern matching
 * for unstructured error strings.
 */
export function makeRetryDecision(
  agent: string,
  attemptNumber: number,
  error: string,
  triedAgents: string[] = [],
  maxRetries: number = DEFAULT_MAX_RETRIES
): RetryDecision {
  logHook('retry-manager', `Evaluating retry for ${agent}, attempt ${attemptNumber}`);

  // Try RFC 9457 structured error first — deterministic, no regex needed
  const structured = extractStructuredError(error);
  if (structured) {
    logHook('retry-manager', `Structured error: category=${structured.error_category}, retryable=${structured.retryable}`);

    // Check if max retries exceeded even for retryable errors
    if (attemptNumber >= maxRetries) {
      const alternative = getAlternativeAgent(agent, triedAgents);
      return {
        shouldRetry: false,
        retryCount: attemptNumber,
        maxRetries,
        alternativeAgent: alternative,
        reason: `Max retries (${maxRetries}) exceeded for ${structured.error_category}: ${structured.title}`,
        structuredError: structured,
      };
    }

    // Use server-provided retryable signal directly
    if (!structured.retryable) {
      const alternative = getAlternativeAgent(agent, triedAgents);
      return {
        shouldRetry: false,
        retryCount: attemptNumber,
        maxRetries,
        alternativeAgent: structured.owner_action_required ? undefined : alternative,
        reason: structured.owner_action_required
          ? `Owner action required (${structured.error_category}): ${structured.title}`
          : `Non-retryable ${structured.error_category}: ${structured.title}`,
        structuredError: structured,
      };
    }

    // Use server-provided retry_after, falling back to calculated backoff
    const delayMs = structured.retry_after
      ? structured.retry_after * 1000
      : calculateBackoffDelay(attemptNumber);

    return {
      shouldRetry: true,
      retryCount: attemptNumber,
      maxRetries,
      delayMs,
      reason: `Retrying ${structured.error_category} (attempt ${attemptNumber + 1}/${maxRetries}) after ${Math.round(delayMs / 1000)}s`,
      structuredError: structured,
    };
  }

  // Fallback: regex-based classification for unstructured errors

  // Check if max retries exceeded
  if (attemptNumber >= maxRetries) {
    const alternative = getAlternativeAgent(agent, triedAgents);
    return {
      shouldRetry: false,
      retryCount: attemptNumber,
      maxRetries,
      alternativeAgent: alternative,
      reason: `Max retries (${maxRetries}) exceeded` +
        (alternative ? `. Consider trying ${alternative} instead.` : ''),
    };
  }

  // Check if error is retryable
  if (!isRetryableError(error)) {
    const alternative = getAlternativeAgent(agent, triedAgents);
    return {
      shouldRetry: false,
      retryCount: attemptNumber,
      maxRetries,
      alternativeAgent: alternative,
      reason: `Non-retryable error detected: ${error.slice(0, 100)}`,
    };
  }

  // Check if error suggests alternative agent
  if (suggestsAlternative(error)) {
    const alternative = getAlternativeAgent(agent, triedAgents);
    if (alternative) {
      return {
        shouldRetry: false,
        retryCount: attemptNumber,
        maxRetries,
        alternativeAgent: alternative,
        reason: `Error suggests using alternative agent: ${alternative}`,
      };
    }
  }

  // Retry with backoff
  const delayMs = calculateBackoffDelay(attemptNumber);
  return {
    shouldRetry: true,
    retryCount: attemptNumber,
    maxRetries,
    delayMs,
    reason: `Retrying (attempt ${attemptNumber + 1}/${maxRetries}) after ${Math.round(delayMs / 1000)}s`,
  };
}

// -----------------------------------------------------------------------------
// Execution Tracking
// -----------------------------------------------------------------------------

/**
 * Create execution attempt record
 */
export function createAttempt(
  agent: string,
  attemptNumber: number,
  taskId?: string
): ExecutionAttempt {
  return {
    agent,
    taskId,
    attemptNumber,
    startedAt: new Date().toISOString(),
  };
}

/**
 * Complete execution attempt with outcome
 */
export function completeAttempt(
  attempt: ExecutionAttempt,
  outcome: AgentOutcome,
  error?: string
): ExecutionAttempt {
  const completedAt = new Date().toISOString();
  const durationMs = new Date(completedAt).getTime() - new Date(attempt.startedAt).getTime();

  return {
    ...attempt,
    completedAt,
    outcome,
    error,
    durationMs,
  };
}

/**
 * Analyze execution history for patterns
 */
export function analyzeAttemptHistory(attempts: ExecutionAttempt[]): {
  successRate: number;
  avgDuration: number;
  commonErrors: string[];
} {
  if (attempts.length === 0) {
    return { successRate: 0, avgDuration: 0, commonErrors: [] };
  }

  const successful = attempts.filter(a => a.outcome === 'success').length;
  const successRate = successful / attempts.length;

  const durations = attempts
    .filter(a => a.durationMs !== undefined)
    .map(a => a.durationMs!);
  const avgDuration = durations.length > 0
    ? durations.reduce((a, b) => a + b, 0) / durations.length
    : 0;

  // Count error patterns
  const errorCounts = new Map<string, number>();
  for (const attempt of attempts) {
    if (attempt.error) {
      // Normalize error to first 50 chars
      const normalized = attempt.error.slice(0, 50).toLowerCase();
      errorCounts.set(normalized, (errorCounts.get(normalized) || 0) + 1);
    }
  }

  // Get most common errors
  const commonErrors = Array.from(errorCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([error]) => error);

  return { successRate, avgDuration, commonErrors };
}

// -----------------------------------------------------------------------------
// Dispatched Agent Updates
// -----------------------------------------------------------------------------

/**
 * Update dispatched agent for retry
 */
export function prepareForRetry(
  agent: DispatchedAgent,
  decision: RetryDecision
): DispatchedAgent {
  return {
    ...agent,
    status: 'retrying',
    retryCount: decision.retryCount,
  };
}

/**
 * Format retry decision as user-facing message
 */
export function formatRetryDecision(decision: RetryDecision, agent: string): string {
  if (decision.shouldRetry) {
    return `## Retry Scheduled

Agent \`${agent}\` will retry after ${Math.round((decision.delayMs || 0) / 1000)} seconds.

**Attempt:** ${decision.retryCount + 1} of ${decision.maxRetries}
**Reason:** ${decision.reason}`;
  }

  let message = `## Retry Not Recommended

Agent \`${agent}\` has ${decision.retryCount >= decision.maxRetries ? 'exhausted retries' : 'encountered a non-retryable error'}.

**Reason:** ${decision.reason}`;

  if (decision.alternativeAgent) {
    message += `

### Alternative Suggestion

Consider using \`${decision.alternativeAgent}\` instead:

\`\`\`
Task tool with subagent_type: "${decision.alternativeAgent}"
\`\`\``;
  }

  return message;
}
