# NFL predictor — operations runbook

The README and `MODEL_LOG.md` stay authoritative for model changes. This page covers routine operation.

## Every week

1. **Tuesday (automatic):** the `NFL weekly report` workflow reads the public `nfl/data.json` and writes
   each completed week's report to the run summary. A week appears only when all its games are final, so a
   postponed game holds that week back. To run it by hand: Actions → NFL weekly report → Run workflow.
2. **Read the report.** Check coverage first. Any `MISSING_PREGAME_PREDICTION` means the hourly Lambda did
   not save a pick before kickoff; look at that run's CloudWatch logs and the `run_records` block.
3. **Do not change the model because of one week.** Weak spots are flagged only above a z-score threshold
   with 20+ games, and still need the full process in `MODEL_LOG.md`.

Locally, with a downloaded `data.json`:

```
python3 scripts/nfl_weekly_report.py data.json --out reports/nfl/weekly
```

Rerunning is safe: identical numbers are skipped, and a score correction writes `-r2`, `-r3` beside the
earlier report instead of replacing it.

## Check pick integrity

Picks saved after this branch is deployed carry `integrity.sha256`. With read access to the table
(IAM user `alanray`, account 856551316572, us-east-1), in CloudShell:

```
python3 - <<'EOF'
import sys; sys.path.insert(0, 'backend/nfl-predictor')
import handler_impl, integrity, os
store = handler_impl.DynamoStore(os.environ['TABLE_NAME'])   # the Lambda's TABLE_NAME, from stack nfl-predictor-prod
print(integrity.summary(store.all_predictions()))
EOF
```

`unsealed` is normal for older picks. Any `mismatch` means a stored pick was edited outside the Lambda:
compare it with the archive copy and the `__runs__` record, and do not grade it until explained.

## Backtest

```
PYTHONPATH=backend/nfl-predictor:tools python3 tools/backtest_factors.py DATA_DIR
```

Downloads about 130 MB of public nflverse data, no AWS. Save notable output under `reports/nfl/backtesting/`.

## Roll back

- **Model:** set `ACTIVE` in `variants.py` to the previous model, add a `MODEL_LOG.md` entry, open a PR,
  merge. Saved picks keep their labels.
- **This branch's code:** revert its merge commit and merge. Older code ignores the `integrity` field and
  the new metric keys; nothing stored needs cleaning.
- **Weekly report workflow:** disable it in the Actions tab, or delete the file. It writes nothing.

## Alerts and failures

Lambda alarms are defined in the CloudFormation stack `nfl-predictor-prod`. If `data.json` shows
`status: degraded`, read its `notices`. Data-provider outages (nflverse, NWS, feeds) degrade context but
never create or change a pick from partial data.
