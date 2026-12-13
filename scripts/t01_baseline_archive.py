"""T01：归档原版构建产物、生成 SHA-256 清单并与 gh-pages 线上产物比对。"""

import hashlib
import json
import os
import subprocess
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
BASE = os.path.join(ROOT, "validation", "baseline-v0-0.5.0")
GH_PAGES_FILES = [
    "bundle.js",
    "install.js",
    "app.js",
    "mobile.js",
    "mobile-offline.js",
    "sw.js",
    "pwa.html",
    "index.html",
    "mobile.html",
    "mobile-offline.html",
    "manifest.json",
]


def sha256(path):
    with open(path, "rb") as fh:
        return hashlib.sha256(fh.read()).hexdigest()


def git_blob(path):
    try:
        return subprocess.run(
            ["git", "show", f"origin/gh-pages:{path}"],
            cwd=ROOT,
            capture_output=True,
            check=True,
        ).stdout
    except subprocess.CalledProcessError:
        return None


def main():
    if not os.path.isdir(BASE):
        sys.exit(f"缺少基线目录：{BASE}")
    rows = []
    for dirpath, _, files in os.walk(BASE):
        for name in files:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, BASE).replace("\\", "/")
            rows.append((rel, sha256(full), os.path.getsize(full)))
    rows.sort()

    result = {"baselineFiles": len(rows), "ghPages": {}}
    for name in GH_PAGES_FILES:
        local = os.path.join(BASE, name)
        if not os.path.exists(local):
            result["ghPages"][name] = "missing-local"
            continue
        local_bytes = open(local, "rb").read()
        remote = git_blob(name)
        if remote is None:
            result["ghPages"][name] = "not-on-gh-pages"
        else:
            result["ghPages"][name] = "same" if remote == local_bytes else "diff"

    with open(os.path.join(BASE, "SHA256SUMS.txt"), "w", encoding="utf-8", newline="\n") as fh:
        for rel, digest, size in rows:
            fh.write(f"{digest}  {size:>9}  {rel}\n")

    with open(os.path.join(ROOT, "validation", "baseline-v0-0.5.0", "gh-pages-compare.json"), "w", encoding="utf-8") as fh:
        json.dump(result, fh, ensure_ascii=False, indent=2)

    print(json.dumps(result, ensure_ascii=False, indent=2))


if __name__ == "__main__":
    main()
