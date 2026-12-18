#!/usr/bin/env bash
# One-step Terraform apply for be-fierce.com infra/ (run from the repository root in AWS CloudShell).
#   ./scripts/terraform-apply.sh          plan, show the summary, ask, then apply
# Stops if the AWS identity is wrong, if Terraform would destroy or replace anything, or if you don't type APPLY.
set -euo pipefail
cd "$(dirname "$0")/.."

ACCOUNT=856551316572
EXPECTED_ARN="arn:aws:iam::${ACCOUNT}:user/alanray"
TF_VERSION=1.17.2

arn=$(aws sts get-caller-identity --query Arn --output text)
account=$(aws sts get-caller-identity --query Account --output text)
echo "AWS identity: $arn"
if [ "$account" != "$ACCOUNT" ] || [ "$arn" != "$EXPECTED_ARN" ]; then
  echo "STOP: expected $EXPECTED_ARN in account $ACCOUNT."; exit 1
fi
echo "Branch: $(git rev-parse --abbrev-ref HEAD) at $(git rev-parse --short HEAD)"

if ! command -v terraform >/dev/null || ! terraform version | grep -q "v${TF_VERSION}"; then
  echo "Installing Terraform ${TF_VERSION} into ~/bin (checksum verified)"
  tmp=$(mktemp -d)
  base="https://releases.hashicorp.com/terraform/${TF_VERSION}"
  zip="terraform_${TF_VERSION}_linux_amd64.zip"
  curl -fsSL -o "$tmp/$zip" "$base/$zip"
  curl -fsSL -o "$tmp/sums" "$base/terraform_${TF_VERSION}_SHA256SUMS"
  (cd "$tmp" && grep " ${zip}\$" sums | sha256sum -c -)
  mkdir -p ~/bin && unzip -o -q "$tmp/$zip" -d ~/bin && rm -rf "$tmp"
  export PATH="$HOME/bin:$PATH"
fi
terraform version | head -1

python3 scripts/package_mail_forwarder.py
python3 scripts/package_app_api.py
python3 scripts/package_piper_shop.py

terraform -chdir=infra init -input=false -lockfile=readonly
terraform -chdir=infra fmt -check
terraform -chdir=infra validate
terraform -chdir=infra plan -input=false -out=site.tfplan
terraform -chdir=infra show -json site.tfplan > infra/site.tfplan.json

python3 - infra/site.tfplan.json <<'PY'
import json, sys
plan = json.load(open(sys.argv[1]))
counts, risky = {}, []
for rc in plan.get("resource_changes", []):
    actions = rc["change"]["actions"]
    kind = "import" if rc["change"].get("importing") and actions == ["no-op"] else "+".join(actions)
    counts[kind] = counts.get(kind, 0) + 1
    if "delete" in actions:
        risky.append(f'{rc["address"]}: {"/".join(actions)}')
print("Plan summary:", ", ".join(f"{k}: {v}" for k, v in sorted(counts.items())) or "no changes")
if risky:
    print("STOP: this plan would delete or replace:\n  " + "\n  ".join(risky))
    sys.exit(1)
PY
rm -f infra/site.tfplan.json

read -r -p "Type APPLY to apply this plan: " answer
[ "$answer" = "APPLY" ] || { echo "Not applied."; rm -f infra/site.tfplan; exit 1; }
terraform -chdir=infra apply -input=false site.tfplan
rm -f infra/site.tfplan
terraform -chdir=infra output
echo
echo "Done. The imports are now in Terraform state: delete infra/imports.tf in a pull request."
