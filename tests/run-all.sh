#!/bin/bash
# Run every tester on GNOME Shell 51 (host) and 50 (container) and print a summary.
# Usage: TEST_TMP=/tmp/ce-all [EXT_DIR=unpacked-zip] tests/run-all.sh
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BASE="${TEST_TMP:?set TEST_TMP}"
status=0
run() {
    local shell="$1" tester="$2" secs="$3" dir="$BASE/$1-$2"
    if [ "$shell" = 51 ]; then
        TEST_TMP="$dir" CLIENT="$ROOT/tests/ime-tester/client.py" "$ROOT/tests/run-headless.sh" "$ROOT/tests/$tester" "$secs" >/dev/null 2>&1
    else
        TEST_TMP="$dir" "$ROOT/tests/run-gs50.sh" "$ROOT/tests/$tester" "$secs" >/dev/null 2>&1
    fi
    local pass fail finished errors
    pass=$(grep -c "TESTER: PASS" "$dir/shell.log")
    fail=$(grep -c "TESTER: FAIL" "$dir/shell.log")
    finished=$(grep -c "TESTER: DONE" "$dir/shell.log")
    errors=$(grep -c "JS ERROR" "$dir/shell.log")
    printf 'GNOME %s %-13s pass=%-3s fail=%-2s finished=%s js-errors=%s\n' "$shell" "$tester" "$pass" "$fail" "$finished" "$errors"
    grep "TESTER: FAIL" "$dir/shell.log" | sed 's/.*TESTER: /    /'
    if [ "$fail" != 0 ] || [ "$finished" = 0 ] || [ "$errors" != 0 ]; then status=1; fi
}
for shell in 51 50; do
    run "$shell" tester 70
    run "$shell" gif-tester 100
    run "$shell" prefs-tester 40
done
run 51 ime-tester 45
exit $status
