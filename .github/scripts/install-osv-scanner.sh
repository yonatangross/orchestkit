#!/usr/bin/env bash
# Install the pinned osv-scanner release binary for .github/scripts/osv-bun-locks.sh.
#
# The binary comes from the google/osv-scanner GitHub release and is checked against the sha256
# written in this file before it is made executable, so a changed or truncated download never runs.
# The download is bounded (60 s per attempt, 3 attempts). A bump changes OSV_VERSION and the
# sums below together: take them from the release's osv-scanner_SHA256SUMS asset.
#
# Usage: .github/scripts/install-osv-scanner.sh [DEST_DIR]
# DEST_DIR defaults to $RUNNER_TEMP/osv-scanner-bin. When GITHUB_PATH is set the directory is added
# to it, so later steps find `osv-scanner` on PATH.
# Exit status: 0 installed and verified, 2 could not install (never a pass for the scan that follows:
# osv-bun-locks.sh is CANNOT AUDIT without a scanner).
#
# Test seam: ORK_OSV_DOWNLOAD_URL replaces the release URL (tests/ci/fault-arms/osv-bun-locks.sh
# points it at a local file to prove a wrong checksum is refused).

set -euo pipefail

OSV_VERSION="2.6.0"
SHA256_LINUX_AMD64="ca69b3d3cd08f889a49dc0a383122f71cc528b83803671df5fd874d97485b108"
SHA256_LINUX_ARM64="2c71403eb443d05891c4f268c3ad771cf4f16e5443463fd7851ef8f454d3c7e4"
SHA256_DARWIN_ARM64="98c460dcd37de25819babd757d04542045b6243113e209edcd4d89fedb0256b4"

DEST="${1:-${RUNNER_TEMP:-${TMPDIR:-/tmp}}/osv-scanner-bin}"

os="$(uname -s)"
arch="$(uname -m)"
case "$os/$arch" in
  Linux/x86_64) asset="osv-scanner_linux_amd64"; want="$SHA256_LINUX_AMD64" ;;
  Linux/aarch64|Linux/arm64) asset="osv-scanner_linux_arm64"; want="$SHA256_LINUX_ARM64" ;;
  Darwin/arm64) asset="osv-scanner_darwin_arm64"; want="$SHA256_DARWIN_ARM64" ;;
  *) echo "install-osv-scanner: no pinned checksum for $os/$arch" >&2; exit 2 ;;
esac

URL="${ORK_OSV_DOWNLOAD_URL:-https://github.com/google/osv-scanner/releases/download/v${OSV_VERSION}/${asset}}"

mkdir -p "$DEST"
tmp="$(mktemp "$DEST/osv-scanner.download.XXXXXX")"
trap 'rm -f "$tmp"' EXIT

if ! curl --fail --silent --show-error --location --proto '=https,file' \
     --max-time 60 --retry 2 --retry-delay 5 --output "$tmp" "$URL"; then
  echo "install-osv-scanner: could not download $URL" >&2
  exit 2
fi

if command -v sha256sum > /dev/null 2>&1; then
  got="$(sha256sum "$tmp" | cut -c1-64)"
else
  got="$(shasum -a 256 "$tmp" | cut -c1-64)"
fi
if [[ "$got" != "$want" ]]; then
  echo "install-osv-scanner: checksum mismatch for $asset v${OSV_VERSION}: got $got, want $want. Nothing was installed." >&2
  exit 2
fi

chmod 755 "$tmp"
mv "$tmp" "$DEST/osv-scanner"
trap - EXIT

if [[ -n "${GITHUB_PATH:-}" ]]; then
  echo "$DEST" >> "$GITHUB_PATH"
fi
echo "install-osv-scanner: osv-scanner v${OSV_VERSION} ($asset) verified and installed in $DEST"
