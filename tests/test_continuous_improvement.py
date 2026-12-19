"""Integrity checksums, extra error metrics and the weekly report. All game data here is synthetic test data."""
import copy
import importlib.util
import json
import sys
import tempfile
import unittest
from decimal import Decimal
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend/nfl-predictor"))
import integrity  # noqa: E402
import model  # noqa: E402

spec = importlib.util.spec_from_file_location("nfl_weekly_report", ROOT / "scripts/nfl_weekly_report.py")
report = importlib.util.module_from_spec(spec)
spec.loader.exec_module(report)

PICK = {"game_id": "2026_15_TEST_HOME", "model_version": "final", "engine": "elo-1.6", "home_win_probability": 0.6486,
        "projected_score": {"home": 22.0, "away": 18.1}, "created_at": "2026-12-13T16:00:00Z", "kickoff": "2026-12-13T18:00:00Z"}


def dynamo_round_trip(item):
    """What DynamoStore stores and all_predictions() returns."""
    stored = json.loads(json.dumps(item), parse_float=Decimal)
    return json.loads(json.dumps(stored, default=lambda d: float(d) if d % 1 else int(d)))


def game(gid, week, home, away, hs, ah, p_home=0.6, proj=(24.0, 20.0), status="final", pick=True, gtype="REG"):
    """Synthetic season_games entry (SYNTHETIC TEST DATA, not real results)."""
    pk = None
    if pick:
        pk = {"predicted_winner": home if p_home >= 0.5 else away, "win_probability": max(p_home, 1 - p_home),
              "home_win_probability": p_home, "projected_score": {"home": proj[0], "away": proj[1]}, "model_version": "elo-1.6"}
    out = {"game_id": gid, "week": week, "game_type": gtype, "home_team": home, "away_team": away, "status": status,
           "home_score": hs, "away_score": ah, "pick": pk, "grade": None}
    if status == "final" and pk and hs != ah:
        out["grade"] = {"correct": (hs > ah) == (p_home >= 0.5)}
    return out


def data(games):
    return {"season": 2026, "generated_at": "2026-12-16T00:00:00Z", "status": "ok", "model_version": "elo-1.6", "notices": [],
            "season_games": games, "evaluation": {"active": "elo-1.6", "min_games": 200,
                                                  "live": [{"model": "elo-1.6", "active": True, "games": 3},
                                                           {"model": "elo-1.4", "active": False, "games": 3, "status": "collecting"}]}}


class IntegrityTests(unittest.TestCase):
    def test_seal_survives_dynamodb_round_trip(self):
        self.assertEqual(integrity.verify(dynamo_round_trip(integrity.seal(PICK))), "ok")

    def test_edit_is_detected(self):
        sealed = dynamo_round_trip(integrity.seal(PICK))
        sealed["home_win_probability"] = 0.7
        self.assertEqual(integrity.verify(sealed), "mismatch")

    def test_old_picks_are_unsealed_not_failed(self):
        s = integrity.summary([PICK, integrity.seal(PICK)])
        self.assertEqual((s["ok"], s["unsealed"], s["mismatch"]), (1, 1, 0))

    def test_seal_does_not_change_the_pick(self):
        original = copy.deepcopy(PICK)
        integrity.seal(PICK)
        self.assertEqual(PICK, original)


class MetricTests(unittest.TestCase):
    def test_margin_rmse_and_signed_bias_use_home_minus_away(self):
        rows = [{"proj": {"home": 24, "away": 20}, "game": {"home_score": 20, "away_score": 20}},   # +4
                {"proj": {"home": 20, "away": 24}, "game": {"home_score": 30, "away_score": 20}}]   # -14
        e = model.score_error(rows)
        self.assertEqual(e["margin_mae"], 9.0)
        self.assertEqual(e["margin_bias"], -5.0)
        self.assertEqual(e["margin_rmse"], round(((16 + 196) / 2) ** 0.5, 1))
        self.assertEqual(e["home_mae"], 7.0)

    def test_calibration_error(self):
        recs = [{"p_home": 0.65, "outcome": 1.0}, {"p_home": 0.65, "outcome": 0.0}]
        self.assertAlmostEqual(model.score(recs)["calibration_error"], 0.15, places=4)
        self.assertIsNone(model.score([])["calibration_error"])


class WeeklyReportTests(unittest.TestCase):
    def setUp(self):
        self.games = [game("W1A", 1, "AAA", "BBB", 27, 20, 0.7), game("W1B", 1, "CCC", "DDD", 10, 24, 0.6),
                      game("W2A", 2, "AAA", "CCC", 17, 17, 0.55),               # tie
                      game("W2B", 2, "BBB", "DDD", 21, 14, pick=False),         # no pregame pick
                      game("W3A", 3, "AAA", "DDD", 0, 0, status="awaiting_result")]  # postponed or not final

    def test_missing_pick_is_coverage_not_a_miss(self):
        m = report.metrics([g for g in self.games if g["week"] == 2])
        self.assertEqual((m["missing_predictions"], m["incorrect"], m["ties"], m["coverage"]), (1, 0, 1, 0.5))
        self.assertIsNone(m["accuracy"])

    def test_season_to_date_uses_games_not_weekly_averages(self):
        r = report.build(data(self.games), 2026, 2, "REG")
        s = r["season_to_date"]
        self.assertEqual((s["games_final"], s["graded"], s["correct"], s["incorrect"], s["ties"]), (4, 3, 1, 1, 1))
        self.assertEqual(r["previous_week"]["week"], 1)

    def test_week_with_unfinished_game_is_provisional(self):
        self.assertFalse(report.complete([g for g in self.games if g["week"] == 3]))
        self.assertFalse(report.build(data(self.games), 2026, 3, "REG")["official"])

    def test_rerun_is_idempotent_and_corrections_make_a_revision(self):
        with tempfile.TemporaryDirectory() as d:
            out = Path(d)
            self.assertIsNotNone(report.main([self._write(d, self.games), "--out", d, "--week", "1"]) == 0)
            self.assertEqual(len(list(out.glob("*.json"))), 1)
            report.main([self._write(d, self.games), "--out", d, "--week", "1"])
            self.assertEqual(len(list(out.glob("*.json"))), 1)
            fixed = copy.deepcopy(self.games)
            fixed[0]["home_score"] = 30   # official score correction
            report.main([self._write(d, fixed), "--out", d, "--week", "1"])
            names = sorted(p.name for p in out.glob("*.json"))
            self.assertEqual(names, ["2026-reg-week01-r2.json", "2026-reg-week01.json"])

    def test_postseason_is_separate(self):
        games = self.games + [game("P1", 19, "AAA", "BBB", 20, 10, gtype="WC")]
        self.assertNotIn(19, report.weeks(data(games), "REG"))
        self.assertIn(19, report.weeks(data(games), "POST"))

    def test_markdown_never_shows_missing_values_as_zero(self):
        r = report.build(data(self.games), 2026, 2, "REG")
        r["generated_at"] = "2026-12-16T00:00:00Z"
        text = report.markdown(r)
        self.assertIn("| Accuracy | n/a |", text)
        self.assertIn(report.MISSING, text)

    def _write(self, d, games):
        p = Path(d) / "data.json.in"
        p.write_text(json.dumps(data(games)))
        return str(p)

    def test_fixture_from_live_page_builds(self):
        fx = json.loads((ROOT / "web/tests/fixtures/nfl-full.json").read_text())
        wk = max(g["week"] for g in fx["season_games"])
        r = report.build(fx, fx["season"], wk, "REG")
        self.assertEqual(r["week_metrics"]["games_final"], sum(1 for g in fx["season_games"] if g["week"] == wk))


if __name__ == "__main__":
    unittest.main()
