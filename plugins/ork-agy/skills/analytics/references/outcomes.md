# outcomes: grade a finished skill run on what it left behind

`scripts/outcomes.mjs` grades one run of `commit`, `review-pr`, `create-pr` or `write-prd` by looking at the artifact, never at the agent's own account of the run, and appends one record to `~/.claude/analytics/skill-outcomes.jsonl`. It has no network code and no hook calls it. Set `ORK_ANALYTICS_DIR` to use another directory.

## Commands

```bash
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill commit --repo .
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill review-pr --verdict verdict.md --diff pr.diff
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill create-pr --pr-json pr.json
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" record --skill write-prd --prd PRD-name.md
node "${CLAUDE_SKILL_DIR}/scripts/outcomes.mjs" show
```

Optional flags on `record`: `--started-ms` and `--ended-ms` (bucketed, never stored raw), `--cc-version 2.1.340`, `--model-family opus|sonnet|haiku|fable|other`, `--harness claude-code|other`, `--seat <label>` (kept only in `seats` mode).

## The four graders (code, not a model)

| Skill | Input | pass when | fail when | unknown when |
|:-|:-|:-|:-|:-|
| `commit` | a git repo | the last commit subject is a Conventional Commit and its patch has no token-shaped secret | the subject does not parse, or a token shape is in the patch | not a repo, or no commit |
| `review-pr` | a verdict file and the diff | a line holds `verdict` plus `approve` or `request changes`, and every finding line (issue, suggestion, nitpick, question, thought, todo, chore, typo, polish) names `file:line` inside a hunk of the diff | no verdict word, a finding with no location, or a location outside the diff | either file is missing, empty or unreadable |
| `create-pr` | a JSON file with `title` | the title is a Conventional Commit of at most 72 characters | it is not, or is longer | file missing, not JSON, or no title |
| `write-prd` | the PRD file | the 8 headings `## 1. Summary` to `## 8. Release` appear in order | any is missing or out of order | file missing or empty |

A missing or unreadable artifact is always `unknown`, never `pass`. Whether a finding was good stays in the offline eval set. Note: `review-pr` does not write a verdict file by itself today; the caller saves the printed review to a file and passes it in.

## The record

One JSON line, a closed shape built from named fields only: `record_id`, `day`, `skill`, `version`, `channel`, `outcome`, `basis`, `grader`, `grader_version`, `failure_class`, `duration_bucket`, `harness`, `cc_version`, `model_family`, `consent_version`, and `seat` in `seats` mode. It never holds a prompt, a path, a repository or branch name, a commit sha, an error text or an account id. `failure_class` is `unknown` on a fail: sorting a failure into missing tool, context, constraint or unclear task is a human step.

## The setting

`setting get` prints `{"share":"off"}` by default. `setting set seats --yes` is the only way to turn it on: without `--yes` it prints the consent text and changes nothing. Turning it on writes one receipt row (`granted`) to `outcomes-consent.jsonl` with a random install id, the time, the consent text version, the purpose `skill-outcomes` and the method. `setting set off` writes a `withdrawn` row. `public` is not available. This setting only gates a later sender; recording stays local in every mode and runs only when someone runs the command.
