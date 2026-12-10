#!/usr/bin/env python3
"""Build infra/build/mail-forwarder.zip for Terraform. Run before terraform plan.

Uses the deploy script's repeatable zip, so the same source always gives the same hash
and Terraform only updates the function when the code changes.
"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import deploy  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
out = ROOT / "infra/build/mail-forwarder.zip"
out.parent.mkdir(exist_ok=True)
out.write_bytes(deploy.build_zip(deploy.sources(ROOT / "backend/mail-forwarder")))
print(out.relative_to(ROOT))
