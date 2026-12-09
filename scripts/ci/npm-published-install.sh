#!/usr/bin/env bash
# The published install path, proven with npm: pack the package the way a release does, install
# the tarball with npm into a clean directory, and run what a user runs (`npx <bin>`, `import`,
# `require`).
#
# Why this gate exists: people get these packages with `npx orchestkit` and `npm i
# @orchestkit/hook-contract`. The repo's own tests run the source tree and ./dist directly, so a
# package that packs without its bin target or its shebang, with an export that points at a file
# left out of `files`, or with an export, bin or `files` entry dropped on the way into the tarball,
# is green here and broken for every user. (The exec bit is not checked: npm sets it on every bin
# target at install, so a tarball without it still runs.) It also pins the user path to npm,
# whatever tool the repo itself installs with.
#
# Usage:
#   scripts/ci/npm-published-install.sh                 the real packages (the list below)
#   scripts/ci/npm-published-install.sh --pkg DIR [--bin NAME]... [--no-exports]
#
# For each package:
#   1. `npm pack` into a temp dir (the files a publish would upload).
#   2. `npm install <tarball>` in an empty project, with an empty npm cache and no user config.
#   3. Every --bin NAME must be linked in node_modules/.bin, and `npx --no-install NAME --version`
#      must exit 0 and print the packed version. A bin the manifest declares but the caller did
#      not name fails too, so the two lists cannot drift.
#   4. Every `exports` subpath with an `import` or `require` target must load that way from the
#      clean project (skipped with --no-exports, or when the package has no exports map).
#   5. The installed package.json must carry the same `exports`, `bin` and `files` as the SOURCE
#      package.json, read before the pack, so a pack step that drops an export fails (checks 3
#      and 4 read the installed manifest and would never see what is missing from it).
#
# Fail closed: a package dir with no package.json, a pack that yields no tarball, a package that
# asks for zero bins AND has zero loadable exports (nothing was checked) all exit 2, never 0.
# Exit status: 0 every check passed, 1 the installed package is broken, 2 could not check.

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"

PKG_DIRS=()
BINS=()
CHECK_EXPORTS=1

while [[ $# -gt 0 ]]; do
  case "$1" in
    --pkg) PKG_DIRS+=("${2:?--pkg needs a directory}"); shift 2 ;;
    --bin) BINS+=("${2:?--bin needs a name}"); shift 2 ;;
    --no-exports) CHECK_EXPORTS=0; shift ;;
    -h|--help) sed -n '2,32p' "${BASH_SOURCE[0]}"; exit 0 ;;
    *) echo "npm-published-install: unknown argument: $1" >&2; exit 2 ;;
  esac
done

WORK="$(mktemp -d "${TMPDIR:-/tmp}/npm-published-install.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT

# npm must not read the caller's config or reuse the caller's cache: the point is a clean machine.
export npm_config_cache="$WORK/npm-cache"
export npm_config_userconfig="$WORK/empty-npmrc"
export npm_config_update_notifier=false
export npm_config_audit=false
export npm_config_fund=false
: > "$npm_config_userconfig"

FAILED=0
fail() { echo "  FAIL: $*"; FAILED=1; }
pass() { echo "  PASS: $*"; }

# shape FILE: the exports, bin and files of a manifest as one canonical JSON line (keys sorted,
# a string bin turned into its { name: path } map, leading "./" dropped from bin paths).
shape() {
  node -e '
    const pkg = require(process.argv[1]);
    const sort = (v) => Array.isArray(v) ? v.map(sort)
      : v && typeof v === "object" ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sort(v[k])]))
      : v;
    let bin = pkg.bin;
    if (typeof bin === "string") bin = { [pkg.name.split("/").pop()]: bin };
    if (bin) bin = Object.fromEntries(Object.entries(bin).map(([k, v]) => [k, String(v).replace(/^\.\//, "")]));
    console.log(JSON.stringify(sort({ exports: pkg.exports ?? null, bin: bin ?? null, files: pkg.files ?? null })));
  ' "$1"
}

# check_package DIR CHECK_EXPORTS BIN...
check_package() {
  local dir="$1" check_exports="$2"; shift 2
  local want_bins=("$@")
  local abs
  abs="$(cd "$dir" 2>/dev/null && pwd)" || { echo "CANNOT CHECK: no such package dir: $dir" >&2; exit 2; }
  [[ -f "$abs/package.json" ]] || { echo "CANNOT CHECK: $dir has no package.json" >&2; exit 2; }

  local name version
  name="$(node -p 'require(process.argv[1]).name' "$abs/package.json")"
  version="$(node -p 'require(process.argv[1]).version' "$abs/package.json")"
  echo "=== $name@$version ($dir) ==="
  local expected
  expected="$(shape "$abs/package.json")" || { echo "CANNOT CHECK: cannot read the manifest of $name" >&2; exit 2; }

  local slug out proj tarball
  slug="$(printf '%s' "$name" | tr -c 'A-Za-z0-9' '_')"
  out="$WORK/$slug-pack"; proj="$WORK/$slug-project"
  mkdir -p "$out" "$proj"

  if ! (cd "$abs" && npm pack --silent --pack-destination "$out" >"$out/pack.log" 2>&1); then
    cat "$out/pack.log" >&2
    echo "CANNOT CHECK: npm pack failed for $name" >&2; exit 2
  fi
  tarball="$(find "$out" -maxdepth 1 -name '*.tgz' -type f | head -1)"
  [[ -n "$tarball" ]] || { echo "CANNOT CHECK: npm pack produced no tarball for $name" >&2; exit 2; }
  echo "  packed: $(basename "$tarball") ($(wc -c < "$tarball" | tr -d ' ') bytes)"

  printf '{"name":"clean-install-probe","version":"0.0.0","private":true}\n' > "$proj/package.json"
  if ! (cd "$proj" && npm install --no-save "$tarball" >"$proj/install.log" 2>&1); then
    sed 's/^/    /' "$proj/install.log"
    fail "$name: npm install of the packed tarball failed"
    return
  fi
  pass "$name: npm install of the packed tarball"

  local installed="$proj/node_modules/$name"
  [[ -f "$installed/package.json" ]] || { fail "$name: not present in node_modules after install"; return; }

  local actual field
  actual="$(shape "$installed/package.json")" || { fail "$name: cannot read the installed manifest"; return; }
  if [[ "$actual" == "$expected" ]]; then
    pass "$name: installed exports, bin and files match the source package.json"
  else
    for field in exports bin files; do
      if ! node -e '
        const [a, b, f] = process.argv.slice(1);
        process.exit(JSON.stringify(JSON.parse(a)[f]) === JSON.stringify(JSON.parse(b)[f]) ? 0 : 1);
      ' "$expected" "$actual" "$field"; then
        fail "$name: installed \"$field\" differs from the source package.json (source $(node -p 'JSON.stringify(JSON.parse(process.argv[1])[process.argv[2]])' "$expected" "$field"), installed $(node -p 'JSON.stringify(JSON.parse(process.argv[1])[process.argv[2]])' "$actual" "$field"))"
      fi
    done
  fi

  local checks=0 bin declared got
  # The manifest's bins and the caller's list must be the same set.
  declared="$(node -e '
    const b = require(process.argv[1]).bin;
    const names = !b ? [] : typeof b === "string" ? [require(process.argv[1]).name.split("/").pop()] : Object.keys(b);
    console.log(names.sort().join(" "));' "$installed/package.json")"
  for bin in $declared; do
    case " ${want_bins[*]-} " in *" $bin "*) ;; *) fail "$name: declares bin \"$bin\" that this gate was not told to run";; esac
  done

  for bin in ${want_bins[@]+"${want_bins[@]}"}; do
    checks=$((checks + 1))
    if [[ ! -e "$proj/node_modules/.bin/$bin" ]]; then
      fail "$name: bin \"$bin\" was not linked into node_modules/.bin (npx $bin would not resolve)"
      continue
    fi
    if got="$(cd "$proj" && npx --no-install "$bin" --version 2>"$proj/$bin.err")"; then
      if [[ "$got" == *"$version"* ]]; then
        pass "$name: npx $bin --version -> $got"
      else
        fail "$name: npx $bin --version printed \"$got\", expected $version"
      fi
    else
      sed 's/^/    /' "$proj/$bin.err"
      fail "$name: npx $bin --version exited non-zero"
    fi
  done

  if [[ "$check_exports" == 1 ]]; then
    local kind spec
    while IFS=$'\t' read -r kind spec; do
      [[ -n "$kind" ]] || continue
      checks=$((checks + 1))
      if [[ "$kind" == import ]]; then
        if (cd "$proj" && node --input-type=module -e 'await import(process.argv[1])' "$spec" 2>"$proj/load.err"); then
          pass "$name: import \"$spec\""
        else
          sed 's/^/    /' "$proj/load.err"; fail "$name: import \"$spec\" failed from a clean install"
        fi
      else
        if (cd "$proj" && node -e 'require(process.argv[1])' "$spec" 2>"$proj/load.err"); then
          pass "$name: require(\"$spec\")"
        else
          sed 's/^/    /' "$proj/load.err"; fail "$name: require(\"$spec\") failed from a clean install"
        fi
      fi
    done < <(node -e '
      const pkg = require(process.argv[1]);
      const exp = pkg.exports;
      if (!exp || typeof exp !== "object") process.exit(0);
      for (const [sub, target] of Object.entries(exp)) {
        if (!sub.startsWith(".") || sub === "./package.json" || !target || typeof target !== "object") continue;
        const spec = sub === "." ? pkg.name : pkg.name + sub.slice(1);
        if (target.import) console.log("import\t" + spec);
        if (target.require) console.log("require\t" + spec);
      }' "$installed/package.json")
  fi

  if [[ "$checks" -eq 0 ]]; then
    echo "CANNOT CHECK: $name has no bin to run and no export to load, so nothing was checked" >&2
    exit 2
  fi
}

if [[ ${#PKG_DIRS[@]} -gt 0 ]]; then
  for dir in "${PKG_DIRS[@]}"; do
    check_package "$dir" "$CHECK_EXPORTS" ${BINS[@]+"${BINS[@]}"}
  done
else
  # The packages this repo publishes to npm. A new published package is added here.
  check_package "$REPO_ROOT/packages/cli" 1 orchestkit ork
  check_package "$REPO_ROOT/packages/hook-contract" 1
fi

if [[ "$FAILED" -ne 0 ]]; then
  echo "npm-published-install: the npm install path is BROKEN for at least one package (see FAIL lines)."
  exit 1
fi
echo "npm-published-install: every published package installs with npm and runs from a clean directory."
