#!/bin/bash
# Build the zip for extensions.gnome.org from extension/.
#
# Everything under extension/ is shipped except what review rejects or the
# site rebuilds: compiled schemas, translation sources, build leftovers.
# LICENSE from the repository root is added when the extension has none.
# Bundled binaries stop the build. tools/check-ego.py checks the result.
set -euo pipefail
cd "$(dirname "$0")/.."

uuid="$(python3 -c 'import json; print(json.load(open("extension/metadata.json"))["uuid"])')"
stage="dist/stage"
out="dist/${uuid}.shell-extension.zip"
rm -rf "$stage"
mkdir -p "$stage"

# Copy the tree, leaving out files the zip must not carry.
(
    cd extension
    find . -type f \
        ! -path './po/*' ! -name '*.po' ! -name '*.pot' \
        ! -name 'gschemas.compiled' ! -name '*.in' \
        ! -path '*/node_modules/*' ! -path '*/.git/*' \
        ! -name '.*' ! -name '*~' ! -name '*.swp' \
        -print0
) | while IFS= read -r -d '' f; do
    mkdir -p "$stage/$(dirname "$f")"
    cp "extension/$f" "$stage/$f"
done

if [[ ! -f "$stage/LICENSE" && -f LICENSE ]]; then
    cp LICENSE "$stage/LICENSE"
fi

# Compiled translations: po/*.po at the repository root become locale/.
if compgen -G "po/*.po" >/dev/null; then
    domain="$(python3 -c 'import json; m=json.load(open("extension/metadata.json")); print(m.get("gettext-domain", m["uuid"]))')"
    for po in po/*.po; do
        lang="$(basename "$po" .po)"
        mkdir -p "$stage/locale/$lang/LC_MESSAGES"
        msgfmt -o "$stage/locale/$lang/LC_MESSAGES/$domain.mo" "$po"
    done
fi

python3 - "$stage" <<'PY'
import os
import sys

stage = sys.argv[1]
bad = []
for dirpath, _, names in os.walk(stage):
    for name in names:
        path = os.path.join(dirpath, name)
        rel = os.path.relpath(path, stage)
        if name.endswith((".so", ".a", ".o", ".exe", ".dll")):
            bad.append(rel)
            continue
        with open(path, "rb") as handle:
            if handle.read(4) == b"\x7fELF":
                bad.append(rel)
if bad:
    sys.exit("refusing to pack bundled binaries:\n  " + "\n  ".join(bad))
PY

rm -f "$out"
(
    cd "$stage"
    zip -qrX "../$(basename "$out")" .
)
rm -rf "$stage"
echo "wrote $out"
