#!/usr/bin/env bash
# Regression: docs page summaries from first_prose_line carry no braces
# (an unclosed `{` broke test-mdx-compile). Logic in _docs_summary_plain_text.py.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
python3 -I "${ROOT}/tests/unit/_docs_summary_plain_text.py" "${ROOT}/scripts/_build-docs-generate.py"
