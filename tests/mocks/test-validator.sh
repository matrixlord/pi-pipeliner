#!/usr/bin/env bash
# Generic validator mock for pipeliner tests.
# Reads stdin: exits 0 if input is exactly "pass", exits 1 otherwise.
input=$(cat)
if [ "$input" = "pass" ]; then
    exit 0
else
    echo "validation failed: input was not 'pass'"
    exit 1
fi
