#!/bin/bash
# Run tests/run-headless.sh inside the GNOME Shell 50 container image (localhost/gs50,
# Fedora 44 with gnome-shell). Same arguments; results land in $TEST_TMP on the host.
# Shell 50 needs a system bus and logind at startup; the container has neither, so it
# starts a system bus and tests/fake-logind.js. GdkPixbuf on Fedora 44 decodes images in
# a bubblewrap sandbox (glycin), which needs the relaxed confinement below.
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
T="${TEST_TMP:?set TEST_TMP}"
mkdir -p "$T"
TESTER="$(cd "$1" && pwd)"; shift
podman run --rm --security-opt seccomp=unconfined --security-opt label=disable --cap-add SYS_ADMIN -v "$ROOT:$ROOT:ro,Z" -v "$T:$T:Z" -e TEST_TMP="$T" -e HOME="$T" ${EXT_DIR:+-e EXT_DIR="$EXT_DIR" -v "$EXT_DIR:$EXT_DIR:ro,Z"} \
    localhost/gs50 bash -c 'mkdir -p /run/dbus && dbus-daemon --system --fork &&
        { gjs -m "$(dirname "$0")/fake-logind.js" & } && sleep 1 && exec bash "$0" "$@"' \
    "$ROOT/tests/run-headless.sh" "$TESTER" "$@"
