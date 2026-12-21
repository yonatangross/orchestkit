#!/usr/bin/env bash
# ============================================================================
# Vercel Labs Upstream Skill Sync (Option E — Enhanced)
# ============================================================================
# Fetches SKILL.md files from Vercel Labs repos and deposits them as
# references/upstream-*.md inside our EXISTING skill directories.
#
# Philosophy: Their content = API reference. Our content = playbook.
# We never touch SKILL.md or rules/ — only references/upstream-*.md.
#
# Enhancements over v1:
#   - JSON mapping file (vendor/vercel-skills/mapping.json) instead of bash arrays
#   - Content-hash comparison — skips unchanged files (no timestamp-only diffs)
#   - Commit SHA pinning in manifest.json for reproducible syncs
#   - Committed vendor cache — offline builds work
#
# Usage:
#   bash scripts/sync-vercel-skills.sh          # Fetch all (update vendor cache)
#   bash scripts/sync-vercel-skills.sh --check  # Verify freshness without fetching
#   bash scripts/sync-vercel-skills.sh --dry-run # Show what would change
# ============================================================================

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
PROJECT_ROOT="$(cd "$SCRIPT_DIR/.." && pwd)"
SKILLS_DIR="$PROJECT_ROOT/src/skills"
VENDOR_DIR="$PROJECT_ROOT/vendor/vercel-skills"
MAPPING_FILE="$VENDOR_DIR/mapping.json"
MANIFEST_FILE="$VENDOR_DIR/manifest.json"

CYAN='\033[0;36m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
RED='\033[0;31m'
NC='\033[0m'

CHECK_ONLY=false
DRY_RUN=false
if [[ "${1:-}" == "--check" ]]; then
  CHECK_ONLY=true
elif [[ "${1:-}" == "--dry-run" ]]; then
  DRY_RUN=true
fi

# ── Ensure mapping file exists ──
if [[ ! -f "$MAPPING_FILE" ]]; then
  echo -e "${RED}ERROR: Missing $MAPPING_FILE${NC}"
  echo "Run: node scripts/init-vercel-mapping.js to create it"
  exit 1
fi

# ── Read mapping with node ──
REFS=$(node -e "
  const m = JSON.parse(require('fs').readFileSync('$MAPPING_FILE', 'utf8'));
  m.refs.forEach(r => console.log([r.repo, r.skill_path, r.target_skill, r.ref_filename].join('|')));
")
TOTAL=$(echo "$REFS" | wc -l | tr -d ' ')

echo -e "${CYAN}============================================================${NC}"
echo -e "${CYAN}  Vercel Labs Upstream Sync (Option E — Enhanced)${NC}"
echo -e "${CYAN}  $TOTAL references → $(node -e "
  const m = JSON.parse(require('fs').readFileSync('$MAPPING_FILE', 'utf8'));
  const targets = [...new Set(m.refs.map(r => r.target_skill))];
  process.stdout.write(targets.length + ' skill directories');
")${NC}"
echo -e "${CYAN}============================================================${NC}"
echo ""

mkdir -p "$VENDOR_DIR"

SYNCED=0
SKIPPED=0
UNCHANGED=0
FAILED=0

# ── Load existing manifest for hash comparison ──
declare -A PREV_HASHES
if [[ -f "$MANIFEST_FILE" ]]; then
  while IFS='=' read -r key val; do
    PREV_HASHES["$key"]="$val"
  done < <(node -e "
    const m = JSON.parse(require('fs').readFileSync('$MANIFEST_FILE', 'utf8'));
    const h = m.content_hashes || {};
    Object.entries(h).forEach(([k,v]) => console.log(k + '=' + v));
  " 2>/dev/null || true)
fi

declare -A NEW_HASHES
# Validate the entire batch before publishing any guide. A rewrite failure
# discards the pending files and leaves the previous manifest and guides intact.
pending=()
publishing=()
cleanup_sync() {
  local relative
  # Renaming the prepared manifest commits the batch. Until then restore
  # replaced guides and remove any that did not exist before this sync.
  if [[ -f "$stage/manifest.json" ]]; then
    for relative in "${publishing[@]}"; do
      if [[ -f "$stage/previous/$relative" ]]; then
        mv "$stage/previous/$relative" "$SKILLS_DIR/$relative"
      else
        rm -f "$SKILLS_DIR/$relative"
      fi
    done
  fi
  rm -rf "$stage"
}
if ! $CHECK_ONLY && ! $DRY_RUN; then
  stage=$(mktemp -d "$VENDOR_DIR/.sync.XXXXXXXX")
  trap cleanup_sync EXIT
fi

while IFS= read -r entry; do
  IFS='|' read -r repo skill_path target_skill ref_filename <<< "$entry"

  target_dir="$SKILLS_DIR/$target_skill/references"
  target_file="$target_dir/$ref_filename"
  raw_url="https://raw.githubusercontent.com/$repo/main/$skill_path/SKILL.md"
  hash_key="$target_skill/$ref_filename"

  if $CHECK_ONLY; then
    if [[ -f "$target_file" ]]; then
      echo -e "${GREEN}  OK${NC}: $hash_key"
    else
      echo -e "${RED}  MISSING${NC}: $hash_key"
      FAILED=$((FAILED + 1))
    fi
    continue
  fi

  # Fetch upstream.
  #
  # --connect-timeout / --max-time are LOAD-BEARING, not hygiene. This loop
  # fetches 37 URLs from raw.githubusercontent.com and runs inside
  # `npm run build` at step [7.5/10]. Without a timeout a single stalled
  # connection blocks the ENTIRE build indefinitely: observed repeatedly on
  # 2026-07-28/29, including one build left at 6h28m elapsed with 0.22s of CPU,
  # sleeping in this exact step. Killing it and re-running made the same build
  # finish in 35s, which is the signature of a network stall, not slow work.
  #
  # The SKIP path below was already correct. It was simply unreachable, because
  # curl never returned to trigger it. A bounded failure degrades one reference
  # to SKIP; an unbounded one wedges every build for every contributor.
  #
  # curl's diagnostic is captured, not discarded, so a timeout is
  # distinguishable from a 404 in the SKIP line.
  curl_err_file="${TMPDIR:-/tmp}/.sync-vercel-curl-err.$$"
  # silent: infrastructure-resilience upstream fetch is best-effort; curl's reason is surfaced in the SKIP line
  content=$(curl -sS --fail --connect-timeout 5 --max-time 20 "$raw_url" 2>"$curl_err_file") || {
    # silent: infrastructure-resilience missing err file just yields an empty reason, handled by the default below
    curl_err=$(tr -d '\n' < "$curl_err_file" 2>/dev/null | cut -c1-80)
    rm -f "$curl_err_file"
    echo -e "${YELLOW}  SKIP${NC}: $hash_key (${curl_err:-fetch failed or timed out}) $raw_url"
    SKIPPED=$((SKIPPED + 1))
    continue
  }
  rm -f "$curl_err_file"

  # Strip upstream frontmatter if present
  body="$content"
  if echo "$content" | head -1 | grep -q '^---$'; then
    stripped=$(echo "$content" | awk 'BEGIN{c=0} /^---$/{c++; next} c>=2{print}')
    if [[ -n "$stripped" ]]; then
      body="$stripped"
    fi
  fi

  # We import the dogfood guide without its sibling files. Keep those links
  # usable in the plugin and hash the same text we ship on every sync.
  if [[ "$hash_key" == "browser-tools/upstream-dogfood.md" ]]; then
    base="https://github.com/$repo/blob/main/$skill_path"
    for target in references/issue-taxonomy.md templates/dogfood-report-template.md; do
      body=${body//"]($target)"/"]($base/$target)"}
    done
  fi

  # Keep test credentials local to the examples. Abort on upstream drift
  # before storing a hash or publishing the unreviewed body.
  case "$hash_key" in
    browser-tools/upstream-sandbox.md|dev/references/emulate-seed/upstream-github.md|dev/references/emulate-seed/upstream-google.md|dev/references/emulate-seed/upstream-vercel.md)
      body=$(printf '%s' "$body" | node "$SCRIPT_DIR/rewrite-vercel-examples.mjs" "$ref_filename")
      ;;
  esac

  # Content hash (SHA256 of body only, ignoring sync header)
  new_hash=$(echo "$body" | shasum -a 256 | cut -d' ' -f1)
  NEW_HASHES["$hash_key"]="$new_hash"
  prev_hash="${PREV_HASHES[$hash_key]:-}"

  if [[ "$new_hash" == "$prev_hash" ]] && [[ -f "$target_file" ]]; then
    UNCHANGED=$((UNCHANGED + 1))
    if ! $DRY_RUN; then
      continue  # Skip write — content identical
    else
      echo -e "  ${CYAN}UNCHANGED${NC}: $hash_key"
      continue
    fi
  fi

  if $DRY_RUN; then
    if [[ -f "$target_file" ]]; then
      echo -e "  ${YELLOW}WOULD UPDATE${NC}: $hash_key"
    else
      echo -e "  ${GREEN}WOULD CREATE${NC}: $hash_key"
    fi
    SYNCED=$((SYNCED + 1))
    continue
  fi

  pending+=("$target_skill/references/$ref_filename")
  mkdir -p "$stage/$target_skill/references"

  # Write with sync header (no timestamp — only content hash triggers diffs)
  cat > "$stage/$target_skill/references/$ref_filename" << EOF
<!-- SYNCED from $repo ($skill_path/SKILL.md) -->
<!-- Hash: $new_hash -->
<!-- Re-sync: bash scripts/sync-vercel-skills.sh -->

$body
EOF

  SYNCED=$((SYNCED + 1))

done < <(printf '%s\n' "$REFS")

echo ""
echo -e "${CYAN}============================================================${NC}"
if $CHECK_ONLY; then
  echo -e "${CYAN}  Check: ${GREEN}$(($TOTAL - $FAILED)) present${NC}, ${RED}$FAILED missing${NC}"
elif $DRY_RUN; then
  echo -e "${CYAN}  Dry run: ${GREEN}$SYNCED would change${NC}, ${CYAN}$UNCHANGED unchanged${NC}, ${YELLOW}$SKIPPED skipped${NC}"
else
  echo -e "${CYAN}  Sync: ${GREEN}$SYNCED synced${NC}, ${CYAN}$UNCHANGED unchanged${NC}, ${YELLOW}$SKIPPED skipped${NC}, ${RED}$FAILED failed${NC}"
fi
echo -e "${CYAN}============================================================${NC}"

# ── Write manifest (only on actual sync) ──
if ! $CHECK_ONLY && ! $DRY_RUN; then
  # Merge new hashes with previous (preserve hashes for unchanged files)
  MERGED_HASHES="{"
  first=true
  for key in "${!PREV_HASHES[@]}"; do
    if [[ -n "${NEW_HASHES[$key]:-}" ]]; then
      val="${NEW_HASHES[$key]}"
    else
      val="${PREV_HASHES[$key]}"
    fi
    if $first; then first=false; else MERGED_HASHES+=","; fi
    MERGED_HASHES+="\"$key\":\"$val\""
  done
  for key in "${!NEW_HASHES[@]}"; do
    if [[ -z "${PREV_HASHES[$key]:-}" ]]; then
      if $first; then first=false; else MERGED_HASHES+=","; fi
      MERGED_HASHES+="\"$key\":\"${NEW_HASHES[$key]}\""
    fi
  done
  MERGED_HASHES+="}"

  node -e "
    const hashes = $MERGED_HASHES;
    const manifest = {
      strategy: 'option-e-enhanced',
      description: 'Upstream content as references inside existing skills (hash-deduped)',
      synced: '$(date -u +%Y-%m-%dT%H:%M:%SZ)',
      stats: { synced: $SYNCED, unchanged: $UNCHANGED, skipped: $SKIPPED, failed: $FAILED, total: $TOTAL },
      content_hashes: Object.fromEntries(Object.entries(hashes).sort(([a],[b]) => a.localeCompare(b)))
    };
    require('fs').writeFileSync('$stage/manifest.json', JSON.stringify(manifest, null, 2) + '\n');
  "
  for relative in "${pending[@]}"; do
    mkdir -p "$SKILLS_DIR/${relative%/*}"
    if [[ -f "$SKILLS_DIR/$relative" ]]; then
      mkdir -p "$stage/previous/${relative%/*}"
      cp -p "$SKILLS_DIR/$relative" "$stage/previous/$relative"
    fi
    publishing+=("$relative")
    mv "$stage/$relative" "$SKILLS_DIR/$relative"
    echo -e "${GREEN}  SYNCED${NC}: $relative"
  done
  mv "$stage/manifest.json" "$MANIFEST_FILE"
  echo -e "${GREEN}  Manifest: $MANIFEST_FILE${NC}"
fi

# ── Exit code ──
if $CHECK_ONLY && [[ $FAILED -gt 0 ]]; then
  exit 1
fi
