#!/usr/bin/env python3
"""Check that CI tests every GNOME version metadata.json claims.

Usage: tools/check-matrix.py [.github/workflows/ci.yml]

Reads the `gnome: NN` entries of the CI matrix and compares them with the
majors in extension/metadata.json `shell-version`. A version you claim but
never run the UI suite on is a version you have not tested.
"""
import json
import re
import sys

ci = sys.argv[1] if len(sys.argv) > 1 else ".github/workflows/ci.yml"
with open("extension/metadata.json") as handle:
    claimed = {str(v).split(".")[0] for v in json.load(handle).get("shell-version", [])}
with open(ci) as handle:
    tested = set(re.findall(r"^\s*-?\s*gnome:\s*['\"]?(\d+)", handle.read(), re.M))

untested = sorted(claimed - tested, key=int)
extra = sorted(tested - claimed, key=int)
for version in untested:
    print(f"  FAIL  shell-version claims GNOME {version}, but {ci} does not test it")
for version in extra:
    print(f"  FAIL  {ci} tests GNOME {version}, which shell-version does not claim")
if untested or extra:
    sys.exit(1)
print(f"  ok    CI tests GNOME {', '.join(sorted(tested, key=int))}, as shell-version claims")
