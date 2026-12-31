// The v1 row check. Plain JavaScript, not TypeScript: scripts/jev-loop-report.mjs
// loads it without a build, and Node 20 cannot import a .ts file.

export const required = ['schema_version', 'namespace', 'producer', 'seam', 'mode', 'decision_id', 'phase',
  'harness', 'session_id', 'prompt_id', 'router', 'jev_pick', 'jev_confidence', 'incumbent_pick',
  'agree', 'floor', 'decided_by', 'unknown_reason'];
const harnesses = new Set(['claude-code', 'codex', 'cursor', 'devin', 'pi', 'agy', 'gemini', 'grok', 'platform']);
const phases = new Set(['pending', 'paired', 'handoff', 'unobserved']);
const decidedBy = new Set(['incumbent', 'jev', 'none', 'unknown']);
const selectedBy = new Set(['jev', 'incumbent', 'none', 'unknown']);
const origins = new Set(['independent', 'not_run', 'unobserved']);
const nullableWithReasons = ['session_id', 'prompt_id', 'router', 'jev_pick', 'jev_confidence', 'floor'];
const optionalNullableStrings = ['incumbent_pick_reason', 'handoff_to', 'tool_call_id', 'incumbent_model', 'candidate_set_sha256', 'selected_pick'];
export const allowedKeys = new Set([...required, 'incumbent_pick_reason', ...optionalNullableStrings, 'selected_by', 'incumbent_origin']);

/** @param {unknown} value @returns {value is string} */
export function nonEmpty(value) { return typeof value === 'string' && value.length > 0; }
/** @param {unknown} value */
function probability(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 1; }
/** @param {unknown} value @returns {value is Record<string, string>} */
function reasonMap(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
    && Object.values(value).every((reason) => nonEmpty(reason));
}
/** @param {unknown} value */
function outcome(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const row = /** @type {Record<string, unknown>} */ (value);
  return Object.hasOwn(row, 'choice') && Object.hasOwn(row, 'status') && Object.hasOwn(row, 'reason')
    && row.choice === null
    && typeof row.status === 'string' && ['failed', 'unobserved'].includes(row.status)
    && nonEmpty(row.reason)
    && Object.keys(row).every((key) => ['status', 'choice', 'reason'].includes(key));
}

/**
 * Validate every emitted row before any filesystem operation.
 * @param {unknown} record
 * @returns {readonly string[]}
 */
export function validateJevShadow(record) {
  if (!record || typeof record !== 'object' || Array.isArray(record)) return ['record:not_object'];
  const row = /** @type {Record<string, unknown>} */ (record);
  /** @type {string[]} */
  const errors = [];
  for (const key of required) if (!Object.hasOwn(row, key)) errors.push(`missing:${key}`);
  for (const key of Object.keys(row)) if (!allowedKeys.has(key)) errors.push(`unexpected:${key}`);
  if (errors.length) return errors;
  if (row.schema_version !== 1) errors.push('schema_version:not_v1');
  if (!nonEmpty(row.namespace) || !nonEmpty(row.producer) || !nonEmpty(row.seam) || !nonEmpty(row.decision_id)) errors.push('identity:invalid');
  if (row.mode !== 'shadow') errors.push('mode:not_shadow');
  if (typeof row.harness !== 'string' || !harnesses.has(row.harness)) errors.push('harness:unknown');
  if (typeof row.phase !== 'string' || !phases.has(row.phase)) errors.push('phase:invalid');
  if (typeof row.decided_by !== 'string' || !decidedBy.has(row.decided_by)) errors.push('decided_by:invalid');
  if (row.unknown_reason !== null && !reasonMap(row.unknown_reason)) errors.push('unknown_reason:invalid');
  for (const key of nullableWithReasons) {
    const value = row[key];
    if (value === null) {
      if (!reasonMap(row.unknown_reason) || !nonEmpty(row.unknown_reason[key])) errors.push(`unknown_reason:missing:${key}`);
    } else if ((key === 'jev_confidence' || key === 'floor') ? !probability(value) : !nonEmpty(value)) errors.push(`${key}:invalid`);
  }
  if (row.incumbent_pick !== null && !nonEmpty(row.incumbent_pick) && !outcome(row.incumbent_pick)) errors.push('incumbent_pick:invalid');
  if (typeof row.agree !== 'boolean' && row.agree !== null) errors.push('agree:invalid');
  if (outcome(row.incumbent_pick) && row.agree !== null) errors.push('agree:outcome_requires_null');
  if (row.incumbent_pick === null && (!nonEmpty(row.incumbent_pick_reason)
    || !reasonMap(row.unknown_reason) || !nonEmpty(row.unknown_reason.incumbent_pick))) errors.push('incumbent_pick_reason:missing');
  if (row.jev_pick === null && row.agree !== null) errors.push('agree:missing_jev_requires_null');
  if (typeof row.agree === 'boolean' && (!nonEmpty(row.jev_pick) || !nonEmpty(row.incumbent_pick)
    || row.incumbent_origin !== 'independent')) errors.push('agree:requires_independent_choices');
  if (typeof row.agree === 'boolean' && nonEmpty(row.jev_pick) && nonEmpty(row.incumbent_pick)
    && row.agree !== (row.jev_pick === row.incumbent_pick)) errors.push('agree:inconsistent_choices');
  for (const key of optionalNullableStrings) if (row[key] !== undefined && row[key] !== null && !nonEmpty(row[key])) errors.push(`${key}:invalid`);
  if (row.selected_by !== undefined && (typeof row.selected_by !== 'string' || !selectedBy.has(row.selected_by))) errors.push('selected_by:invalid');
  if (row.incumbent_origin !== undefined && (typeof row.incumbent_origin !== 'string' || !origins.has(row.incumbent_origin))) errors.push('incumbent_origin:invalid');
  if (row.incumbent_origin === 'not_run' && row.incumbent_pick !== null) errors.push('incumbent_origin:not_run_requires_null');
  return errors;
}
