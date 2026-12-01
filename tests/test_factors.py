import sys
import unittest
from datetime import date, datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/nfl-predictor"))
import athletics  # noqa: E402
import model  # noqa: E402
import playoffs  # noqa: E402
import quarterbacks as qbs  # noqa: E402

START = datetime(2026, 9, 13, 17, tzinfo=timezone.utc)
AFC = [t for d in playoffs.DIVISIONS[0] for t in d]
NFC = [t for d in playoffs.DIVISIONS[1] for t in d]


def game(home, away, week, home_wins=None):
    return {"game_id": f"{week}{home}", "game_type": "REG", "season": 2026, "week": week, "home": home, "away": away,
            "kickoff": START + timedelta(weeks=week), "played": home_wins is not None,
            "home_score": 20 if home_wins else 10, "away_score": 10 if home_wins else 20, "neutral": False,
            "home_rest": 7, "away_rest": 7}


def season(buf_wins, left):
    """Buffalo wins every game played so far. Every other AFC team loses to an NFC team."""
    games = []
    for week in range(1, buf_wins + left + 1):
        for a, n in zip(AFC, NFC):
            games.append(game(a, n, week, None if week > buf_wins else a == "BUF"))
    return games


class Clinching(unittest.TestCase):
    def status(self, buf_wins, left):
        games = season(buf_wins, left)
        return playoffs.status(games, 2026, START + timedelta(weeks=40))

    def test_a_possible_tie_is_not_a_clinch(self):
        self.assertFalse(self.status(5, 5)["BUF"]["top_seed"])
        s = self.status(6, 5)
        self.assertEqual((s["BUF"]["place"], s["BUF"]["top_seed"]), (True, True))
        self.assertFalse(s["MIA"]["place"])

    def test_elimination_needs_both_routes_closed(self):
        s = self.status(6, 5)
        # Miami cannot catch Buffalo, but could still win a wild card.
        self.assertFalse(s["MIA"]["eliminated"])

    def test_later_results_are_never_used(self):
        games = season(11, 0)
        tracker = playoffs.Tracker(games)
        self.assertEqual(tracker.before(games[0])["home"], playoffs.NONE)
        early = next(g for g in games if g["week"] == 9 and g["home"] == "BUF")
        last = next(g for g in games if g["week"] == 11 and g["home"] == "BUF")
        # Before week 9, Buffalo leads by 8 with 3 games left. Before week 11, it leads by 10 with 1 left.
        self.assertEqual(tracker.schedule[2026], games)
        self.assertTrue(tracker.before(last)["home"]["top_seed"])
        changed = [{**g, "played": False} if g["week"] >= 9 else g for g in games]
        self.assertEqual(playoffs.Tracker(changed).before(early), tracker.before(early))

    def test_clinched_teams_are_penalized(self):
        self.assertEqual(playoffs.team_effect({"place": True, "top_seed": True}), -160)
        self.assertEqual(playoffs.team_effect({"place": True, "top_seed": False}), -60)
        self.assertEqual(playoffs.team_effect(playoffs.NONE), 0)
        g = season(11, 0)[-len(AFC)]
        self.assertEqual((g["home"], playoffs.Tracker(season(11, 0)).effect(g) < 0), ("BUF", True))


class Athletics(unittest.TestCase):
    data = {"available": True, "born": {"A": "1996-12-06", "B": "2000-12-06", "C": "1990-01-01"}, "teams": {
        "NE": {1: {"A": [1.0, 60], "C": [0.2, 10]}, 2: {"A": [1.0, 70]}, 13: {"C": [1.0, 99]}},
        "BUF": {1: {"B": [1.0, 60]}, 2: {"B": [1.0, 60]}}}}
    g = {"home": "NE", "away": "BUF", "week": 13, "kickoff": datetime(2026, 12, 6, 18, tzinfo=timezone.utc)}

    def report(self, *players, week=13):
        return {"week": week, "players": [{"gsis_id": p, "status": s, "position": pos} for p, s, pos in players]}

    def test_uses_only_earlier_games_and_regulars(self):
        p = athletics.profile(self.data, "NE", 13, date(2026, 12, 6))
        self.assertEqual((p["games"], p["regulars"], round(p["age"]), p["snaps"]), (2, 1, 30, 65))
        self.assertIsNone(athletics.profile(self.data, "NE", 2, date(2026, 12, 6)))

    def test_effects_need_both_teams(self):
        e = athletics.effects(self.g, self.data, {"NE": self.report(("A", "Out", "WR"))})
        self.assertEqual((round(e["elo"]["age"]), e["elo"]["workload"], e["elo"]["injuries"]), (-20, -5, 0))
        old = {"NE": self.report(("A", "Out", "WR")), "BUF": self.report(week=12)}
        self.assertEqual(athletics.effects(self.g, self.data, old)["elo"]["injuries"], 0)
        none = athletics.effects(self.g, {"teams": {}, "born": {}}, {})
        self.assertEqual(set(none["elo"].values()), {0.0})

    def test_only_out_or_doubtful_non_qbs_count_once(self):
        rows = [("A", "Out", "WR"), ("A", "Out", "WR")]
        both = {"NE": self.report(*rows), "BUF": self.report(("B", "Questionable", "WR"))}
        self.assertEqual(athletics.effects(self.g, self.data, both)["elo"]["injuries"], -15)
        qb = {"NE": self.report(("A", "Out", "QB")), "BUF": self.report()}
        self.assertEqual(athletics.effects(self.g, self.data, qb)["elo"]["injuries"], 0)

    def test_failed_feed_is_unavailable(self):
        def fetch(*args, **kwargs):
            raise RuntimeError("down")

        self.assertFalse(athletics.load(2026, "ua", fetch, None)["available"])


class Model(unittest.TestCase):
    def test_each_qb_uses_his_own_form(self):
        tracker = model.QBTracker()
        tracker.starts["NE"] = list("AAAA")
        qb = {"available": True, "id": "A", "change": False, "options": [{"id": "A"}, {"id": "B"}]}
        starts = {"A": [4.0, 8.0, 8.0, 8.0]}
        out = qbs.add_numbers("NE", qb, tracker, {"available": False, "reason": "x"}, 2026, starts)
        self.assertEqual((out["elo"], out["form_elo"]), (0.0, 2.0))
        self.assertEqual([o["form_elo"] for o in out["options"]], [2.0, 0.0])
        older = qbs.for_model(out, "elo-1.5")
        self.assertEqual((older["elo"], older["options"][0]["elo"], out["elo"]), (2.0, 2.0, 0.0))
        self.assertEqual(out["options"][1]["elo"], -model.QB_CHANGE_ELO)

    def test_extra_effects_apply_once_and_match_the_probability(self):
        g = {**game("NE", "BUF", 13), "season": 2026}
        extra = {"clinch": -60.0, "injuries": 15.0, "age": -5.0, "workload": 1.0}
        for mix in (None, [(0.5, 0.0), (0.5, 0.0)]):
            p = model.make_prediction(model.EloEngine(), g, START, START, None, extra=extra, mix=mix)
            self.assertAlmostEqual(p["home_win_probability"], model.win_prob(model.HOME_FIELD_ELO - 49), places=4)
            self.assertEqual((p["drivers"]["clinch"], abs(p["qb_adjustment"])), (-60.0, 0.0))
        self.assertEqual(set(extra), set(model.EXTRA_NAMES))


if __name__ == "__main__":
    unittest.main()
