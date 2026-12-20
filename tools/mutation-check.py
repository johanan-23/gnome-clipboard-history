#!/usr/bin/env python3
"""Check that the UI suite catches real bugs.

Plants one known bug at a time in a scratch copy of the repository, runs
the UI test files that should notice it, and reports CAUGHT or MISSED for
each. MISSED means the suite has a blind spot: add or tighten a test.
STALE means the code moved: update the entry's text.

Usage: tools/mutation-check.py [--only NAME]

The bugs are listed in tests/mutants.json:

    [{"name": "indicator never added",
      "file": "extension/extension.js",
      "old": "Main.panel.addToStatusArea(",
      "new": "void (",
      "tests": ["lifecycle", "indicator"]}]

Slow (a headless GNOME Shell per bug), so it is not part of preflight. Run
it after changing tests, and add an entry when you add behaviour worth
guarding.
"""
import argparse
import json
import os
import shutil
import subprocess
import sys
import tempfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--only", help="run only the bugs whose name contains this text")
    args = parser.parse_args()

    with open(os.path.join(ROOT, "tests/mutants.json")) as handle:
        mutants = json.load(handle)
    if not mutants:
        sys.exit("tests/mutants.json lists no bugs; add some")

    bad = 0
    for m in mutants:
        if args.only and args.only not in m["name"]:
            continue
        work = tempfile.mkdtemp(prefix="gx-mutant-")
        try:
            shutil.copytree(ROOT, work, dirs_exist_ok=True, symlinks=True,
                            ignore=shutil.ignore_patterns(".git", "dist", "output", ".venv", "venv"))
            target = os.path.join(work, m["file"])
            with open(target) as handle:
                text = handle.read()
            if m["old"] not in text:
                print(f"STALE   {m['name']}: {m['file']} no longer contains the text to replace", flush=True)
                bad += 1
                continue
            with open(target, "w") as handle:
                handle.write(text.replace(m["old"], m["new"], 1))
            cmd = ["node", "--test", "--test-concurrency=1", "--test-reporter=tap",
                   "--test-global-setup=tests/ui/setup.js",
                   *[f"tests/ui/{name}.test.js" for name in m["tests"]]]
            run = subprocess.run(cmd, cwd=work, capture_output=True, text=True, timeout=1800,
                                 env={**os.environ, "HEADLESS_ID": os.environ.get("HEADLESS_ID", "7")})
            failed = [line for line in run.stdout.splitlines() if line.lstrip().startswith("not ok")]
            ran = any(line.lstrip().startswith(("ok ", "not ok")) for line in run.stdout.splitlines())
            if not ran:
                print(f"ERROR   {m['name']}: the tests did not run\n{run.stderr[-2000:]}", flush=True)
                bad += 1
            elif failed:
                print(f"CAUGHT  {m['name']}: {len(failed)} test(s) failed, e.g. {failed[0].strip()[:90]}", flush=True)
            else:
                print(f"MISSED  {m['name']}: no test failed", flush=True)
                bad += 1
        finally:
            shutil.rmtree(work, ignore_errors=True)
    sys.exit(1 if bad else 0)


if __name__ == "__main__":
    main()
