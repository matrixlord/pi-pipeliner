#!/bin/bash

echo "Running all pipeliner tests..."
echo ""

LOG_FILE=$(mktemp)
trap 'rm -f "$LOG_FILE"' EXIT

# Walk up from .pi to find project root (dir containing .git marker)
DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"  # .pi directory
while [ "$DIR" != "/" ] && [ ! -d "$DIR/.git" ]; do
    DIR=$(dirname "$DIR")
done
PROJECT_ROOT="$DIR"

TEST_DIR="${PROJECT_ROOT}/.pi/extensions/pipeliner/tests"
HOOKS="${TEST_DIR}/mocks/hooks.mjs"

for test_file in "$TEST_DIR"/*.test.ts; do
  # Tests that import SDK-dependent source files directly require a module mock loader.
  # Companion marker: a same-named .loader file next to the test.
  loader_marker="${test_file%.test.ts}.loader"
  if [ -f "$loader_marker" ]; then
    (cd "$PROJECT_ROOT" && node --experimental-loader "$HOOKS" --experimental-strip-types "$test_file" 2>/dev/null) | tee -a "$LOG_FILE"
  else
    (cd "$PROJECT_ROOT" && npx tsx "$test_file") | tee -a "$LOG_FILE"
  fi
done

TOTAL_PASSED=$(grep -oh '[0-9]* passed' "$LOG_FILE" | grep -o '[0-9]*' | awk '{s+=$1} END {print s}')
TOTAL_FAILED=$(grep -oh '[0-9]* failed' "$LOG_FILE" | grep -o '[0-9]*' | awk '{s+=$1} END {print s}')

if [ -z "${TOTAL_PASSED}" ]; then TOTAL_PASSED=0; fi
if [ -z "${TOTAL_FAILED}" ]; then TOTAL_FAILED=0; fi

echo ""
echo "============================="
echo "Tests done. Total: ${TOTAL_PASSED} passed, ${TOTAL_FAILED} failed"

if [ "$TOTAL_FAILED" -gt 0 ]; then exit 1; fi
