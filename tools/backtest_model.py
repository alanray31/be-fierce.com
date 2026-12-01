#!/usr/bin/env python3
"""Test model settings without tuning them to recent misses.

  python3 tools/backtest_model.py DATA_DIR

A change must improve log loss by at least 0.001 on 2013-2020, improve it again on 2021-2025,
and not make 2026 worse. Later seasons are checked only if a change passes the first test.
Downloads public nflverse files and reuses them. It needs no keys and does not use AWS.
"""
import collections
import math
import sys
from pathlib import Path

import backtest_qb as qb
import context
import handler_impl
import model
import quarterbacks

FIRST, LAST = 2012, 2026
CHOOSE, CHECK, FINAL = (2013, 2020), (2021, 2025), (2026, 2026)
MIN_GAIN = 0.001
BASE = {"hfa": model.HOME_FIELD_ELO, "k": model.K_FACTOR, "reversion": model.SEASON_REVERSION,
        "form": model.HOT_TEAM_ELO_PER_POINT, "rest": 0.0, "scale": 1.0, "epa": 0.0, "epa_k": 0.1, "epa_reversion": 1 / 3}
OPTIONS = {
    "home field": [{"hfa": x} for x in (20, 25, 30, 35, 40, 45, 55)],
    "rating speed": [{"k": x} for x in (14, 16, 18, 22, 25)],
    "season reset": [{"reversion": x} for x in (0.2, 0.25, 0.4, 0.5)],
    "recent form": [{"form": x} for x in (0, 0.5, 1.5, 2)],
    "rest": [{"rest": x} for x in (1, 2, 3, 4)],
    "probability scale": [{"scale": x} for x in (0.85, 0.9, 0.95, 1.05, 1.1)],
    "EPA rating": [{"epa": w, "epa_k": k, "epa_reversion": r} for w in (0.15, 0.25, 0.35, 0.5, 0.65, 0.8)
                   for k in (0.1, 0.15, 0.2, 0.3) for r in (0.33, 0.5)],
}


def load(folder):
    list(qb.rows(folder, "games_all.csv", handler_impl.SCHEDULE_URL))
    games = [g for g in model.parse_games((folder / "games_all.csv").read_text(encoding="utf-8-sig")) if g["played"]]
    passing, log, league, epa = [], collections.defaultdict(list), {}, collections.defaultdict(dict)
    for season in range(FIRST, LAST + 1):
        dropbacks = total = 0.0
        for r in qb.rows(folder, f"players_{season}.csv", context.PLAYER_WEEK_URL.format(season=season)):
            n = context._f(r["attempts"]) + context._f(r["sacks_suffered"])
            if r["position"] == "QB" and n:
                e = context._f(r["passing_epa"])
                log[r["player_id"]].append((season, int(r["week"]), n, e))
                passing.append(r)
                dropbacks, total = dropbacks + n, total + e
        league[season] = total / dropbacks
        for r in qb.rows(folder, f"team_{season}.csv", context.TEAM_WEEK_URL.format(season=season)):
            team = model.TEAM_ALIASES.get(r["team"], r["team"])
            epa[r["game_id"]][team] = context._f(r["passing_epa"]) + context._f(r["rushing_epa"])
    games, _ = quarterbacks.correct_starters(games, passing)

    def before(pid, g):
        use = [(n, e) for s, w, n, e in log[pid] if s == g["season"] - 1 or (s == g["season"] and w < g["week"])]
        return {"dropbacks": sum(n for n, _ in use), "epa": sum(e for _, e in use)}

    tracker, effects = model.QBTracker(), {}
    for g in games:
        effects[g["game_id"]] = 0.0
        for sign, s in ((1, "home"), (-1, "away")):
            pid = g[f"{s}_qb_id"]
            if g["season"] > FIRST and tracker.share(g[s], pid):
                recent = [before(x, g) for x in tracker.starts[g[s]][-model.QB_LOOKBACK:]]
                effects[g["game_id"]] += sign * model.qb_change_elo(
                    before(pid, g), recent, league[g["season"] - 1], tracker.penalty_share(g[s], g["season"], pid))
        tracker.record(g)
    return games, effects, epa


def run(data, **changes):
    games, effects, epa = data
    p = {**BASE, **changes}
    engine, power, season, out = model.EloEngine(p["k"], p["hfa"], p["reversion"]), collections.defaultdict(float), None, []
    for g in games:
        engine._roll_season(g["season"])
        if season != g["season"]:
            season = g["season"]
            for team in power:
                power[team] *= 1 - p["epa_reversion"]
        form = [model.hot_team(engine, g[s], season, p["form"])["elo"] for s in ("home", "away")]
        pred = engine.predict(g)
        home = 0.0 if g["neutral"] else p["hfa"]
        rest = 0.0
        if g["home_rest"] is not None and g["away_rest"] is not None:
            rest = max(-7, min(7, g["home_rest"] - g["away_rest"])) * p["rest"]
        gap = power[g["home"]] - power[g["away"]]
        strength = (1 - p["epa"]) * (pred["diff"] - home) + p["epa"] * gap * model.POINTS_PER_ELO
        diff = (strength + home + form[0] - form[1] + rest + effects[g["game_id"]]) * p["scale"]
        outcome = model.outcome_of(g)
        if season >= CHOOSE[0] and outcome != 0.5:
            out.append((season, model.win_prob(diff), outcome))
        engine.update(g, pred)
        sides = epa.get(g["game_id"], {})
        if g["home"] in sides and g["away"] in sides:
            miss = sides[g["home"]] - sides[g["away"]] - gap - home / model.POINTS_PER_ELO
            power[g["home"]] += p["epa_k"] / 2 * miss
            power[g["away"]] -= p["epa_k"] / 2 * miss
    return out


def loss(results, seasons):
    use = [p if o else 1 - p for s, p, o in results if seasons[0] <= s <= seasons[1]]
    return -sum(map(math.log, use)) / len(use), len(use)


def main(folder):
    folder.mkdir(parents=True, exist_ok=True)
    data = load(folder)
    base = run(data)
    start, games = loss(base, CHOOSE)
    print(f"Current model: log loss {start:.5f} on {games} games from 2013-2020")
    print(f"Settings to test: {sum(map(len, OPTIONS.values()))}")
    passed = []
    for name, options in OPTIONS.items():
        best = min(options, key=lambda o: loss(run(data, **o), CHOOSE)[0])
        gain = start - loss(run(data, **best), CHOOSE)[0]
        print(f"{name}: best {best}, gain {gain:+.5f}")
        if gain >= MIN_GAIN:
            passed.append((name, best))
    if not passed:
        print("No change passed the first test. Later seasons were not checked.")
    for name, best in passed:
        new = run(data, **best)
        check, final = (loss(base, years)[0] - loss(new, years)[0] for years in (CHECK, FINAL))
        print(f"{name}: 2021-2025 {check:+.5f}, 2026 {final:+.5f}: {'PASS' if check > 0 and final >= 0 else 'FAIL'}")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]))
