#!/usr/bin/env bash
# Gate: scripts/ci/npm-published-install.sh (the "Published npm install path" step of Build (CI)).
# A zero-dependency fixture package is packed and installed with npm, offline.
#   control  bin with a shebang and the exec bit, an export that exists
#   fault    the bin target was never built (no dist/cli.js), so the tarball ships a manifest with
#            no binary. Leaving it out of `files` is not a fault: npm always packs bin targets.
#   fault2   the bin has no shebang (what tsc emits before chmod-bin.mjs runs)
#   fault3   an export points at a file that is not in the tarball
#   fault4   nothing to check: no bin asked for and no exports map (must not read as a pass)
set -uo pipefail
H="${H:?set by the fault-arms runner}"
REPO="${REPO:?set by the fault-arms runner}"
G="$REPO/scripts/ci/npm-published-install.sh"
F="$H/fixtures/npm-published-install"; rm -rf "$F"; mkdir -p "$F"

# make_pkg ARM FILES_JSON SHEBANG(yes|no) EXPORT_TARGET
make_pkg() {
  local d="$F/$1/pkg"; mkdir -p "$d/dist" "$d/lib"
  if [ "$3" = yes ]; then printf '#!/usr/bin/env node\n' > "$d/dist/cli.js"; else : > "$d/dist/cli.js"; fi
  printf 'console.log("9.8.7");\n' >> "$d/dist/cli.js"
  chmod 755 "$d/dist/cli.js"
  printf 'export const ok = true;\n' > "$d/lib/index.js"
  cat > "$d/package.json" <<JSON
{
  "name": "fault-arm-probe",
  "version": "9.8.7",
  "type": "module",
  "bin": { "probe-bin": "dist/cli.js" },
  "exports": { ".": { "import": "$4" } },
  "files": $2
}
JSON
}

run() { bash "$G" --pkg "$F/$1/pkg" --bin probe-bin >"$F/out.$1.txt" 2>&1; echo $?; }

make_pkg control '["dist","lib"]' yes ./lib/index.js
control_rc=$(run control)

make_pkg fault '["dist","lib"]' yes ./lib/index.js
rm -f "$F/fault/pkg/dist/cli.js"
fault_rc=$(run fault)

make_pkg fault2 '["dist","lib"]' no ./lib/index.js
fault2_rc=$(run fault2)

make_pkg fault3 '["dist","lib"]' yes ./lib/missing.js
fault3_rc=$(run fault3)

mkdir -p "$F/fault4/pkg"
printf '{"name":"fault-arm-empty","version":"1.0.0"}\n' > "$F/fault4/pkg/package.json"
bash "$G" --pkg "$F/fault4/pkg" >"$F/out.fault4.txt" 2>&1; fault4_rc=$?

for a in control fault fault2 fault3 fault4; do
  echo "--- $a:"; tail -4 "$F/out.$a.txt"
done >&2

printf 'RESULT gate=%s control=%s fault=%s fault2=%s fault3=%s fault4=%s\n' \
  npm-published-install "$control_rc" "$fault_rc" "$fault2_rc" "$fault3_rc" "$fault4_rc"
