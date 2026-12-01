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

## NFL predictor

It runs every hour and needs no API keys or new settings. All data calls happen on the server.

| Module | Purpose |
|---|---|
| `quarterbacks.py` | QB evidence, scenarios, and start rates |
| `availability.py` | Practice, game status, and game-day inactives, kept separate |
| `team_context.py` | Low-confidence context that never changes a forecast |
| `evidence.py` | Prediction factors, saved pick details, and results |
| `feeds.py` | ESPN and Yahoo Sports RSS feeds, combined with GDELT |
| `playoffs.py` | Playoff places that are certain without tiebreakers |
| `athletics.py` | Age, time played, and missing regulars, from snap counts |
| `review.py` | Comparison of results and similar past games; never changes the model |

- **Picks:** opening and final picks are written once and never changed. From `elo-1.4`, each new pick also
  has a `record` with its evidence. Older picks are unchanged and are still graded, but their missing
  details are not recreated. An `elo-1.3` opening pick can have an `elo-1.4` final pick.
- **New items:** these use the existing DynamoDB table, with `model_version` set to `meta`.
  `__results_<season>__` has results, corrections, and updates made after a pick locked. Results for games
  graded earlier in the season are added on the first run. `__qb_prior__` has last season's QB totals.
  `__trail__` has forecast changes until each result is saved.
- **Rollback:** older code ignores the new items and fields, and still grades `elo-1.4` picks. But it can
  remove update logs from `__trail__` that have not been saved with a pick or result.
- **Inactives:** confirmed pregame inactives need a licensed source with an update time for each game. Call
  it from the Lambda, and keep any API key on the server, never in `site/`. Add it to
  `availability.inactive()`. The final pick's lock time would also need to change before that pick could use it.
- **News feeds:** read the publisher's current RSS terms before adding a feed. A working feed is not
  permission to use it. Keep headlines unchanged, name the outlet, link to the story, and keep ads out of
  feed content. Check the terms again before adding ads or charging for the site. CBS, NBC, NFL.com, and
  team sites are not used because their terms restrict this use or do not clearly allow it. BBC, Guardian,
  Vox, and Washington Post terms could not be checked. `__feeds__` keeps headlines for up to 72 hours.
- **Model changes:** do not tune to recent misses. Run `python3 tools/backtest_model.py DATA_DIR`. A change
  must improve log loss by at least 0.001 on 2013-2020 and improve it again on 2021-2025. It also must not
  make 2026 worse. The script checks later seasons only if a change passes the first test.
- **elo-1.5 factors:** `python3 tools/backtest_factors.py DATA_DIR` tests them with the live code. The weights
  are in `model.py`. Clinch weights are negative because clinched teams did worse than expected; in the
  2021-2025 check, positive weights made predictions worse. QB form, age, and time played were added by
  request and did not help in tests. Do not tune weights to later seasons that have already been checked.
- **Player data:** use only public football data, with birth dates used only to work out age. Never add arrest
  records. `__player_ids__` keeps player IDs and birth dates for players with snaps this season.
- **Check the QB model:** run `python3 tools/backtest_qb.py DATA_DIR`. It downloads about 130 MB of public
  data and does not use AWS.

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
