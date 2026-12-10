# be-fierce.com

The be-fierce.com website and NFL predictor. GitHub holds the code and runs deployments. AWS serves the
site through CloudFront and S3, and runs the predictor on Lambda.

| Path | Contents |
|---|---|
| `site/` | Website files (what gets deployed) |
| `web/` | Source for the homepage, About, Privacy, Accessibility and Fierce Polly. Its build is copied into `site/` |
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
| `variants.py` | Every model, its factors, and the active model |
| `runs.py` | Inputs and forecasts saved by each run before kickoff |
| `evaluate.py` | Model comparisons, repeated misses, and replacement rules |
| `benchmarks.py` | Comparison with other predictors; no source meets the rules yet |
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
- **Change or roll back the model:** follow `MODEL_LOG.md`. `ACTIVE` in `variants.py` sets which model makes
  picks. `python3 tools/backtest_factors.py DATA_DIR` tests every model with the live code and applies the
  replacement rules. The weights are in `model.py`. Clinch weights are negative because clinched teams did worse than expected; in the
  2021-2025 check, positive weights made predictions worse. QB form, age, and time played did not
  help consistently, so only comparison models use them. Do not tune weights to later seasons that have already been checked.
- **Saved runs:** `__runs__#<game_id>` adds one entry per run and is never written within 6 minutes of
  kickoff. To read one, use `runs.unpack()`. If a run cannot be saved, the data checks show a warning. Pick
  scans still read these items in DynamoDB but do not return them.
- **Other predictors:** never use one in a pick. Follow the rules in `benchmarks.py` before adding a source.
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

## Website source (`web/`)

The homepage, `/about/`, `/privacy/`, `/accessibility/` and the Fierce Polly game at `/fierce-polly/` are
built from `web/` with Vite and TypeScript (see `web/README.md`). `npm --prefix web run build:site`
builds them, replaces only the files listed in `web/generated.json` inside `site/`, and updates their
entries in `deploy.json`. It refuses to overwrite any file it does not own, so the NFL pages, classic
Polly, photos and `Error.html` are never touched. CI rebuilds and fails if `site/` does not match the
source, so always commit the build output with the source change.

## Make a change

1. Edit files in `site/`, `web/` or `backend/`. Add each new hand-written site file to `deploy.json`;
   for `web/` changes run `npm --prefix web run build:site` instead.
2. Run `python3 scripts/deploy.py check`, `python3 -m unittest discover -s tests`, and for `web/`
   changes `npm --prefix web test` and `npm --prefix web run test:e2e`.
3. Open a pull request. Its checks have no AWS access.
4. Merge to `main`. GitHub runs the checks again, deploys what changed, and tests the live site.

**Every push to `main` deploys to the live site.** GitHub does not enforce pull requests on this
repository.

To preview a deployment, sign in to AWS as the approved IAM user `alanray` and run
`python3 scripts/deploy.py plan` (set `AWS_PROFILE` to the profile that holds those credentials).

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
export AWS_PROFILE=<profile for IAM user alanray>
terraform -chdir=infra init
terraform -chdir=infra plan -out=site.tfplan
terraform -chdir=infra apply site.tfplan
```

`site.tf` manages the certificate for `be-fierce.com` and `www`, the DNS records AWS needs to renew it, and
the `www` redirect function. **Do not remove the renewal records.** CloudFront distribution `E6YH1B970LP8F`
is not managed by Terraform. To finish setting up `www` and missing pages, update the distribution:

- Add `www.be-fierce.com` as an alternate domain name.
- Use the certificate from the `certificate_arn` output.
- Attach the function from the `www_redirect_arn` output to viewer requests.
- For 403 and 404 errors, return `/Error.html` with status 404.

Do not rename the repository, `main`, or `deploy.yml`, or add an environment to the deploy job, without
updating the role's trust rule first.
