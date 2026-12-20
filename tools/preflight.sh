#!/bin/bash
# Every check a change must pass before it is merged or released, in one
# command. CI runs the same script (.github/workflows/ci.yml).
#
#   tools/preflight.sh            all checks
#   tools/preflight.sh --no-ui    skip the headless GNOME Shell tests
#
# Steps: ESLint, unit tests, ShellCheck, GSettings schema, upload zip,
# extensions.gnome.org review rules (with shexli), CI matrix, and the UI
# suite in a headless GNOME Shell. Every step runs even after a failure,
# then a summary lists what failed, and the exit status is non-zero if
# anything did.
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1

ui=1
for arg in "$@"; do
    case "$arg" in
        --no-ui) ui=0 ;;
        *) sed -n '2,12p' "$0"; exit 2 ;;
    esac
done

results=()
failed=0

step() {
    local name="$1"; shift
    printf '\n\033[1m== %s\033[0m\n' "$name"
    local start=$SECONDS
    if "$@"; then
        results+=("PASS  $name ($((SECONDS - start)) s)")
    else
        results+=("FAIL  $name ($((SECONDS - start)) s)")
        failed=1
    fi
}

have() {
    command -v "$1" >/dev/null || { echo "$1 is not installed. $2" >&2; return 1; }
}

unit_tests() {
    if compgen -G "tests/*.test.js" >/dev/null; then
        node --test tests/*.test.js
    else
        echo "no tests/*.test.js; pure modules (no gi:// imports) deserve plain Node tests"
    fi
}

shell_scripts() {
    local files=()
    mapfile -t files < <(git ls-files '*.sh' 2>/dev/null || find . -name '*.sh' -not -path './node_modules/*')
    ((${#files[@]})) || return 0
    if command -v shellcheck >/dev/null; then
        shellcheck --severity=warning "${files[@]}"
    elif command -v podman >/dev/null; then
        # No ShellCheck package installed: run the upstream image instead.
        podman run --rm -v "$PWD:/mnt:ro,Z" -w /mnt docker.io/koalaman/shellcheck:stable \
            --severity=warning "${files[@]}"
    else
        have shellcheck "Install ShellCheck (dnf install ShellCheck, apt install shellcheck)."
    fi
}

schemas() {
    if compgen -G "extension/schemas/*.gschema.xml" >/dev/null; then
        glib-compile-schemas --strict --dry-run extension/schemas
    else
        echo "no GSettings schema"
    fi
}

[[ -d node_modules ]] || step "npm ci" npm ci --no-audit --no-fund

step "ESLint" npx eslint .
step "Unit tests" unit_tests
step "ShellCheck" shell_scripts
step "GSettings schema" schemas
step "Build upload zip" bash tools/pack.sh
step "extensions.gnome.org rules" python3 tools/check-ego.py dist/*.shell-extension.zip
step "CI tests every claimed GNOME version" python3 tools/check-matrix.py

if ((ui)); then
    if have gnome-shell "The UI tests need GNOME Shell; use --no-ui to skip them here, CI runs them."; then
        step "UI tests (headless GNOME Shell)" npm run test:ui --silent
    else
        results+=("FAIL  UI tests (gnome-shell missing)")
        failed=1
    fi
else
    results+=("SKIP  UI tests (--no-ui)")
fi

printf '\n\033[1m== Preflight summary\033[0m\n'
printf '%s\n' "${results[@]}"
if ((failed)); then
    printf '\n\033[31mPreflight failed.\033[0m UI failures leave screenshots in tests/ui/output/.\n'
    exit 1
fi
printf '\n\033[32mPreflight passed.\033[0m Screenshots for review: tests/ui/output/\n'
