#!/usr/bin/env python3
"""Build a pinned, allowlisted index of public project source files."""
import argparse
import hashlib
import json
import subprocess
from pathlib import Path

EXTENSIONS = {
    ".css", ".html", ".js", ".json", ".md", ".php", ".py", ".tf", ".yaml", ".yml",
}
MAX_SOURCE_BYTES = 262144
REPOSITORIES = {
    "awsrepo": {
        "slug": "alanray31/awsrepo",
        "project": "AWS platform",
        "prefixes": (".github/workflows/", "docs/academic-review/", "terraform/"),
        "exact": (
            "README.md", "docs/architecture.md", "docs/operations.md",
            "docs/deployment-report.md",
        ),
        "exclude_prefixes": ("infra/terraform/", "terraform/modules/secret/"),
    },
    "be-fierce.com": {
        "slug": "alanray31/be-fierce.com",
        "project": "Be-Fierce.com and NFL Predictor",
        "prefixes": (
            ".github/workflows/", "backend/nfl-predictor/", "backend/professor-portal/",
            "infra/", "scripts/", "site/",
        ),
        "exact": ("README.md", "deploy.json", "scripts/deploy.py"),
        "exclude_prefixes": ("backend/professor-portal/data/",),
    },
    "keytouch.me": {
        "slug": "alanray31/keytouch.me",
        "project": "Keytouch Cards",
        "prefixes": (
            ".github/workflows/", "backend/", "infra/", "site/",
        ),
        "exact": ("README.md", "deploy.json", "scripts/deploy.py"),
        "exclude_prefixes": (),
    },
    "windows-server-2022-lab": {
        "slug": "alanray31/windows-server-2022-lab",
        "project": "Windows Server 2022 PHP lab",
        "prefixes": (
            ".github/workflows/", "data/", "site/public/",
        ),
        "exact": (
            "iam.tf", "main.tf", "network.tf", "outputs.tf", "variables.tf",
            "versions.tf", "web.tf", "site/app/lib.php",
        ),
        "exclude_prefixes": (),
    },
}
EXCLUDED_NAMES = {
    "moderate.php",
    "passwords.tf",
    "terraform.tfstate",
    "terraform.tfstate.backup",
}
EXCLUDED_PARTS = {".terraform", "node_modules", "vendor"}


def git(root, *args):
    return subprocess.run(
        ["git", *args],
        cwd=root,
        check=True,
        capture_output=True,
        text=True,
    ).stdout.strip()


def included(repository, path):
    if path.name in EXCLUDED_NAMES or path.suffix.lower() not in EXTENSIONS:
        return False
    if any(part in EXCLUDED_PARTS for part in path.parts):
        return False
    if any(part.endswith((".tfstate", ".tfstate.backup", ".tfplan")) for part in path.parts):
        return False
    if path.name.endswith((".tfvars", ".tfvars.json", ".tfplan", ".pem", ".key")):
        return False
    relative = path.as_posix()
    if any(relative.startswith(prefix) for prefix in repository["exclude_prefixes"]):
        return False
    return relative in repository["exact"] or any(
        relative.startswith(prefix) for prefix in repository["prefixes"]
    )


def build_index(roots):
    entries = []
    for name, metadata in REPOSITORIES.items():
        root = Path(roots[name]).resolve()
        remote = git(root, "remote", "get-url", "origin").removesuffix(".git")
        expected = "https://github.com/" + metadata["slug"]
        if remote.rstrip("/") != expected:
            raise ValueError(f"{name}: origin does not match the approved public repository")
        revision = git(root, "rev-parse", "HEAD")
        if len(revision) != 40:
            raise ValueError(f"{name}: could not resolve a full commit ID")
        tracked = git(root, "ls-files", "-z")
        for raw_path in sorted(path for path in tracked.split("\0") if path):
            path = Path(raw_path)
            if not included(metadata, path):
                continue
            contents = subprocess.run(
                ["git", "show", f"{revision}:{raw_path}"],
                cwd=root,
                check=True,
                capture_output=True,
            ).stdout
            if len(contents) > MAX_SOURCE_BYTES:
                raise ValueError(f"{name}:{raw_path} exceeds the 256 KiB source limit")
            source_id = name.replace(".", "-") + "-" + hashlib.sha256(raw_path.encode()).hexdigest()[:16]
            entries.append({
                "id": source_id,
                "project": metadata["project"],
                "repository": name,
                "path": raw_path,
                "language": path.suffix.lower().lstrip("."),
                "revision": revision,
                "sha256": hashlib.sha256(contents).hexdigest(),
            })
    return sorted(entries, key=lambda source: (source["project"], source["path"]))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    for name in REPOSITORIES:
        parser.add_argument(f"--{name.replace('.', '-').replace('_', '-')}-root", required=True, dest=name.replace(".", "_").replace("-", "_"))
    parser.add_argument("--output", required=True, type=Path)
    args = parser.parse_args()
    roots = {
        name: getattr(args, name.replace(".", "_").replace("-", "_"))
        for name in REPOSITORIES
    }
    index = build_index(roots)
    args.output.write_text(json.dumps(index, indent=2, ensure_ascii=True) + "\n")
    print(f"Wrote {len(index)} allowlisted source entries to {args.output}")


if __name__ == "__main__":
    main()
