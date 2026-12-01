#!/usr/bin/env python3
"""Reproduce the QB-change backtest and the starter rates.

  python3 tools/backtest_qb.py DATA_DIR

Downloads about 130 MB of public nflverse files to DATA_DIR and reuses them on later runs.
It needs no keys and does not use AWS. Tuning uses 2013-2020; 2021-2025 is the test.
"""
import collections
import csv
import itertools
import math
import sys
import urllib.request
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/nfl-predictor"))
import context  # noqa: E402
import handler_impl  # noqa: E402
import model  # noqa: E402
import quarterbacks  # noqa: E402

LAST = 2025


def rows(folder, name, url):
    path = folder / name
    if not path.exists():
        req = urllib.request.Request(url, headers={"User-Agent": "nfl-backtest/1.0"})
        with urllib.request.urlopen(req, timeout=120) as resp:
            path.write_bytes(resp.read())
    with open(path, encoding="utf-8-sig", newline="") as f:
        yield from csv.DictReader(f)


def qb_games(folder, games):
    log, league, stats = collections.defaultdict(list), {}, []
    for season in range(2012, LAST + 1):
        dropbacks = epa = 0.0
        for r in rows(folder, f"players_{season}.csv", context.PLAYER_WEEK_URL.format(season=season)):
            n = context._f(r["attempts"]) + context._f(r["sacks_suffered"])
            if r["position"] == "QB" and n:
                e = context._f(r["passing_epa"])
                log[r["player_id"]].append((season, int(r["week"]), n, e))
                stats.append(r)
                dropbacks, epa = dropbacks + n, epa + e
        league[season] = epa / dropbacks

    def before(pid, season, week):
        use = [(n, e) for s, w, n, e in log[pid] if s == season - 1 or (s == season and w < week)]
        return {"dropbacks": sum(n for n, _ in use), "epa": sum(e for _, e in use)}

    games, conflicts = quarterbacks.correct_starters(games, stats)
    print(f"Starters corrected from passing stats: {len(conflicts)}")
    engine, tracker, out = model.EloEngine(), model.QBTracker(), []
    for g in games:
        changed = [s for s in ("home", "away") if tracker.share(g[s], g[f"{s}_qb_id"])]
        engine._roll_season(g["season"])
        hot = {s: model.hot_team(engine, g[s], g["season"])["elo"] for s in ("home", "away")}
        pred = engine.predict(g)
        if changed and g["season"] >= 2013 and model.outcome_of(g) != 0.5:
            sides = [(1 if s == "home" else -1, before(g[f"{s}_qb_id"], g["season"], g["week"]),
                      [before(x, g["season"], g["week"]) for x in tracker.starts[g[s]][-model.QB_LOOKBACK:]],
                      league[g["season"] - 1], tracker.penalty_share(g[s], g["season"], g[f"{s}_qb_id"]),
                      tracker.share(g[s], g[f"{s}_qb_id"])) for s in changed]
            out.append((g["season"], pred["diff"] + hot["home"] - hot["away"], model.outcome_of(g), sides))
        engine.update(g, pred)
        tracker.record(g)
    return games, out


def flat(cand, recent, league, penalty_share, share):
    return -model.QB_CHANGE_ELO if share == 1 else 0.0


def scaled(cand, recent, league, penalty_share, share):
    return model.qb_change_elo(cand, recent, league, penalty_share)


def report(label, games, effect):
    recs = [{"p_home": model.win_prob(d + sum(sign * effect(*rest) for sign, *rest in sides)), "outcome": o}
            for _, d, o, sides in games]
    s = model.score(recs)
    if label:
        print(f"{label}: log loss {s['log_loss']}, Brier {s['brier']}, {s['correct']}/{s['games']} correct")
    return -sum(math.log(r["p_home"] if r["outcome"] else 1 - r["p_home"]) for r in recs) / len(recs)


def tune(games):
    saved = model.QB_PRIOR_DROPBACKS, model.QB_BASE_ELO, model.QB_ELO_PER_EPA
    best = None
    for values in itertools.product((100, 200, 300, 400), (0, 20, 30, 40, 50, 60, 70, 80), (0, 100, 200, 300, 400, 500, 600)):
        model.QB_PRIOR_DROPBACKS, model.QB_BASE_ELO, model.QB_ELO_PER_EPA = values
        loss = report(None, games, scaled)
        best = min(best or (loss, values), (loss, values))
    model.QB_PRIOR_DROPBACKS, model.QB_BASE_ELO, model.QB_ELO_PER_EPA = saved
    print(f"Best on 2013-2020: prior dropbacks, base Elo, Elo per EPA = {best[1]}. In use: {saved}")


def start_rates(folder, games):
    listed = {}
    for season in range(2016, LAST + 1):
        for r in rows(folder, f"injuries_{season}.csv", handler_impl.INJURY_URL.format(season=season)):
            if r["position"] == "QB":
                team = model.TEAM_ALIASES.get(r["team"], r["team"])
                listed[season, int(r["week"]), team, r["gsis_id"]] = (r["report_status"], quarterbacks.practice_code(r["practice_status"]))
    last, count = {}, collections.defaultdict(lambda: [0, 0])
    for g in games:
        for s in ("home", "away"):
            team, qb = g[s], g[f"{s}_qb_id"]
            if not qb:
                continue
            season, previous = last.get(team, (None, None))
            found = listed.get((g["season"], g["week"], team, previous))
            if season == g["season"] and g["game_type"] == "REG" and found:
                for key in {found, (found[0], None)} if found[1] else {found}:
                    count[key][0] += qb == previous
                    count[key][1] += 1
            last[team] = (g["season"], qb)
    for key, expected in quarterbacks.START_RATES.items():
        print(f"{key}: found {tuple(count[key])}, in use {expected}")


def main(folder):
    folder.mkdir(parents=True, exist_ok=True)
    list(rows(folder, "games.csv", handler_impl.SCHEDULE_URL))
    games = [g for g in model.parse_games((folder / "games.csv").read_text(encoding="utf-8-sig"))
             if g["played"] and g["season"] <= LAST]
    games, data = qb_games(folder, games)
    train, test = ([x for x in data if (x[0] <= 2020) == early] for early in (True, False))
    tune(train)
    for name, part in (("2013-2020", train), ("2021-2025", test)):
        report(f"{name}, flat 70 Elo", part, flat)
        report(f"{name}, evidence-based", part, scaled)
    changed = [x for x in test if any(side[5] == 1 for side in x[3])]
    report("2021-2025, includes a QB with no recent starts, flat 70 Elo", changed, flat)
    report("2021-2025, includes a QB with no recent starts, evidence-based", changed, scaled)
    start_rates(folder, games)


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]))
