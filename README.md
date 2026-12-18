# be-fierce.com

The be-fierce.com website and NFL predictor. GitHub holds the code and runs deployments. AWS serves the
site through CloudFront and S3, and runs the predictor on Lambda.

| Path | Contents |
|---|---|
| `site/` | Website files (what gets deployed) |
| `web/` | Source for the homepage, About, Privacy and Accessibility. Its build is copied into `site/` |
| `backend/nfl-predictor/` | Source for the `nfl-predictor-refresh` Lambda |
| `backend/piper-shop/` | Piper Sandwich Shop API (Stripe test mode only; see `docs/piper-sandwich.md`) |
| `backend/professor-portal/` | PHP academic review portal Lambda and pinned source index |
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

The homepage, `/about/`, `/privacy/` and `/accessibility/` are
built from `web/` with Vite and TypeScript (see `web/README.md`). `npm --prefix web run build:site`
builds them, replaces only the files listed in `web/generated.json` inside `site/`, and updates their
entries in `deploy.json`. It refuses to overwrite any file it does not own, so the NFL pages, classic
Polly, photos and `Error.html` are never touched. CI rebuilds and fails if `site/` does not match the
source, so always commit the build output with the source change.

### NFL Predictor page

`site/nfl/index.html` shows one group of sections at a time: a "Show" drop-down (chips on wide screens) switches
between this week's picks, schedule, scorecard, teams, how it works and Fierce Baller. `views.js` handles the switch
and opens the right group for menu links and `#game-...` links. `fun.js` adds the next-kickoff countdown, "Beat the
model" pick'em (saved in the visitor's browser only) and loads Fierce Baller at the bottom of the page on demand.
`app.js` still renders all predictor data; QB scenarios fold into a drop-down in each card.

### Piper Sandwich

`/piper-sandwich/` (landing), `/piper-sandwich/recipe/` and `/piper-sandwich/shop/` are built from `web/piper-sandwich/`.
The shop is a preview: every product is a draft and checkout is off. The API, its Terraform (`infra/piper-shop.tf`),
security design, staging steps, costs, rollback, image slots and the production readiness checklist are in
`docs/piper-sandwich.md`. Live food sales stay off until that checklist is done.

### Games

- **Polly & Piper** (formerly Fierce Polly): the 3D game moved to https://keytouch.me/polly/ (source in the
  `alanray31/keytouch.me` repository, `game/`). `/fierce-polly/` and `/polly/` here redirect to it.
- **Fierce Baller** (`/app/`): the retro football game, also playable at the bottom of the NFL Predictor.

## Make a change

1. Edit files in `site/`, `web/` or `backend/`. Add each new hand-written site file to `deploy.json`;
   for `web/` changes run `npm --prefix web run build:site` instead.
2. Run `python3 scripts/deploy.py check`, `python3 -m unittest discover -s tests`,
   `node --check backend/professor-portal/public/assets/portal.js`, and for `web/` changes
   `npm --prefix web test` and `npm --prefix web run test:e2e`.
3. Open a pull request. Its checks have no AWS access.
4. Merge to `main`. GitHub runs the checks again, deploys what changed, and tests the live site.

The professor review portal is a separate PHP Lambda behind `review.be-fierce.com`;
it is not uploaded to the public S3 website. `scripts/deploy.py package` creates
the ignored Lambda ZIP used by the existing release workflow and Terraform.
Its source browser reads only the pinned, allowlisted public files in
`backend/professor-portal/data/source-index.json`. Regenerate that index only
after reviewing the source paths and revisions:

```sh
python3 scripts/build_academic_source_index.py --help
python3 scripts/audit_academic_source_index.py
```

The portal's Cognito pool, API Gateway domain, Lambda, and DNS require the
separately reviewed `infra/academic-review.tf` plan to be applied first. The
feature branch does not deploy infrastructure or create professor accounts.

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
- packages and deploys the PHP review portal only to its dedicated Lambda.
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

### Applying infrastructure changes

From the repository root in AWS CloudShell: `./scripts/terraform-apply.sh`. It checks the AWS identity, installs the
pinned Terraform if needed (checksum verified), packages the Lambda functions, runs fmt, validate and plan, stops if
anything would be deleted or replaced, and applies only after you type `APPLY`.

### Site theme

`site/assets/fierce-theme.css` gives every scrolling page the homepage's colors and the Fierce Sports logo fixed
behind the content: add `class="fierce-bg"` to `<body>` (plus `nfl-theme` or `media-theme`, or `app-theme` on `<html>`
for app pages) and load the file after the page's own stylesheet.

### Fierce Baller app (be-fierce.com/app)

An installable phone app (`site/app/`): the Fierce Baller football game, this week's picks, and the subscription. It works
offline after the first visit (`sw.js`; bump `VERSION` and the `?v=` numbers when app files change).

Subscriptions run on Stripe (account "Fierce Sports Cards"): product `Fierce Baller app`, price `$0.99/month`, payment link
`plink_1UlI3d12i1mYVQXh6NNMfsjQ` with a 7-day free trial (card required; the trial cancels if no card), and a customer
portal for cancelling. `infra/app.tf` runs `be-fierce-app-api`, which checks Stripe and gives the app a signed pass
that lasts 3 days and is refreshed when the app opens. Nothing about subscribers is stored on AWS.

The Stripe key is shared with Keytouch: the function reads `keytouch/prod/stripe` (read-only access) instead of
keeping its own copy, so rotating the key there updates both. A restricted key with only Read on Checkout Sessions,
Customers and Subscriptions and Write on Customer portal would limit what this function could do if it were misused.

### Email and alerts.be-fierce.com

`mail.tf` receives mail for `fiercefam@be-fierce.com` with SES and forwards it to the family Gmail. SES stores
each message in `be-fierce-mail-856551316572-us-east-1` for 30 days, and `be-fierce-mail-forwarder` resends
it from the FierceFam address with the original sender in Reply-To. Spam and viruses are dropped. To add an
address, add it to `mail_routes`. Build the function package before planning:

```sh
python3 scripts/package_mail_forwarder.py
terraform -chdir=infra plan -out=site.tfplan
```

The first plan after these were created imports them (`infra/imports.tf`); it also replaces the
function code with the package built from this repository. Remove `imports.tf` after that apply.

The MX record also turns on the older `Alertdump` rule in the `Alertparse` rule set, which stores mail for
every other address in `alertparsebe-fierce`. The FierceFam rule runs first and stops there.

`alerts.tf` creates the certificate and DNS records for `alerts.be-fierce.com`, which points to the Windows
Server lab's CloudFront site. After applying it, set `site_domain_name` and `site_certificate_arn` (from the
`alerts_certificate_arn` output) in the lab and apply the lab.

### Professor review portal (not live yet)

`academic-review.tf` proposes a separate regional API Gateway origin with
Cognito TOTP MFA and a PHP-FPM Lambda. It uses the existing Terraform backend
and does not change the live CloudFront distribution or the customer Cognito
pool. Confirm the Cognito hosted-login prefix is unused, build the ignored
portal package, and review the exact saved Terraform plan before any apply.
The deployment role policy will gain only the new Lambda function ARN.

The portal is not in `deploy.json` yet, so merges don't try to update a Lambda that doesn't exist.
After the Terraform apply creates `be-fierce-academic-review`, add it to `functions` (`"language": "php"`)
and add a smoke test for `https://review.be-fierce.com/`.

Do not rename the repository, `main`, or `deploy.yml`, or add an environment to the deploy job, without
updating the role's trust rule first.
