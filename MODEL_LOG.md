# NFL model log

Add an entry for every model change, including changes that were rejected. Never edit a saved pick.

## Change process

1. Describe the repeated error and its sample size. A few misses are not enough.
2. Add the candidate to `MODELS` in `variants.py`, but do not change `ACTIVE`. Keep older models exactly as they
   were. If a change affects shared code, put it behind a factor so older models do not change.
3. Choose its settings using only 2013-2020. For each game, use only information available before kickoff.
4. Run `python3 tools/backtest_factors.py DATA_DIR CURRENT CANDIDATE`. Run the 2021-2025 and 2026 checks once,
   after the settings are final. Record the result here even if it fails.
5. Change `ACTIVE` only if every rule passes. Open a pull request, and check that older models' forecasts have
   not changed. Nothing is replaced automatically.
6. After 200 saved live games, compare the models again. One season can still be mostly chance.

The rules are in `evaluate.gate()`. Do not loosen them after seeing a result. Checking the same period again
makes it weaker evidence. Once 2026 is complete, use it for validation and later seasons as the recent check.
A live result marked "Worth a full test" still needs every step above.

## Roll back

1. Set `ACTIVE` in `variants.py` to the last better-performing model.
2. Run the tests and add an entry here explaining why.
3. Merge the pull request, then check the model version on the live page.

New picks use the older model. Saved picks and their version labels do not change. `elo-1.4` is the earliest
model that can be selected. For earlier code, follow the README.

## Versions

| Version | Factors added to the base model | Decision |
|---|---|---|
| elo-1.4 | None | Baseline. Added scaled QB changes; released 2026-12-01 in PR #3 |
| elo-1.5 | Clinched places, missing regulars, hot/cold QB, age, time played | Released 2026-12-01 in PR #5 by request, before these rules. **Did not pass** against elo-1.4 |
| elo-1.6 | Clinched places, missing regulars | **Active. Passed** against elo-1.4. Not proven better than elo-1.5 |

### 2026-12-01: use elo-1.6

| Comparison | 2013-2020 gain | 2021-2025 gain (95% range) | 2026 gain (178 games) | Result |
|---|---|---|---|---|
| elo-1.5 in place of elo-1.4 | +0.0017 | +0.0031 (-0.0003 to +0.0064) | -0.0002 | Does not pass |
| elo-1.6 in place of elo-1.4 | +0.0017 | +0.0032 (+0.0001 to +0.0063) | +0.0026 | Passes |
| elo-1.6 in place of elo-1.5 | +0.0000 | +0.0001 (-0.0009 to +0.0011) | +0.0027 | Does not pass |

A gain is lower log loss. elo-1.6 replaced elo-1.5 by request because it has fewer factors, did slightly better
in all three periods, and passes against elo-1.4. It got 919 picks right in 2021-2025, compared with 922 for
elo-1.4. The pass was narrow, and 2021-2025 had been checked before. Its weights were set before these rules
were written. For the 14 games in the release check, elo-1.4 and elo-1.5 forecasts matched the released code
exactly.

### Rejected changes

- **77 settings** for home field, rating speed, season reset, form, rest, scale, and EPA. The best 2013-2020 gain
  was 0.0006. Later periods were not checked.
- **QB over 35:** gained 0.0014 in 2013-2020 but lost 0.0027 in 2021-2025.
- **Positive weights for clinched teams:** made 2021-2025 log loss worse (0.6352 instead of 0.6319).
- **Birthplaces, home edge as a stand-in for crowds, playoff position, travel, short weeks, byes, altitude,
  experience, and recent workload:** none reached 0.001. These and the model type tests were one-time checks
  that cannot be rerun from this repository.
- **Arrest records:** never collected or used.

### Other predictors checked

On 2026-12-01, none of the sources checked clearly met every rule in `benchmarks.py`. The reasons are in `CHECKED`
in that file.
