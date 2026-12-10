#!/usr/bin/env bash
# Thin runner so the alembic-rescue test is found by the test discovery (test-*.sh).
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
exec node "$ROOT/tests/skills/functional/test-alembic-rescue.mjs"
