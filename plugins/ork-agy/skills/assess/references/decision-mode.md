# Decision mode

`assess decision` builds a decision playground: a scored, side-by-side page for comparing options, plus the files you paste into a decision log, an issue and an index. Run it after `brainstorm` (which produces scored options) or start from a blank scaffold.

The CLI is `python3 "${CLAUDE_SKILL_DIR}/scripts/decision/decision.py" <subcommand>`. It needs python3 with `jsonschema` installed (`pip install jsonschema`).

## Subcommands

| Subcommand | What it does |
|---|---|
| `new <slug> --category <c> [--force]` | Blank, schema-valid scaffold with two placeholder options |
| `from-brainstorm <path> --slug <s> --topic <t> --category <c>` | Turns a brainstorm scored-options JSON into spec.json |
| `validate <slug-or-path>` | Schema check plus cross-reference checks |
| `stubs <slug-or-path>` | Writes decision.md, issue.md and memory.md from the spec |
| `share <slug-or-path>` | Writes share.html with spec.json baked in, so it opens from file:// |
| `build <slug-or-path>` | validate, then stubs, then share, stopping at the first failure |
| `update <slug>` | Regenerates the stubs after you hand-edit spec.json |
| `list` | Lists every spec under docs/playgrounds |

A slug resolves to `<repo>/docs/playgrounds/<category>/<slug>/`. A path that exists wins over a slug. The repo root is the nearest parent with `.git` (or `pyproject.toml`).

## Categories

`infra`, `dev`, `product`, `ops`. The category picks the folder under `docs/playgrounds/`.

## spec.json (schema v1)

Required: `schemaVersion` (1), `slug` (kebab-case, 3 to 40 chars), `topic`, `category`, `options` (at least 2, each with `id` and `name`), `dimensions` (at least 2, each with `id` and `name`, optional `weight`), `scores` (`scores[optionId][dimensionId]`, 0 to 10) and `recommended` (must be one of the option ids).

Optional: `createdAt`, `status` (`open`, `decided`, `superseded`), `owner`, `milestone`, `issues`, `rationale`, `devilsAdvocate` (list of concern and mitigation), `filingPlan`, `skillSurface`, `summary`, `supersedes`, `composite`.

`composite` is computed as the unweighted mean per option when absent.

## Validation rules (scripts/validate.py)

- The spec must satisfy `templates/spec.schema.json`.
- `recommended` must be an option id; every score key must name a real option and dimension; scores stay within 0 to 10.
- Any string containing `</script` (case-insensitive) is rejected, because it would end the inline JSON block in `share.html`.
- `new` refuses to overwrite an existing slug folder without `--force`.

## Files written per decision

```
docs/playgrounds/<category>/<slug>/
  spec.json     source of truth, hand-editable
  index.html    thin shell that fetches ./spec.json, with an inline fallback
  decision.md   stub for a decisions log
  issue.md      issue body draft
  memory.md     one-line index entry
  share.html    only after `share` or `build`; regenerable, do not commit it routinely
```

## Composition

- `brainstorm` produces the scored options that `from-brainstorm` reads.
- `assess` dimension scores can be copied into `scores`.
- `gh issue create --body-file docs/playgrounds/<category>/<slug>/issue.md` files the decision.

## Running inside assess

The mode runs inline and calls the script; it does not fork a background session, so nothing needs to be sent to it after launch. Playground files carry a `df-meta` tag when your repo's CI requires one (see `scripts/ci/check-playground-tag.py`); add `<!-- df-meta: category=<c>; status=draft; tags=<a,b>; title=... -->` near the top of `index.html` if your lint asks for it.

## Tests

`tests/skills/functional/test-decision-mode.sh` runs the pytest suite in `tests/skills/decision` and a mutation run.
