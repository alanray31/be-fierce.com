#!/usr/bin/env python3
"""Deploy the files and Lambda code listed in deploy.json.

  check   validate the manifest and sources (no AWS access)
  package build the ignored PHP portal ZIP (no AWS access)
  plan    compare the sources with AWS
  apply   update what differs, then verify it

Never deletes objects and never writes to protected keys.
"""
import base64
import hashlib
import io
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
import time
import urllib.parse
import urllib.request
import zipfile
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent


class DeployError(Exception):
    pass


def aws(*args, missing_ok=False):
    cmd = ["aws", *args, "--output", "json"]
    result = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if result.returncode:
        if missing_ok and any(code in result.stderr for code in ("(NoSuchKey)", "(404)")):
            return None
        raise DeployError(f"aws {args[0]} {args[1]} failed: {result.stderr.strip()}")
    return json.loads(result.stdout) if result.stdout.strip() else {}


def load(root=ROOT):
    return json.loads((root / "deploy.json").read_text())


def check(cfg, root=ROOT):
    """Return a list of problems with the manifest and sources."""
    errors = []
    site = (root / "site").resolve()
    keys = [o["key"] for o in cfg["objects"]]
    errors += [f"duplicate key: {k}" for k in sorted({k for k in keys if keys.count(k) > 1})]
    errors += [f"protected key is in the manifest: {k}" for k in keys if k in cfg["protected_keys"]]
    used = set()
    for obj in cfg["objects"]:
        path = (site / obj["file"]).resolve()
        if not path.is_relative_to(site):
            errors.append(f"file is outside site/: {obj['file']}")
        elif not path.is_file():
            errors.append(f"missing file: {obj['file']}")
        used.add(path)
    for path in sorted(p for p in site.rglob("*") if p.is_file()):
        if path not in used:
            errors.append(f"file is not in the manifest: {path.relative_to(site)}")
    for fn in cfg["functions"]:
        language = fn.get("language", "python")
        try:
            files = sources(root / fn["source"], language)
        except DeployError as exc:
            errors.append(f"{fn['name']}: {exc}")
            continue
        if language == "python":
            if "handler.py" not in files:
                errors.append(f"{fn['name']}: handler.py is missing")
            for name, data in files.items():
                try:
                    compile(data, name, "exec")
                except SyntaxError as exc:
                    errors.append(f"{fn['name']}/{name}: {exc}")
        elif language == "php":
            if "public/index.php" not in files:
                errors.append(f"{fn['name']}: public/index.php is missing")
            index_path = root / fn["source"] / "data/source-index.json"
            try:
                index = json.loads(index_path.read_text())
                seen = set()
                for source in index:
                    path = source["path"]
                    if not isinstance(path, str):
                        errors.append(f"{fn['name']}: source path is not a string")
                        continue
                    parts = Path(path).parts
                    if (
                        source["repository"] not in {
                            "awsrepo", "be-fierce.com", "keytouch.me", "windows-server-2022-lab"
                        }
                        or not isinstance(source["project"], str)
                        or not isinstance(source["language"], str)
                        or not re.fullmatch(r"[a-z0-9][a-z0-9-]{0,79}", source["id"])
                        or source["id"] in seen
                        or not re.fullmatch(r"[0-9a-f]{40}", source["revision"])
                        or not re.fullmatch(r"[0-9a-f]{64}", source["sha256"])
                        or Path(path).suffix.lower() not in {
                            ".css", ".html", ".js", ".json", ".md", ".php", ".py", ".tf", ".yaml", ".yml"
                        }
                        or not path
                        or path.startswith("/")
                        or "\\" in path
                        or any(part in (".", "..") for part in parts)
                        or Path(path).name in {
                            "passwords.tf", "moderate.php", "terraform.tfstate",
                            "terraform.tfstate.backup",
                        }
                        or Path(path).name.endswith((".tfvars", ".tfvars.json", ".tfplan", ".pem", ".key"))
                    ):
                        errors.append(f"{fn['name']}: unsafe source-index entry: {source.get('id', '<missing>')}")
                    seen.add(source["id"])
            except (OSError, json.JSONDecodeError, KeyError, TypeError, ValueError) as exc:
                errors.append(f"{fn['name']}: invalid academic source index: {exc}")
            if shutil.which("php") is None:
                errors.append(f"{fn['name']}: PHP CLI is required for syntax validation")
            else:
                for path in sorted((root / fn["source"]).rglob("*.php")):
                    result = subprocess.run(["php", "-l", str(path)], capture_output=True, text=True, check=False)
                    if result.returncode:
                        errors.append(f"{fn['name']}/{path.relative_to(root / fn['source'])}: {result.stdout}{result.stderr}")
        else:
            errors.append(f"{fn['name']}: unsupported function language: {language}")
    return errors


def sources(folder, language="python"):
    folder = Path(folder)
    if language == "python":
        paths = sorted(folder.glob("*.py"))
        return {p.name: p.read_bytes() for p in paths}
    if language == "php":
        paths = sorted(p for p in folder.rglob("*") if p.is_file())
        return {p.relative_to(folder).as_posix(): p.read_bytes() for p in paths}
    raise DeployError(f"unsupported function language: {language}")


def build_zip(files):
    """Build the same bytes every time for the same sources."""
    buf = io.BytesIO()
    with zipfile.ZipFile(buf, "w") as archive:
        for name in sorted(files):
            info = zipfile.ZipInfo(name, (2026, 1, 1, 0, 0, 0))
            info.create_system = 3
            info.external_attr = 0o100644 << 16
            info.compress_type = zipfile.ZIP_DEFLATED
            archive.writestr(info, files[name])
    return buf.getvalue()


def package_php_portal(root=ROOT):
    cfg = load(root)
    fn = next((f for f in cfg["functions"] if f.get("language") == "php"), None)
    # Until the portal's infrastructure exists it is not listed in deploy.json (so deploys don't try to update
    # a missing Lambda), but the package is still built for Terraform and checks.
    source = fn["source"] if fn else "backend/professor-portal"
    data = build_zip(sources(root / source, "php"))
    package = root / "backend" / "professor-portal.zip"
    package.write_bytes(data)
    return package


def zip_files(data):
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        return {n: archive.read(n) for n in archive.namelist() if not n.endswith("/")}


def object_differs(cfg, obj, root=ROOT):
    want = (root / "site" / obj["file"]).read_bytes()
    with tempfile.TemporaryDirectory() as tmp:
        out = Path(tmp) / "object"
        meta = aws("s3api", "get-object", "--bucket", cfg["bucket"], "--key", obj["key"],
                   "--expected-bucket-owner", cfg["account"], str(out), missing_ok=True)
        if meta is None:
            return True
        return (out.read_bytes() != want
                or meta.get("ContentType") != obj["content_type"]
                or meta.get("CacheControl") != obj.get("cache_control"))


def function_differs(fn, root=ROOT):
    """Compare file contents, because zip bytes differ between build tools."""
    live = aws("lambda", "get-function", "--function-name", fn["name"])
    # The URL is presigned. Never print it.
    with urllib.request.urlopen(live["Code"]["Location"], timeout=60) as resp:
        return zip_files(resp.read()) != sources(root / fn["source"], fn.get("language", "python"))


def plan(cfg):
    objects = [o for o in cfg["objects"] if object_differs(cfg, o)]
    functions = [f for f in cfg["functions"] if function_differs(f)]
    for obj in objects:
        print(f"update object: {obj['key']}")
    for fn in functions:
        print(f"update function: {fn['name']}")
    if not objects and not functions:
        print("No changes.")
    return objects, functions


def put_object(cfg, obj):
    if obj["key"] in cfg["protected_keys"]:
        raise DeployError(f"refusing to write protected key: {obj['key']}")
    args = ["s3api", "put-object", "--bucket", cfg["bucket"], "--key", obj["key"],
            "--expected-bucket-owner", cfg["account"],
            "--body", str(ROOT / "site" / obj["file"]), "--content-type", obj["content_type"]]
    if obj.get("cache_control"):
        args += ["--cache-control", obj["cache_control"]]
    aws(*args)


def update_function(fn):
    name = fn["name"]
    data = build_zip(sources(ROOT / fn["source"], fn.get("language", "python")))
    # Publish the current code first so there is a version to roll back to.
    previous = aws("lambda", "publish-version", "--function-name", name)
    print(f"{name}: the previous code is saved as version {previous['Version']}")
    revision = aws("lambda", "get-function-configuration", "--function-name", name)["RevisionId"]
    with tempfile.TemporaryDirectory() as tmp:
        path = Path(tmp) / "code.zip"
        path.write_bytes(data)
        aws("lambda", "update-function-code", "--function-name", name,
            "--zip-file", f"fileb://{path}", "--revision-id", revision)
    aws("lambda", "wait", "function-updated-v2", "--function-name", name)
    live = aws("lambda", "get-function-configuration", "--function-name", name)["CodeSha256"]
    if live != base64.b64encode(hashlib.sha256(data).digest()).decode():
        raise DeployError(f"{name}: the live code hash does not match")


def invalidation_paths(objects):
    paths = {"/" + urllib.parse.quote(o["key"]) for o in objects}
    if "/index.html" in paths:
        paths.add("/")
    return sorted(paths)


def smoke(cfg, attempts=5):
    for test in cfg["smoke_tests"]:
        last = None
        for attempt in range(attempts):
            try:
                req = urllib.request.Request(test["url"], headers={"User-Agent": "site-deploy-check"})
                with urllib.request.urlopen(req, timeout=20) as resp:
                    body = resp.read().decode("utf-8", "replace")
                if test["contains"] in body:
                    print(f"ok: {test['url']}")
                    break
                last = "expected text not found"
            except OSError as exc:
                last = str(exc)
            if attempt + 1 < attempts:
                time.sleep(5)
        else:
            raise DeployError(f"smoke test failed: {test['url']}: {last}")


def apply(cfg):
    # Upload HTML last so new pages never point to missing assets.
    objects, functions = plan(cfg)
    for fn in functions:
        update_function(fn)
    for obj in sorted(objects, key=lambda o: o["content_type"].startswith("text/html")):
        put_object(cfg, obj)
    if objects:
        batch = {"Paths": {"Quantity": 0, "Items": invalidation_paths(objects)},
                 "CallerReference": f"deploy-{time.time_ns()}"}
        batch["Paths"]["Quantity"] = len(batch["Paths"]["Items"])
        made = aws("cloudfront", "create-invalidation", "--distribution-id", cfg["distribution"],
                   "--invalidation-batch", json.dumps(batch))
        aws("cloudfront", "wait", "invalidation-completed", "--distribution-id", cfg["distribution"],
            "--id", made["Invalidation"]["Id"])
    print("Checking AWS after the deployment:")
    if any(plan(cfg)):
        raise DeployError("AWS still differs from the repository")
    smoke(cfg)


def main(argv):
    if len(argv) != 2 or argv[1] not in ("check", "package", "plan", "apply"):
        print(__doc__, file=sys.stderr)
        return 2
    cfg = load()
    errors = check(cfg)
    if errors:
        print("\n".join(f"ERROR: {e}" for e in errors), file=sys.stderr)
        return 1
    if argv[1] == "check":
        print(f"OK: {len(cfg['objects'])} objects, {len(cfg['functions'])} functions")
        return 0
    if argv[1] == "package":
        try:
            package = package_php_portal()
        except DeployError as exc:
            print(f"ERROR: {exc}", file=sys.stderr)
            return 1
        print(f"Created {package.relative_to(ROOT)}")
        return 0
    os.environ.update(AWS_PAGER="", AWS_REGION=cfg["region"])
    try:
        if aws("sts", "get-caller-identity")["Account"] != cfg["account"]:
            raise DeployError("signed in to the wrong AWS account")
        (plan if argv[1] == "plan" else apply)(cfg)
    except DeployError as exc:
        print(f"ERROR: {exc}", file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv))
