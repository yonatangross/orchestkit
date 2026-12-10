"""Generate decision.md / issue.md / memory.md stubs from a spec.json.

Loads the spec, enriches it with derived fields (slugUnderscored, recommended
option object, runnerUp object, etc.), renders three Mustache-lite templates,
and writes the outputs alongside the spec.

CLI: `python3 stubs.py <path-to-spec.json> [--output-root <dir>] [--dry-run]`
"""

from __future__ import annotations

import argparse
import json
import sys
from pathlib import Path
from typing import Any

# Allow `from mustache import render` when invoked as a script
sys.path.insert(0, str(Path(__file__).parent))
from mustache import render  # noqa: E402  (path bootstrap)

TEMPLATE_NAMES = ("decision.md", "issue.md", "memory.md")
# The template file behind each stub, named in full so a reader (and the
# orphan check) can find them: references/decision-templates/<name>.
TEMPLATE_FILES = ("decision.template.md", "issue.template.md", "memory.template.md")
TEMPLATE_DIR = Path(__file__).parent / "templates"
# The three markdown stub templates live under references/, not scripts/: the
# script-structure test reads every .md under scripts/ as a script doc, and the
# packaging allowlist has no extension for a template. They are data, not code.
MD_TEMPLATE_DIR = Path(__file__).resolve().parents[2] / "references" / "decision-templates"


def enrich(spec: dict[str, Any]) -> dict[str, Any]:
    """Derive helper fields for template rendering. Pure , does not mutate spec."""
    ctx = dict(spec)

    # slug variants
    slug = spec.get("slug", "")
    ctx["slugUnderscored"] = slug.replace("-", "_")

    # Resolve recommended option object
    options = spec.get("options", [])
    rec_id = spec.get("recommended", "")
    rec_obj = next((o for o in options if o.get("id") == rec_id), {})
    ctx["recommended"] = {
        "id": rec_id,
        "name": rec_obj.get("name", ""),
        "summary": rec_obj.get("summary", ""),
        "pros": rec_obj.get("pros", []),
        "cons": rec_obj.get("cons", []),
    }

    # composite[rec_id] → recommended composite score
    composite = spec.get("composite", {})
    ctx["composite"] = {**composite, "recommended": composite.get(rec_id, 0.0)}

    # runner-up: second-highest composite, excluding recommended
    ranked = sorted(
        [(oid, score) for oid, score in composite.items() if oid != rec_id],
        key=lambda kv: kv[1],
        reverse=True,
    )
    if ranked:
        run_id, run_score = ranked[0]
        run_obj = next((o for o in options if o.get("id") == run_id), {})
        ctx["runnerUp"] = {
            "id": run_id,
            "name": run_obj.get("name", ""),
            "composite": run_score,
            "delta": composite.get(rec_id, 0) - run_score,
        }
    else:
        ctx["runnerUp"] = {"id": "", "name": "", "composite": 0, "delta": 0}

    # Counts
    ctx["nOptions"] = len(options)
    ctx["nOtherOptions"] = max(0, len(options) - 1)
    dimensions = spec.get("dimensions", [])
    ctx["nDims"] = len(dimensions)
    filing = dict(spec.get("filingPlan", {}) or {})
    ctx["nIssues"] = len(filing.get("issues", []))

    # Coalesce top-level `milestone` into `filingPlan.milestone` so templates
    # can read either location uniformly. The from_brainstorm CLI's --milestone
    # writes to spec.milestone (top-level) but issue.template.md reads filingPlan
    # , without this, the title would render with an empty leading ",".
    if not filing.get("milestone") and spec.get("milestone"):
        filing["milestone"] = spec["milestone"]
    ctx["filingPlan"] = filing

    # index.html is not part of the stub set, so the issue.md link is always suppressed.
    # For category=dev the file never lands on disk, so the issue.md "open
    # index.html" link must be suppressed (#183 symptom 2).
    ctx["hasIndexHtml"] = False

    # Per-dimension score table for the recommended-vs-runner-up diff in
    # decision.md. Each row: { name, recScore, runScore, delta }.
    scores = spec.get("scores", {}) or {}
    rec_scores = scores.get(rec_id, {}) or {}
    run_id_for_rows = ctx["runnerUp"]["id"]
    run_scores = scores.get(run_id_for_rows, {}) if run_id_for_rows else {}
    rec_dim_rows = []
    for dim in dimensions:
        dim_id = dim.get("id", "")
        rec_v = rec_scores.get(dim_id, 0)
        run_v = run_scores.get(dim_id, 0)
        rec_dim_rows.append(
            {
                "name": dim.get("name", dim_id),
                "id": dim_id,
                "recScore": rec_v,
                "runScore": run_v,
                "delta": rec_v - run_v,
            }
        )
    ctx["recommendedDimRows"] = rec_dim_rows

    # Output root / URL templates (set by caller after routing)
    ctx.setdefault("outputRoot", "")
    ctx.setdefault("outputUrl", "")
    ctx.setdefault("milestoneUrl", "")
    ctx.setdefault("worktreePath", "")
    ctx.setdefault("oneLiner", spec.get("topic", ""))

    return ctx


def render_stubs(spec_path: Path, output_root: Path | None = None) -> dict[str, str]:
    """Render the 3 stubs. Returns dict of {filename: content}. Does not write."""
    spec = json.loads(spec_path.read_text(encoding="utf-8"))
    ctx = enrich(spec)
    if output_root is not None:
        ctx["outputRoot"] = str(output_root)

    out: dict[str, str] = {}
    for name in TEMPLATE_NAMES:
        stem, ext = name.rsplit(".", 1)
        tmpl_path = (MD_TEMPLATE_DIR if ext == "md" else TEMPLATE_DIR) / f"{stem}.template.{ext}"
        if tmpl_path.name not in TEMPLATE_FILES and ext == "md":
            raise FileNotFoundError(f"Unknown stub template: {tmpl_path.name}")
        if not tmpl_path.is_file():
            raise FileNotFoundError(f"Template not found: {tmpl_path}")
        out[name] = render(tmpl_path.read_text(encoding="utf-8"), ctx)
    return out


def _main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(description="Generate decision/issue/memory stubs from spec.json")
    p.add_argument("spec", type=Path, help="Path to spec.json")
    p.add_argument(
        "--output-root",
        type=Path,
        default=None,
        help="Override output folder (default: spec.json's parent directory)",
    )
    p.add_argument("--dry-run", action="store_true", help="Print to stdout, do not write files")
    args = p.parse_args(argv)

    if not args.spec.is_file():
        print(f"error: spec not found: {args.spec}", file=sys.stderr)
        return 1
    out_root = (args.output_root or args.spec.parent).resolve()
    rendered = render_stubs(args.spec, out_root)

    if args.dry_run:
        for name, content in rendered.items():
            print(f"--- {name} ---")
            print(content)
        return 0

    out_root.mkdir(parents=True, exist_ok=True)
    for name, content in rendered.items():
        (out_root / name).write_text(content, encoding="utf-8")
        print(f"wrote {out_root / name}")
    return 0


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
