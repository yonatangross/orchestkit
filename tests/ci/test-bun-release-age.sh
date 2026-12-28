#!/usr/bin/env bash
# Test: every folder with a tracked bun.lock tells bun to refuse versions younger than 14 days.
#
# Renovate's minimumReleaseAge judges only the version it proposes. bun then writes the newest
# version the range allows: #5981 proposed minimatch 11.0.13 and the lock took 11.0.28, 1 day old.
# bun reads bunfig.toml only from the folder it installs in, so each lock needs its own file.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
MIN=1209600 # 14 days in seconds

# A change under mods/ reaches machines that update by themselves, so these wait for the next
# real mods change. Take a folder out when it gets its bunfig.toml.
WAITING="mods/lesson-cards mods/memory-lens mods/prompt-enhancer mods/secrets-veil"

# Our own package on the private registry: the only name that may be excluded without a version.
OWN="@yonatan-hq/analytics"

# Prints the [install] minimumReleaseAge of a bunfig.toml, or nothing.
age_of() {
  awk '
    /^[[:space:]]*\[/ { on = ($0 ~ /^[[:space:]]*\[install\][[:space:]]*(#.*)?$/); next }
    on && /^[[:space:]]*minimumReleaseAge[[:space:]]*=/ {
      sub(/^[^=]*=[[:space:]]*/, ""); sub(/[[:space:]]*(#.*)?$/, ""); print; exit
    }' "$1"
}

# Prints every name in minimumReleaseAgeExcludes, 1 per line, also from a list over several lines.
# Prints "unreadable list" when the key is there and no list follows.
excludes_of() {
  awk '
    { sub(/#.*/, ""); text = text " " $0 }
    END {
      if (!match(text, /minimumReleaseAgeExcludes/)) exit
      text = substr(text, RSTART)
      if (!match(text, /^minimumReleaseAgeExcludes["\047]?[[:space:]]*=[[:space:]]*\[[^]]*\]/)) {
        print "unreadable list"; exit
      }
      n = split(substr(text, 1, RLENGTH), part, /["\047]/)
      for (i = (part[1] ~ /=/ ? 2 : 3); i <= n; i += 2) print part[i]
    }' "$1"
}

# check <root> <waiting folders>: lock folders come from stdin, 1 per line.
check() {
  local root="$1" waiting=" $2 " dir age name n=0 bad=0 protected="" later=""
  while IFS= read -r dir; do
    n=$((n + 1))
    if [[ "$waiting" == *" $dir "* ]]; then
      waiting="${waiting/ $dir / }"
      later="$later $dir"
      if [[ -f "$root/$dir/bunfig.toml" ]]; then
        echo "FAIL: $dir has a bunfig.toml, take it out of WAITING"
        bad=1
      fi
      continue
    fi
    if [[ ! -f "$root/$dir/bunfig.toml" ]]; then
      echo "FAIL: $dir has a bun.lock and no bunfig.toml"
      bad=1
      continue
    fi
    age="$(age_of "$root/$dir/bunfig.toml")"
    if [[ ! "$age" =~ ^[0-9]+$ ]] || ((age < MIN)); then
      echo "FAIL: $dir/bunfig.toml needs [install] minimumReleaseAge of at least $MIN, found '${age}'"
      bad=1
    fi
    while IFS= read -r name; do
      [[ -z "$name" || "$name" == "$OWN" ]] && continue
      if [[ ! "$name" =~ ^@?[^@]+@[0-9]+\.[0-9]+\.[0-9]+[0-9A-Za-z.+-]*$ ]]; then
        echo "FAIL: $dir/bunfig.toml excludes '$name': write name@1.2.3, a bare name lets in every later version"
        bad=1
      fi
    done < <(excludes_of "$root/$dir/bunfig.toml")
    protected="$protected $dir"
  done
  if [[ -n "${waiting// /}" ]]; then
    echo "FAIL: WAITING names a folder without a bun.lock:$waiting"
    bad=1
  fi
  if ((n == 0)); then
    echo "FAIL: no bun.lock found"
    bad=1
  fi
  if ((!bad)); then
    echo "protected ($(wc -w <<< "$protected" | tr -d ' ')):${protected:- none}"
    echo "waiting, NOT protected ($(wc -w <<< "$later" | tr -d ' ')):${later:- none}"
  fi
  return "$bad"
}

TMP="$(mktemp -d "${TMPDIR:-/tmp}/ork-age.XXXXXX")"
trap 'rm -rf "$TMP"' EXIT
fails=0

# expect <0|1> <label> <bunfig text or -> <waiting> <lock folders>
expect() {
  local want="$1" label="$2" rc=0
  rm -rf "$TMP/a"
  mkdir -p "$TMP/a"
  [[ "$3" == - ]] || printf '%b' "$3" > "$TMP/a/bunfig.toml"
  printf '%s' "$5" | check "$TMP" "$4" > "$TMP/out" || rc=1
  if [[ "$rc" == "$want" ]]; then
    echo "ok: $label"
  else
    echo "FAIL: $label (want $want, got $rc)"
    cat "$TMP/out"
    fails=1
  fi
}
A=$'a\n'
expect 0 "14 days pass" '[install]\nminimumReleaseAge = 1209600 # 14 days\n' "" "$A"
expect 1 "a missing file is refused" - "" "$A"
expect 1 "13 days are refused" '[install]\nminimumReleaseAge = 1123200\n' "" "$A"
expect 1 "the key in another section is refused" '[test]\nminimumReleaseAge = 1209600\n' "" "$A"
expect 1 "a commented key is refused" '[install]\n# minimumReleaseAge = 1209600\n' "" "$A"
expect 0 "a waiting folder passes" - "a" "$A"
expect 1 "a waiting folder with a file is refused" '[install]\nminimumReleaseAge = 1209600\n' "a" "$A"
expect 1 "a stale waiting folder is refused" '[install]\nminimumReleaseAge = 1209600\n' "gone" "$A"
expect 1 "an empty list is refused" - "" ""
expect 0 "an exclude with a version passes" '[install]\nminimumReleaseAge = 1209600\nminimumReleaseAgeExcludes = ["minimatch@11.0.28"]\n' "" "$A"
expect 0 "our own package passes without a version" '[install]\nminimumReleaseAge = 1209600\nminimumReleaseAgeExcludes = ["@yonatan-hq/analytics"]\n' "" "$A"
expect 0 "a commented exclude passes" '[install]\nminimumReleaseAge = 1209600\n# minimumReleaseAgeExcludes = ["minimatch"]\n' "" "$A"
expect 1 "an exclude without a version is refused" '[install]\nminimumReleaseAge = 1209600\nminimumReleaseAgeExcludes = ["minimatch"]\n' "" "$A"
expect 1 "a scoped exclude without a version is refused" '[install]\nminimumReleaseAge = 1209600\nminimumReleaseAgeExcludes = ["@isaacs/x"]\n' "" "$A"
expect 1 "a range is refused" '[install]\nminimumReleaseAge = 1209600\nminimumReleaseAgeExcludes = ["minimatch@^11"]\n' "" "$A"
expect 1 "a bare name on a later line is refused" '[install]\nminimumReleaseAge = 1209600\nminimumReleaseAgeExcludes = [\n  "a@1.2.3", # why\n  "minimatch",\n]\n' "" "$A"
expect 1 "a quoted key with a bare name is refused" '[install]\nminimumReleaseAge = 1209600\n"minimumReleaseAgeExcludes" = ["minimatch"]\n' "" "$A"

git -C "$ROOT" ls-files -- 'bun.lock' '*/bun.lock' > "$TMP/locks"
sed -e 's|/bun\.lock$||' -e 's|^bun\.lock$|.|' "$TMP/locks" > "$TMP/dirs"
if check "$ROOT" "$WAITING" < "$TMP/dirs"; then
  echo "ok: $(wc -l < "$TMP/dirs" | tr -d ' ') folders with a bun.lock looked at"
else
  fails=1
fi

if ((fails)); then
  echo "FAIL: bun release age"
  exit 1
fi
echo "PASS: bun release age"
