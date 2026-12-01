#!/usr/bin/env python3
"""Backtest the elo-1.5 factors with the live predictor's own code.

  python3 tools/backtest_factors.py DATA_DIR

The weights were set before checking 2021-2025 and 2026. Clinch weights also used 2002-2012.
Do not tune weights to these results. Uses public nflverse files, with no keys or AWS access.
"""
import collections
import sys
from pathlib import Path

import backtest_model as base
import backtest_qb as qb
import athletics
import context
import handler_impl
import model
import playoffs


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


def main(folder):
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
                out.append({"season": season, "outcome": outcome, "elo-1.4": pred["diff"] + form[0] - form[1] + effects[g["game_id"]],
                            "clinch": clinched.effect(g), "QB form": qb_form[0] - qb_form[1], **body})
        engine.update(g, pred)
    tests = {"elo-1.4": [], "+ clinch": ["clinch"], "+ clinch, injuries": ["clinch", "injuries"],
             "+ clinch, injuries, QB form": ["clinch", "injuries", "QB form"],
             "elo-1.5 (all)": ["clinch", "injuries", "QB form", "age", "workload"]}
    for label, (first, last) in (("2013-2020", base.CHOOSE), ("2021-2025", base.CHECK), ("2026", base.FINAL)):
        rows = [r for r in out if first <= r["season"] <= last]
        print(f"{label}: {len(rows)} games")
        for name, parts in tests.items():
            s = model.score([{"p_home": model.win_prob(r["elo-1.4"] + sum(r[p] for p in parts)), "outcome": r["outcome"]} for r in rows])
            print(f"  {name}: log loss {s['log_loss']}, Brier {s['brier']}, {s['correct']} correct")


if __name__ == "__main__":
    if len(sys.argv) != 2:
        sys.exit(__doc__)
    main(Path(sys.argv[1]))
