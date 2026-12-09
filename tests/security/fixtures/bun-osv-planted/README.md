# Planted vulnerable fixture for the bun.lock OSV scan

`bun.lock.fixture` pins lodash 4.17.20 on purpose (written by Bun 1.4.5, `bun install --lockfile-only`),
so `.github/scripts/osv-bun-locks.sh --prove-red` has a known red to find on every run.

The files carry a `.fixture` suffix so that no tool treats them as a real lockfile:
`git ls-files 'bun.lock' '*/bun.lock'` (the scan's own discovery), Renovate and the lockfile coverage guard
never see them. The scan copies the fixture into a temp directory under its real name and scans that
copy in addition to the real tree, never instead of it. Its advisories are reported apart and are not
counted as hits. If the scanner finds no advisory in it, the run is CANNOT AUDIT (exit 2).

The npm twin of this fixture is `../npm-audit-planted`.
