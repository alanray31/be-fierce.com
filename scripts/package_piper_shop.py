#!/usr/bin/env python3
"""Build infra/build/piper-shop.zip for Terraform. Run before terraform plan.

Uses the deploy script's repeatable zip, so the same source always gives the same hash.
The package holds piper_shop.py and catalog.json (the server's price list).
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deploy  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
out = ROOT / "infra/build/piper-shop.zip"
out.parent.mkdir(exist_ok=True)
src = ROOT / "backend/piper-shop"
files = deploy.sources(src)
files["catalog.json"] = (src / "catalog.json").read_bytes()
out.write_bytes(deploy.build_zip(files))
print(out.relative_to(ROOT))
