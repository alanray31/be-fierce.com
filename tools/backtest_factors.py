#!/usr/bin/env python3
"""Backtest every model in variants.py, then compare candidates with the replacement rules.

  python3 tools/backtest_factors.py DATA_DIR [CURRENT CANDIDATE]

Without model names, it compares each newer model with each older one. Each forecast uses only data
from before that game. The rules use 2013-2020 for training, 2021-2025 for validation and 2026 as the
recent check. The weights were set before checking 2021-2025 and 2026; clinch weights also used
2002-2012. Once a period has been checked, it is no longer new data, so do not tune to it. Uses public
nflverse files, with no keys or AWS access.
"""
import collections
import sys
from pathlib import Path

import backtest_model as base
import backtest_qb as qb
import athletics
import evaluate
import context
import handler_impl
import model
import playoffs
import variants


def reports(folder, season):
    out = {}
    for r in qb.rows(folder, f"injuries_{season}.csv", handler_impl.INJURY_URL.format(season=season)):
        team, week = model.TEAM_ALIASES.get(r["team"], r["team"]), int(r["week"])
        out.setdefault(week, {}).setdefault(team, {"week": week, "players": []})["players"].append(
            {"gsis_id": r["gsis_id"], "status": r["report_status"], "position": r["position"]})
    return out


def snaps(folder, season):
    def fetch(url, *args, **kwargs):
        name = "players_all.csv" if url == athletics.PLAYERS_URL else f"snaps_{season}.csv"
        list(qb.rows(folder, name, url))
        return (folder / name).read_bytes(), {}

    data = athletics.load(season, "nfl-backtest/1.0", fetch, None)
    if not data["available"]:
        sys.exit(f"No snap counts for {season}")
    return data


def forecasts(folder):
    """Return pregame forecasts from every model for each game since 2013."""
    folder.mkdir(parents=True, exist_ok=True)
    games, effects, _ = base.load(folder)
    schedule = model.parse_games((folder / "games_all.csv").read_text(encoding="utf-8-sig"))
    clinched = playoffs.Tracker(schedule)
    engine, season, starts, out = model.EloEngine(), None, {}, []
    for g in games:
        engine._roll_season(g["season"])
        if season != g["season"]:
            season = g["season"]
            if season >= base.CHOOSE[0]:
                data, weekly = snaps(folder, season), reports(folder, season)
                passing = collections.defaultdict(list)
                for r in qb.rows(folder, f"players_{season}.csv", context.PLAYER_WEEK_URL.format(season=season)):
                    if r["position"] == "QB":
                        passing[int(r["week"])].append(r)
                starts, seen = {}, {}
        pred = engine.predict(g)
        if season >= base.CHOOSE[0]:
            if g["week"] not in seen:
                seen[g["week"]] = context.qb_starts([r for w, rows in passing.items() if w < g["week"] for r in rows])
            starts = seen[g["week"]]
            form = [model.hot_team(engine, g[s], season)["elo"] for s in ("home", "away")]
            qb_form = [model.hot_qb(starts.get(g[f"{s}_qb_id"], []))["elo"] for s in ("home", "away")]
            body = athletics.effects(g, data, weekly.get(g["week"], {}))["elo"]
            outcome = model.outcome_of(g)
            if outcome != 0.5:
                effects_now = {"clinch": clinched.effect(g), **body}
                common = pred["diff"] + form[0] - form[1] + effects[g["game_id"]]
                out.append({"season": season, "outcome": outcome, "models": {
                    name: model.win_prob(common + sum(variants.extra(effects_now, name).values())
                                         + (qb_form[0] - qb_form[1] if variants.uses("qb_form", name) else 0.0))
                    for name in variants.MODELS}})
        engine.update(g, pred)
    return out


PERIODS = (("2013-2020 training", base.CHOOSE), ("2021-2025 validation", base.CHECK), ("2026 recent", base.FINAL))


def main(folder, current=None, candidate=None):
    rows = forecasts(folder)
    parts = [[r for r in rows if first <= r["season"] <= last] for _, (first, last) in PERIODS]
    for (label, _), part in zip(PERIODS, parts):
        print(f"{label}: {len(part)} games")
        for name in variants.MODELS:
            s = model.score([{"p_home": r["models"][name], "outcome": r["outcome"]} for r in part])
            print(f"  {name}: log loss {s['log_loss']}, Brier {s['brier']}, {s['correct']} correct, accuracy range {s['accuracy_range']}")
    names = list(variants.MODELS)
    pairs = [(current, candidate)] if current else [(a, b) for i, b in enumerate(names) for a in names[:i]]
    for old, new in pairs:
        results = [evaluate.paired([(r["models"][old], r["models"][new], r["outcome"]) for r in part]) for part in parts]
        decision = evaluate.gate(*results)
        print(f"{new} in place of {old}: {'PASS' if decision['passed'] else 'DOES NOT PASS'}")
        for (label, _), c in zip(PERIODS, results):
            print(f"  {label}: log loss gain {c['log_loss_gain']:+.5f}, 95% range {c['range'][0]:+.5f} to {c['range'][1]:+.5f}, "
                  f"Brier gain {c['brier_gain']:+.5f}, accuracy {c['accuracy_change']:+.2%}")
        for check, ok in decision["checks"].items():
            print(f"  [{'x' if ok else ' '}] {check}")


if __name__ == "__main__":
    if len(sys.argv) not in (2, 4) or not set(sys.argv[2:]) <= set(variants.MODELS):
        sys.exit(__doc__)
    main(Path(sys.argv[1]), *sys.argv[2:])
