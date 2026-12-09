#!/usr/bin/env python3
"""Verify and locally scan the exact public files exposed by the professor portal."""
import hashlib
import json
import subprocess
import tempfile
import urllib.error
import urllib.request
from pathlib import Path
from urllib.parse import quote

ROOT = Path(__file__).resolve().parent.parent
INDEX = ROOT / "backend/professor-portal/data/source-index.json"
MAX_SOURCE_BYTES = 262144
REPOSITORIES = {
    "awsrepo": "alanray31/awsrepo",
    "be-fierce.com": "alanray31/be-fierce.com",
    "keytouch.me": "alanray31/keytouch.me",
    "windows-server-2022-lab": "alanray31/windows-server-2022-lab",
}
EXCLUDED_NAMES = {
    "moderate.php", "passwords.tf", "terraform.tfstate", "terraform.tfstate.backup",
}


def fetch_source(source):
    repo = REPOSITORIES.get(source.get("repository"))
    path = source.get("path")
    revision = source.get("revision")
    parts = path.split("/") if isinstance(path, str) else []
    if (
        repo is None
        or not parts
        or path.startswith("/")
        or "\\" in path
        or any(part in ("", ".", "..") for part in parts)
        or Path(path).name in EXCLUDED_NAMES
        or not isinstance(revision, str)
        or len(revision) != 40
        or any(char not in "0123456789abcdef" for char in revision)
    ):
        raise ValueError(f"Unsafe source-index entry: {source.get('id', '<missing>')}")

    encoded_path = "/".join(quote(part, safe="") for part in parts)
    url = f"https://raw.githubusercontent.com/{repo}/{revision}/{encoded_path}"
    request = urllib.request.Request(url, headers={"User-Agent": "academic-review-source-audit"})
    try:
        with urllib.request.urlopen(request, timeout=15) as response:
            if response.geturl().split("/", 3)[:3] != url.split("/", 3)[:3]:
                raise ValueError(f"Pinned source {source['id']} was redirected")
            data = response.read(MAX_SOURCE_BYTES + 1)
    except (OSError, urllib.error.URLError) as exc:
        raise RuntimeError(f"Could not retrieve pinned source {source['id']}") from exc
    if len(data) > MAX_SOURCE_BYTES:
        raise ValueError(f"Pinned source {source['id']} exceeds the 256 KiB limit")
    if hashlib.sha256(data).hexdigest() != source.get("sha256"):
        raise ValueError(f"Pinned source {source['id']} does not match its SHA-256 digest")
    return data


def main():
    sources = json.loads(INDEX.read_text())
    with tempfile.TemporaryDirectory(prefix="academic-source-audit-") as directory:
        root = Path(directory)
        for source in sources:
            destination = root / source["repository"] / Path(source["path"])
            destination.parent.mkdir(parents=True, exist_ok=True)
            destination.write_bytes(fetch_source(source))
        result = subprocess.run(
            [
                "trivy", "fs",
                "--scanners", "secret",
                "--severity", "MEDIUM,HIGH,CRITICAL",
                "--exit-code", "1",
                "--skip-version-check",
                str(root),
            ],
            check=False,
        )
        if result.returncode:
            raise SystemExit(result.returncode)
    print(f"Verified and scanned {len(sources)} pinned academic source files.")


if __name__ == "__main__":
    main()
