"""Consume /ork:brainstorm Phase 5 JSON, emit a spec.json.

The /ork:brainstorm skill emits scored options to a handoff file
(default: `$CLAUDE_JOB_DIR/brainstorm.json`). The shape is decision-adjacent
but lighter , no slug, no category, no milestone, etc. This script merges
that scored-options payload with author-provided metadata to produce a
spec.json that validates against templates/spec.schema.json.

CLI:
    python3 from_brainstorm.py BRAINSTORM_JSON \\
        --slug <kebab> --topic "..." --category <c> \\
        [--owner <handle>] [--milestone "M<NNN> , ..."] \\
        [--rationale "..."] [--recommended <optId>] \\
        [--output spec.json] [--dry-run]

Expected brainstorm JSON shape (any subset works; missing fields default empty):

    {
      "options": [
        { "id": "A", "name": "...", "summary": "...", "pros": [...], "cons": [...] }
      ],
      "dimensions": [
        { "id": "ttm", "name": "...", "weight": 1.0 }
      ],
      "scores": { "A": { "ttm": 9, ... }, ... },
      "composite": { "A": 7.75, ... },        // optional
      "recommended": "M",                      // optional; CLI flag overrides
      "rationale": "...",                      // optional
      "devilsAdvocate": [...]                  // optional
    }
"""

from __future__ import annotations

import argparse
import json
import sys
from datetime import date
from pathlib import Path
from typing import Any

VALID_CATEGORIES = ("infra", "dev", "product", "ops")


def build_spec(
    brainstorm: dict[str, Any],
    *,
    slug: str,
    topic: str,
    category: str,
    owner: str | None = None,
    milestone: str | None = None,
    rationale: str | None = None,
    recommended: str | None = None,
    created_at: str | None = None,
) -> dict[str, Any]:
    """Merge brainstorm payload with metadata. Pure , does not touch filesystem."""
    if category not in VALID_CATEGORIES:
        raise ValueError(f"category={category!r} not one of {VALID_CATEGORIES}")

    options = list(brainstorm.get("options", []))
    dimensions = list(brainstorm.get("dimensions", []))
    scores = dict(brainstorm.get("scores", {}))

    if len(options) < 2:
        raise ValueError(f"brainstorm has {len(options)} options; need at least 2")
    if len(dimensions) < 2:
        raise ValueError(
            f"brainstorm has {len(dimensions)} dimensions; need at least 2"
        )

    # recommended: CLI flag overrides brainstorm-embedded value; both optional
    rec_id = recommended or brainstorm.get("recommended")
    if not rec_id:
        # Fallback: pick the highest composite, else the highest mean score
        composite = brainstorm.get("composite", {})
        if composite:
            rec_id = max(composite, key=lambda k: composite[k])
        else:
            means = {oid: _mean_scores(scores.get(oid, {})) for oid in scores}
            if means:
                rec_id = max(means, key=lambda k: means[k])
            else:
                raise ValueError(
                    "could not derive --recommended: brainstorm has no composite or scores"
                )

    # Validate rec_id is one of the option ids (drop None values for sortability)
    option_ids: set[str] = {
        o["id"] for o in options if isinstance(o, dict) and isinstance(o.get("id"), str)
    }
    if rec_id not in option_ids:
        raise ValueError(
            f"recommended={rec_id!r} not in options[].id ({sorted(option_ids)})"
        )

    composite = dict(
        brainstorm.get("composite") or _compute_composite(scores, dimensions)
    )

    spec: dict[str, Any] = {
        "schemaVersion": 1,
        "slug": slug,
        "topic": topic,
        "category": category,
        "createdAt": created_at or date.today().isoformat(),
        "status": "open",
        "options": options,
        "dimensions": dimensions,
        "scores": scores,
        "composite": composite,
        "recommended": rec_id,
    }
    if owner is not None:
        spec["owner"] = owner
    if milestone is not None:
        spec["milestone"] = milestone
    if rationale is not None or brainstorm.get("rationale"):
        spec["rationale"] = rationale or brainstorm.get("rationale")
    if brainstorm.get("devilsAdvocate"):
        spec["devilsAdvocate"] = _normalize_devils_advocate(
            brainstorm["devilsAdvocate"]
        )
    return spec


def _normalize_devils_advocate(da: Any) -> list[dict[str, Any]]:
    """Coerce string-form devilsAdvocate to the schema's object-form.

    /ork:brainstorm Phase 5 emits devilsAdvocate as string[], but spec.schema.json
    requires [{concern: str, ...}]. Wrap strings as {"concern": s}; pass dicts
    through unchanged so callers that already conform aren't disturbed.
    """
    if not isinstance(da, list):
        return []
    out: list[dict[str, Any]] = []
    for item in da:
        if isinstance(item, str):
            stripped = item.strip()
            if stripped:
                out.append({"concern": stripped})
        elif isinstance(item, dict):
            out.append(item)
    return out


def _mean_scores(score_dict: dict[str, Any]) -> float:
    values = [v for v in score_dict.values() if isinstance(v, (int, float))]
    return sum(values) / len(values) if values else 0.0


def _compute_composite(
    scores: dict[str, dict[str, Any]],
    dimensions: list[dict[str, Any]],
) -> dict[str, float]:
    """Unweighted mean of scores[optId][dimId] across declared dimensions, 2dp."""
    dim_ids = [d.get("id") for d in dimensions if isinstance(d, dict) and d.get("id")]
    out: dict[str, float] = {}
    for opt_id, opt_scores in scores.items():
        if not isinstance(opt_scores, dict):
            continue
        vals = [
            float(opt_scores[d])
            for d in dim_ids
            if d in opt_scores and isinstance(opt_scores[d], (int, float))
        ]
        if vals:
            out[opt_id] = round(sum(vals) / len(vals), 2)
    return out


def _main(argv: list[str]) -> int:
    p = argparse.ArgumentParser(
        description="Build a spec.json from /ork:brainstorm Phase 5 JSON + metadata."
    )
    p.add_argument(
        "brainstorm",
        type=Path,
        help="Path to brainstorm JSON (default location: $CLAUDE_JOB_DIR/brainstorm.json)",
    )
    p.add_argument("--slug", required=True)
    p.add_argument("--topic", required=True)
    p.add_argument("--category", required=True, choices=list(VALID_CATEGORIES))
    p.add_argument("--owner", default=None)
    p.add_argument("--milestone", default=None)
    p.add_argument("--rationale", default=None)
    p.add_argument(
        "--recommended", default=None, help="Overrides brainstorm.recommended"
    )
    p.add_argument("--created-at", default=None, help="ISO date; default = today")
    p.add_argument(
        "--output",
        type=Path,
        default=None,
        help="Write spec.json here. Default: print to stdout.",
    )
    args = p.parse_args(argv)

    if not args.brainstorm.is_file():
        print(f"error: brainstorm not found: {args.brainstorm}", file=sys.stderr)
        return 1
    try:
        brainstorm = json.loads(args.brainstorm.read_text(encoding="utf-8"))
    except json.JSONDecodeError as e:
        print(f"error: brainstorm not valid JSON: {e}", file=sys.stderr)
        return 1

    try:
        spec = build_spec(
            brainstorm,
            slug=args.slug,
            topic=args.topic,
            category=args.category,
            owner=args.owner,
            milestone=args.milestone,
            rationale=args.rationale,
            recommended=args.recommended,
            created_at=args.created_at,
        )
    except ValueError as e:
        print(f"error: {e}", file=sys.stderr)
        return 1

    serialized = json.dumps(spec, indent=2, ensure_ascii=False) + "\n"
    if args.output is None:
        sys.stdout.write(serialized)
    else:
        # Auto-create parent dirs so callers don't need an mkdir step
        # (surfaced by M170.6 dogfood , first real run hit FileNotFoundError)
        args.output.parent.mkdir(parents=True, exist_ok=True)
        args.output.write_text(serialized, encoding="utf-8")
        print(f"wrote {args.output} ({args.output.stat().st_size} bytes)")
    return 0


if __name__ == "__main__":
    raise SystemExit(_main(sys.argv[1:]))
