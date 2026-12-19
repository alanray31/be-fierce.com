# NFL predictor — current-state audit

Date: 2026-12-18. Branch: `feature/nfl-continuous-improvement` from `main` at `00a47ae`.

## How this audit was done, and what it could not see

| Area | Verified? | How |
|---|---|---|
| Repository `alanray31/be-fierce.com` | Yes | Full read of `backend/nfl-predictor/`, `tools/`, `infra/`, workflows, README, MODEL_LOG |
| Repository `alanray31/awsrepo` | Yes | Read for overlap. It manages Keytouch and the separate platform pipeline, not the predictor |
| Tests | Yes | `python3 -m unittest discover -s tests`: 106 tests passed before changes |
| Backtest | Yes | `tools/backtest_factors.py` rerun on public nflverse data (see `reports/nfl/backtesting/`) |
| Live AWS resources | **No** | The AWS connector needed a new sign-in, so no read-only inventory was taken |
| Live `data.json` / site | **No** | This workspace's network allowlist blocks be-fierce.com |

Everything below about AWS comes from the code and docs in the repository, not from the account.
Nothing was changed in AWS.

## Architecture as built

- **Site:** S3 + CloudFront. `/nfl/` is a static page (`site/nfl/`) that renders `nfl/data.json`.
- **Predictor:** one Lambda, `nfl-predictor-refresh`, runs hourly. Its settings, schedule, DynamoDB table
  and alarms belong to the CloudFormation stack `nfl-predictor-prod`. GitHub deploys only its code.
- **Terraform (`infra/`):** the deploy role, the archive bucket, mail, the app API, the academic review
  portal and DNS. The predictor's table and schedule are **not** in Terraform.
- **CI:** `checks.yml` (unit tests, web build, Playwright, Trivy, deploy manifest check; no AWS) and
  `deploy.yml` on merge to `main`.
- **Data:** nflverse public files (schedule, injuries, depth charts, rosters, snaps, team EPA), NWS weather,
  ESPN/Yahoo RSS and GDELT headlines. No API keys and no betting inputs.

## The specification against what exists

| Spec section | Status | Where it lives |
|---|---|---|
| 3. Immutable archive | **Mostly built.** Picks are written once with a DynamoDB conditional write (`put_if_absent`). Opening and final picks are both kept. Every pre-kickoff run's inputs are saved in `__runs__#<game>` and never within 6 minutes of kickoff. Late picks are excluded from grading | `handler_impl.py`, `runs.py`, `timeline.py` |
| 3. Integrity checksum | **Was missing → added** (`integrity.py`) | new |
| 3. Git SHA per pick | Missing. The Lambda does not know its commit. Needs an env var on the CloudFormation-managed function | blocker, see below |
| 3. `MISSING_PREGAME_PREDICTION` | Final games without a pick were silently ungraded → now counted in the weekly report's coverage | `scripts/nfl_weekly_report.py` |
| 4A. Elo | Built: MOV-weighted updates, home field, season regression, QB adjustments, form, clinch, missing regulars | `model.py`, `quarterbacks.py` |
| 4B. EPA efficiency | Tested and rejected (77 settings; best training gain 0.0006). Shown for context only, to avoid double counting | `MODEL_LOG.md` |
| 4C. Machine learning | Not built. Earlier "model type tests" are noted as one-time checks not rerunnable from the repo | gap |
| 4D. Player availability / QB | Built: QB scenarios with evidence-based start rates, practice/game status, snap-weighted missing regulars | `quarterbacks.py`, `availability.py`, `athletics.py` |
| 4E. Situational | Tested and rejected: rest, travel, short weeks, byes, altitude. Weather is display-only | `MODEL_LOG.md` |
| 4F. External consensus | **Conflicts with project rules.** Betting odds and spreads are never a model input. `benchmarks.py` allows comparison-only sources; none yet meets its rules | `benchmarks.py` |
| 5. Weighted ensemble (25/25/15/15/15/5) | **Not created.** Three of its six components were already tested and failed, one is excluded by policy, one does not exist. A config file of untested weights would look authoritative while doing nothing | decision for owner |
| 6. Consistent score/margin/probability | Built: expected margin = Elo diff ÷ points-per-Elo, so it always agrees with the win probability; total from shrunk team scoring. No Monte Carlo | `model.py` |
| 7. Postgame reconciliation | Built inside the hourly run: results from nflverse, ties handled, corrections recorded in `__results_<season>__`. Week completion is by game status, not by day | `evidence.py` |
| 8. Metrics | Accuracy with Wilson range, Brier, log loss, calibration bins, by week/model/confidence/season, margin and total MAE. **Added:** margin RMSE, signed margin bias, home/away MAE, calibration error | `model.py` |
| 9. Root-cause analysis | Built: miss patterns with expected-vs-actual misses and a z-score threshold; never changes the model | `evaluate.patterns`, `review.py` |
| 10. Backtesting | Built: walk-forward, fixed training/validation/recent periods, paired comparisons with 95% ranges | `tools/backtest_*.py` |
| 11–12. Champion/challenger and gates | Built: every model in `variants.py` scores every final pick in shadow; `evaluate.gate` rules; a person changes `ACTIVE`; rollback documented | `variants.py`, `evaluate.py`, `MODEL_LOG.md` |
| 12. "Margin MAE ≥5% better" gate | Not in the gate (which is log-loss based). Adding it is a policy change for the owner | decision for owner |
| 13. AWS | Serverless already. Predictor resources sit in CloudFormation, the rest in Terraform | see blockers |
| 14. New pages (`performance.html`, `history.html`, …) | Not built. The single `/nfl/` page already has scorecard, history and "how it works" views | gap |
| 15. CI | Built for tests, web, Trivy, deploy. **Added:** scheduled weekly-report workflow (read-only) | `.github/workflows/` |
| 17. Weekly executive report | **Was missing → added** | `scripts/nfl_weekly_report.py` |

## Findings

1. The project already follows most of the specification's integrity rules, and in places is stricter
   (no tuning to recent misses, periods checked once, a person approves every model change).
2. The predictor's own infrastructure (Lambda config, table, schedule, alarms) is managed by CloudFormation,
   not Terraform. Moving it would be a state migration and needs approval.
3. Point-in-time-recovery and deletion protection on the predictor table could not be verified without AWS.
4. Picks have no commit SHA. Model version and engine are recorded, which identifies the model, but not
   the exact code.
5. The five `feat/nfl-*` branches (2026-11-30) share no history with `main` (GitHub reports no common
   ancestor), so `main` was rebuilt after them. Their features are described as released in `MODEL_LOG.md`.
   No branch was changed or deleted.

## Blockers

- **AWS read-only inventory:** the AWS connector needs to be signed in again. Then confirm the identity is
  `arn:aws:iam::856551316572:user/alanray` and list the stack `nfl-predictor-prod`, the table's PITR and
  deletion protection, the schedule and alarms.
- **Live data:** be-fierce.com is not on this workspace's network allowlist, so the weekly report was run
  only on test fixtures here. The new workflow runs it against the live file on GitHub.
