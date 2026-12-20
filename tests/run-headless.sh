#!/bin/bash
# Run an isolated headless GNOME Shell with the extension and a tester extension.
# Usage: tests/run-headless.sh <tester-dir> [seconds]
set -u
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
TESTER="$1"; SECS="${2:-25}"
T="${TEST_TMP:?set TEST_TMP}"
rm -rf "${T:?}/home"; mkdir -p "$T/home/data/gnome-shell/extensions" "$T/home/config" "$T/home/cache" "$T/runtime"
chmod 700 "$T/runtime"
# EXT_DIR: test another copy, e.g. the unpacked release zip.
cp -R "${EXT_DIR:-$ROOT/extension}" "$T/home/data/gnome-shell/extensions/clipboard-emoji@johanan.in"
glib-compile-schemas "$T/home/data/gnome-shell/extensions/clipboard-emoji@johanan.in/schemas"
cp -R "$TESTER" "$T/home/data/gnome-shell/extensions/tester@test"
RT=$(mktemp -d /tmp/cerun.XXXX); chmod 700 "$RT"
export XDG_DATA_HOME="$T/home/data" XDG_CONFIG_HOME="$T/home/config" XDG_CACHE_HOME="$T/home/cache" XDG_RUNTIME_DIR="$RT"
export PREFS_HARNESS="$ROOT/tests/prefs-harness.js"
export TEST_OUT="$T/out"; rm -rf "$TEST_OUT"; mkdir -p "$TEST_OUT"
# Offline GIF API stand-in; the extension is pointed at it by the GIF tester only.
PORT=$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1])')
export GIF_MOCK="http://127.0.0.1:$PORT" GIF_MOCK_LOG="$T/gif-requests.log" GIF_MOCK_MEDIA="$ROOT/tests/gif-mock/media"
: > "$GIF_MOCK_LOG"
python3 "$ROOT/tests/gif-mock/server.py" "$PORT" "$GIF_MOCK_LOG" &
MOCK_PID=$!
dbus-run-session -- bash -c "
gsettings set org.gnome.shell disable-user-extensions false
gsettings set org.gnome.shell enabled-extensions \"['clipboard-emoji@johanan.in','tester@test']\"
gsettings set org.gnome.shell welcome-dialog-last-shown-version '999'
timeout $SECS gnome-shell --headless --wayland --no-x11 --virtual-monitor 1280x800 > '$T/shell.log' 2>&1
echo exit=\$?
"
kill $MOCK_PID 2>/dev/null
rm -rf "$RT"
