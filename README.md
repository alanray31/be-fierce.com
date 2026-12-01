# be-fierce.com

The be-fierce.com website and NFL predictor. GitHub holds the code and runs deployments. AWS serves the
site through CloudFront and S3, and runs the predictor on Lambda.

| Path | Contents |
|---|---|
| `site/` | Website files |
| `backend/nfl-predictor/` | Source for the `nfl-predictor-refresh` Lambda |
| `deploy.json` | Maps files to S3 keys, content types, and cache settings |
| `infra/` | Deployment role and the archive bucket for both sites |

- **`nfl/data.json` is live data.** The Lambda updates it every hour. Both the deployment script and the
  role block changes to it.
- `/nfl` and `/nfl/` are separate S3 objects that serve the same page, `nfl/index.html`. When `nfl/*.js` or `nfl/style.css` changes, raise its `?v=` number in the NFL pages.
- The `nfl-predictor-prod` CloudFormation stack still manages the Lambda's settings, schedule, table, and
  alarms. This repository deploys only its code. A stack update that changes the code location can replace
  that code, so run the Deploy workflow afterward.
- Older and unlinked files, including photos and a PDF, are not in Git. They are in the archive, and are
  still in the live bucket.

## Archive

`sites-archive-856551316572-us-east-1` is private, versioned, and encrypted. Nothing expires. Files larger
than 128 KB move to Glacier Instant Retrieval after 30 days. Copies are under
`be-fierce.com/2026-11-30/` and `keytouch.me/2026-11-30/`, each with a `manifest.json` of SHA-256
checksums. They include site files, Lambda packages, table exports, and DNS, CloudFront, and API settings.
They do not include secret values. The archive is a snapshot and does not update automatically.

## Make a change

1. Edit files in `site/` or `backend/`. Add each new site file to `deploy.json`.
2. Run `python3 scripts/deploy.py check` and `python3 -m unittest discover -s tests`.
3. Open a pull request. Its checks have no AWS access.
4. Merge to `main`. GitHub runs the checks again, deploys what changed, and tests the live site.

**Every push to `main` deploys to the live site.** GitHub does not enforce pull requests on this
repository.

To preview a deployment, sign in to AWS and run `AWS_PROFILE=awsrepo-admin python3 scripts/deploy.py plan`.

The deployment:

- uses GitHub OIDC, with no stored AWS keys. The role accepts only this repository, `main`, and
  `.github/workflows/deploy.yml`.
- updates only content that differs, and uploads HTML last.
- never deletes files. Removing an entry from `deploy.json` leaves the live file in place.
- publishes the current Lambda code as a version before replacing it.
- fails if AWS does not match the repository afterward, or if a live test fails. It does not roll
  back on its own.

## Roll back

Revert the commit and merge the revert. The deployment restores the previous files and code. It does not
remove files that the reverted commit added to S3. For a Lambda emergency, use the version number in the
deployment log to download the previous code. Then revert the commit too, or the next deployment will
replace the restored code.

## Infrastructure

`infra/` manages only what it defines. Its state is in the existing state bucket. CI cannot change IAM or
run Terraform applies. To change it, sign in as an administrator, then run and review a saved plan:

```sh
export AWS_PROFILE=awsrepo-admin
terraform -chdir=infra init
terraform -chdir=infra plan -out=site.tfplan
terraform -chdir=infra apply site.tfplan
```

Do not rename the repository, `main`, or `deploy.yml`, or add an environment to the deploy job, without
updating the role's trust rule first.
