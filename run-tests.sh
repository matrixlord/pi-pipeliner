#!/bin/bash

echo "Running all pipeliner tests..."
echo ""

LOG_FILE=$(mktemp)
trap 'rm -f "$LOG_FILE"' EXIT
FAILED_FILES=""

PROJECT_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

TEST_DIR="${PROJECT_ROOT}/tests"
HOOKS="${TEST_DIR}/mocks/hooks.mjs"

for test_file in "$TEST_DIR"/*.test.ts; do
  (cd "$PROJECT_ROOT" && node --no-warnings --experimental-loader "$HOOKS" --experimental-strip-types "$test_file") | tee -a "$LOG_FILE"
  if [ "${PIPESTATUS[0]}" -ne 0 ]; then FAILED_FILES="${FAILED_FILES} $(basename "$test_file")"; fi
done

TOTAL_PASSED=$(grep '^Results: ' "$LOG_FILE" | grep -o '[0-9]* passed' | grep -o '[0-9]*' | awk '{s+=$1} END {print s}')
TOTAL_FAILED=$(grep '^Results: ' "$LOG_FILE" | grep -o '[0-9]* failed' | grep -o '[0-9]*' | awk '{s+=$1} END {print s}')

if [ -z "${TOTAL_PASSED}" ]; then TOTAL_PASSED=0; fi
if [ -z "${TOTAL_FAILED}" ]; then TOTAL_FAILED=0; fi

echo ""
echo "============================="
echo "Tests done. Total: ${TOTAL_PASSED} passed, ${TOTAL_FAILED} failed"

if [ -n "$FAILED_FILES" ]; then echo "Failed files:${FAILED_FILES}"; fi
if [ -n "$FAILED_FILES" ] || [ "$TOTAL_FAILED" -gt 0 ]; then exit 1; fi
