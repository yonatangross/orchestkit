#!/usr/bin/env bash
# shellcheck disable=SC2034
set -euo pipefail
PROJECT_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
python3 "$PROJECT_ROOT/tests/plugins/test-ork-extras-archive-candidate-flag.py"