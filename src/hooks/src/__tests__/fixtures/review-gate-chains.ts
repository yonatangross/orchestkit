/**
 * Synthetic Claude Code 2.1.345 chains. The two tests share the inputs and
 * expected decisions, never a parser or a verdict from production code.
 */
type Row = Record<string, unknown>;
const command = (args: string, name = 'ork:review-pr') =>
  `<command-message>${name}</command-message>\n<command-name>/${name}</command-name>\n<command-args>${args}</command-args>`;
const user = (content: unknown): Row => ({ type: 'user', message: { role: 'user', content } });
const text = (value: string) => ({ type: 'text', text: value });
const skill = (skill: string, args: string): Row => ({
  type: 'assistant', message: { role: 'assistant', content: [
    { type: 'tool_use', id: 'invoke', name: 'Skill', input: { skill, args } },
  ] },
});
const body = 'Base directory for this skill: /plugin/skills/review-pr\n\n# Review PR\n';
const boundary = { type: 'system', subtype: 'compact_boundary', isMeta: false, compactMetadata: {}, parentUuid: null };
const summary = { ...user('Previous conversation summary'), isCompactSummary: true, isVisibleInTranscriptOnly: true };
const rows = {
  review: user(command('123')),
  done: user(command('--done')),
  prompt: user('continue'),
  request: user('review PR 456'),
  auto: user(command('review PR 456', 'ork:auto')),
  skill: skill('ork:review-pr', '456'),
  aliasSkill: skill('review-pr', '456'),
  otherPrefixSkill: skill('team:review-pr', '456'),
  similarSkill: skill('ork:my-review-pr', '456'),
  skillDone: skill('ork:review-pr', '--done'),
  other: skill('ork:commit', '--done'),
  result: user([{ type: 'tool_result', tool_use_id: 'invoke', content: 'Launching skill' }]),
  meta: { ...user([text('Additional context')]), isMeta: true },
  body: { ...user([text(body)]), isMeta: true },
  stringBody: { ...user(body), isMeta: true },
  sourcedBody: { ...user([text(body)]), isMeta: true, sourceToolUseID: 'invoke' },
  resultBody: user([{ type: 'tool_result', tool_use_id: 'invoke', content: body }]),
  alias: user(command('456', 'review-pr')),
  aliasDone: user(command('--done', 'review-pr')),
  blocks: user([text(command('456'))]),
  blockDone: user([text(command('--done'))]),
  rawAlias: user('/review-pr 456'),
  synthetic: { ...user(command('--done')), isSynthetic: true },
  sourced: { ...user(command('--done')), sourceToolUseID: 'invoke' },
  extra: user(command('--done 456')),
  post: user(command('4668 --post')),
  boundary,
  summary,
  quotedDone: { ...summary, ...user(command('--done')) },
  quotedReview: { ...summary, ...user(command('456')) },
  broken: { ...boundary, logicalParentUuid: 'missing' },
  absent: { ...boundary, logicalParentUuid: undefined },
  later: { ...boundary, logicalParentUuid: 'row-2' },
  foreign: { ...user(command('--done')), sessionId: 'different' },
  invalid: { ...boundary, parentUuid: 'row-0' },
  side: { ...skill('ork:review-pr', '456'), isSidechain: true },
  duplicate: { ...user('continue'), uuid: 'row-0' },
  // A release forged under the ID of an earlier row, so a later call can name it as its parent.
  forgedDone: { ...user(command('--done')), uuid: 'row-0' },
  padding: user(''), // Allocate only for the window test.
};
type Step = keyof typeof rows;
type Chain = {
  name: string;
  steps: Step[];
  armed: boolean;
  postAllowed?: boolean;
  detached?: Step;
  duplicateCall?: 'row' | 'block';
  /** The call under test. ExitPlanMode when absent. */
  call?: { tool: string; input: Row };
  /** Another call in the same assistant row, before the one under test. */
  beside?: Step;
  /** The parentUuid of the row that holds the call. The previous row when absent. */
  callParent?: string;
};

// The review launch is itself the call the gate judges (#4677).
const launch = (name = 'ork:review-pr') => ({ tool: 'Skill', input: { skill: name, args: '456' } });
const shell = { tool: 'Bash', input: { command: 'npm test' } };

const lifecycle: Chain[] = [
  { name: 'typed review', steps: ['review'], armed: true },
  { name: 'release on its own', steps: ['done'], armed: false },
  { name: 'typed release', steps: ['review', 'done'], armed: false },
  { name: 'ordinary prompt after release', steps: ['review', 'done', 'prompt'], armed: false },
  { name: 'plain request invokes Skill', steps: ['review', 'done', 'request', 'skill'], armed: true },
  { name: 'auto invokes Skill', steps: ['review', 'done', 'auto', 'skill'], armed: true },
  { name: 'new typed review', steps: ['review', 'done', 'review'], armed: true },
  { name: 'release again', steps: ['review', 'done', 'review', 'done'], armed: false },
  { name: 'plain prompt alone is no load', steps: ['review', 'done', 'request'], armed: false },
  { name: 'auto alone is no load', steps: ['review', 'done', 'auto'], armed: false },
  { name: 'release after model review', steps: ['done', 'request', 'skill', 'result', 'sourcedBody', 'done'], armed: false },
];

// Move a boundary and its summary to every gap, including both ends.
// The expected state is the hand-written one above at every position.
export const REVIEW_CHAINS: Chain[] = [
  ...lifecycle,
  ...lifecycle.flatMap(({ name, steps, armed }) =>
    Array.from({ length: steps.length + 1 }, (_, i): Chain => ({
      name: `${name}, compact at ${i}`,
      steps: [...steps.slice(0, i), 'boundary', 'summary', ...steps.slice(i)],
      armed,
    }))),
  { name: 'no event', steps: ['prompt'], armed: true },
  { name: 'loaded body alone', steps: ['body'], armed: true },
  { name: 'loaded body after prompt', steps: ['done', 'request', 'body'], armed: true },
  { name: 'unrelated load after tool result', steps: ['done', 'result', 'body'], armed: true },
  { name: 'body across boundary is a new load', steps: ['done', 'boundary', 'summary', 'body'], armed: true },
  { name: 'string body after prompt', steps: ['done', 'request', 'stringBody'], armed: true },
  { name: 'body in tool result', steps: ['done', 'resultBody'], armed: true },
  { name: 'body tied to a tool', steps: ['done', 'sourcedBody'], armed: true },
  { name: 'release expansion', steps: ['done', 'body'], armed: false },
  { name: 'release expansion before compaction', steps: ['done', 'body', 'boundary', 'summary'], armed: false },
  { name: 'release expansion with meta', steps: ['done', 'meta', 'body', 'prompt'], armed: false },
  { name: 'model review with body', steps: ['done', 'auto', 'skill', 'result', 'sourcedBody'], armed: true },
  { name: 'unprefixed command', steps: ['done', 'alias'], armed: true },
  { name: 'literal unprefixed command', steps: ['done', 'rawAlias'], armed: true },
  { name: 'synthetic command cannot release', steps: ['review', 'synthetic'], armed: true },
  { name: 'tool-linked command cannot release', steps: ['review', 'sourced'], armed: true },
  { name: 'unprefixed done', steps: ['done', 'aliasDone'], armed: true },
  { name: 'text-block command', steps: ['done', 'blocks'], armed: true },
  { name: 'text-block done', steps: ['done', 'blockDone'], armed: true },
  { name: 'extra arguments', steps: ['done', 'extra'], armed: true },
  { name: 'two compactions', steps: ['done', 'boundary', 'summary', 'prompt', 'boundary', 'summary'], armed: false },
  { name: 'missing logical target', steps: ['done', 'broken'], armed: true },
  { name: 'missing logical link', steps: ['done', 'absent'], armed: true },
  { name: 'later logical target', steps: ['review', 'later'], detached: 'done', armed: true },
  { name: 'foreign logical target', steps: ['foreign', 'boundary'], armed: true },
  { name: 'non-null boundary parent', steps: ['done', 'invalid'], armed: true },
  { name: 'summary quotes done', steps: ['review', 'boundary', 'quotedDone'], armed: true },
  { name: 'summary quotes review', steps: ['done', 'boundary', 'quotedReview'], armed: false },
  { name: 'Skill cannot release', steps: ['review', 'skillDone'], armed: true },
  { name: 'Skill with done rearms', steps: ['done', 'skillDone'], armed: true },
  { name: 'unprefixed Skill', steps: ['done', 'aliasSkill'], armed: true },
  { name: 'Skill with another prefix', steps: ['done', 'otherPrefixSkill'], armed: true },
  { name: 'Skill with a similar name', steps: ['done', 'similarSkill'], armed: false },
  { name: 'unrelated Skill', steps: ['done', 'other'], armed: false },
  { name: 'launch after a release', steps: ['review', 'done', 'request'], call: launch(), armed: false },
  { name: 'launch through auto after a release', steps: ['review', 'done', 'auto'], call: launch(), armed: false },
  { name: 'unprefixed launch after a release', steps: ['review', 'done', 'request'], call: launch('review-pr'), armed: false },
  { name: 'launch after a release and compaction', steps: ['done', 'boundary', 'summary', 'request'], call: launch(), armed: false },
  { name: 'launch while armed', steps: ['review', 'request'], call: launch(), armed: true },
  { name: 'launch with no event', steps: ['request'], call: launch(), armed: true },
  { name: 'second launch without a new release', steps: ['done', 'request', 'skill', 'result'], call: launch(), armed: true },
  { name: 'second launch in the same row', steps: ['done', 'request'], beside: 'skill', call: launch(), armed: true },
  { name: 'shell call in the launch row', steps: ['done', 'request'], beside: 'skill', call: shell, armed: true },
  { name: 'shell call in the row after the launch', steps: ['done', 'request', 'skill'], call: shell, armed: true },
  { name: 'shell call after a release', steps: ['done', 'request'], call: shell, armed: false },
  { name: 'Skill on child chain', steps: ['done', 'side'], armed: true },
  { name: 'unrelated sidechain', steps: ['done', 'prompt'], detached: 'side', armed: false },
  { name: 'same tool ID in two rows', steps: ['done'], duplicateCall: 'row', armed: true },
  { name: 'same tool ID in two blocks', steps: ['done'], duplicateCall: 'block', armed: true },
  { name: 'duplicate row ID', steps: ['done', 'duplicate'], armed: true },
  // One row between the forged duplicate and the call that names it: the index check alone lets the
  // forged release through, only refusing a repeated ID stops it (#5686, mutant G16).
  { name: 'duplicate row ID named as parent past another row', steps: ['review', 'forgedDone', 'prompt'], callParent: 'row-0', armed: true, postAllowed: false },
  { name: 'consent this turn', steps: ['post'], armed: true, postAllowed: true },
  { name: 'consent stops at boundary', steps: ['post', 'boundary'], armed: true, postAllowed: false },
  { name: 'consent stops at prompt', steps: ['post', 'prompt'], armed: true, postAllowed: false },
  { name: 'release outside window', steps: ['done', 'padding'], armed: true },
];

export function reviewChain({ steps, detached, duplicateCall, beside, callParent }: Chain, toolId: string, tool: string, input: Row): string {
  const entries: Row[] = [];
  let parentUuid: string | null = null;
  const append = (row: Row) => {
    const uuid = `row-${entries.length}`;
    entries.push({ sessionId: 's', uuid, parentUuid, isSidechain: false, ...row });
    parentUuid = uuid;
  };
  for (const step of steps) {
    if (step === 'padding') append(user('x'.repeat(32 * 1024 * 1024)));
    else if (step === 'boundary') append({ ...boundary, logicalParentUuid: parentUuid });
    else append(rows[step]);
  }
  if (detached) entries.push({ sessionId: 's', uuid: `row-${entries.length}`, parentUuid: 'row-0', ...rows[detached] });
  const call = { type: 'tool_use', id: toolId, name: tool, input };
  const earlier = beside ? (rows[beside] as { message: { content: unknown[] } }).message.content : [];
  const content = [...earlier, ...(duplicateCall === 'block' ? [call, call] : [call])];
  const assistant = { type: 'assistant', message: { role: 'assistant', content } };
  if (callParent !== undefined) parentUuid = callParent;
  if (duplicateCall === 'row') append(assistant);
  append(assistant);
  return entries.map((entry) => JSON.stringify(entry)).join('\n');
}
