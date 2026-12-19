# NFL predictor continuous improvement — implementation report

Date: 2026-12-18. Branch: `feature/nfl-continuous-improvement`. Nothing was deployed or changed in AWS.

## Summary

The existing predictor already does most of what the specification asks: write-once picks, saved
pre-kickoff inputs, champion/challenger scoring in shadow, a pre-registered replacement gate, walk-forward
backtests and documented rollback. This branch fills the gaps that could be closed without AWS access or
policy decisions, and records the rest. See `current-state-audit.md` for the full mapping.

## Files

| File | Change |
|---|---|
| `backend/nfl-predictor/integrity.py` | New. SHA-256 checksum of each pick's canonical JSON; `verify` and `summary` |
| `backend/nfl-predictor/handler_impl.py` | New picks are sealed in `DynamoStore.put_if_absent` (one line plus import) |
| `backend/nfl-predictor/model.py` | `score_error` adds margin RMSE, signed margin bias, home and away MAE. `score` adds calibration error. Existing keys unchanged |
| `scripts/nfl_weekly_report.py` | New. Weekly executive report (Markdown + JSON) from `data.json`, with coverage, ties, revisions |
| `.github/workflows/nfl-weekly-report.yml` | New. Tuesday run, read-only, no AWS, output to the run summary |
| `tests/test_continuous_improvement.py` | New. 13 tests; all game data is synthetic and labelled so |
| `reports/nfl/backtesting/2026-12-18-baseline.md` | New. Reproduced champion/challenger backtest and home-team baseline |
| `docs/predictor/*` | New. Audit, this report, operations runbook |

## Measured performance (backtest, not live)

| Period | Champion elo-1.6 log loss | Brier | Accuracy | Always-home log loss |
|---|---|---|---|---|
| 2021-2025 validation | 0.6286 | 0.2195 | 919/1420 (64.7%) | 0.6909 |
| 2026 to date | 0.6116 | 0.2123 | 138/208 (66.3%) | 0.6925 |

No challenger passes the gate against elo-1.6. **No promotion is recommended, and no improvement
percentage is claimed for this branch**: it changes reporting and integrity, not forecasts. A forecast
produced by this code is identical to `main`; only the stored record gains the `integrity` field.

## Tests

- `python3 -m unittest discover -s tests`: **119 passed** (106 existing + 13 new).
- `python3 scripts/deploy.py check`: OK.
- Not run here: `npm` web tests and Playwright (no `web/` changes), Trivy, Terraform (no `infra/` changes).
  CI runs them on the pull request.

## Not done, and why

| Item | Reason |
|---|---|
| AWS inventory, cost figures | AWS connector needs a new sign-in. No monthly cost estimate is given without it |
| Git SHA on picks | Needs an environment variable on the CloudFormation-managed Lambda (change approval) |
| Model F market consensus, 15% weight | Conflicts with the "no betting inputs" rule. Owner decision |
| Ensemble config with the proposed weights | Three components already failed validation; one does not exist. Owner decision |
| ML challenger (logistic regression / GBM) | Feasible next: add as a variant in `variants.py`, choose settings on 2013-2020 only, then run the gate once |
| New pages (`performance.html` etc.) | The existing page covers scorecard and history; a redesign is a separate change |
| Moving predictor resources into Terraform | State migration; needs approval |

## Deployment

Merging the pull request to `main` runs the existing Deploy workflow, which updates the site and the
Lambda code. That is a production change and needs your approval. No `terraform apply` is involved.

Rollback: revert the merge commit (see `OPERATIONS_RUNBOOK.md`).

## Recommended next steps

1. Sign the AWS connector back in so the stack, table PITR and alarms can be checked read-only.
2. Decide on the market-consensus and ensemble items above.
3. Build one ML challenger through the `MODEL_LOG.md` process.
