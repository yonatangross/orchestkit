#!/usr/bin/env bash
# Expose the transcript fixtures to the skill script runner.
set -eu
exec python3 "$(dirname "$0")/../test_denials.py"
