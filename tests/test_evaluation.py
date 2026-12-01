import copy
import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path
from unittest import mock

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "backend/nfl-predictor"))
import benchmarks  # noqa: E402
import evaluate  # noqa: E402
import model  # noqa: E402
import quarterbacks  # noqa: E402
import runs  # noqa: E402
import variants  # noqa: E402

KICK = datetime(2026, 12, 6, 18, tzinfo=timezone.utc)


class Store:
    def __init__(self):
        self.meta = {}

    def get_meta(self, key):
        return json.loads(json.dumps(self.meta.get(key)))

    def put_meta(self, key, value):
        self.meta[key] = json.loads(json.dumps(value))


class Runs(unittest.TestCase):
    def save(self, store, minutes, state=None):
        return runs.save(store, "G", KICK, KICK - timedelta(minutes=minutes), state or {"p": 0.6}, {"results": "R1"})

    def log(self, store):
        return runs.unpack(store.get_meta(runs.key("G")))

    def test_adds_every_run_and_keeps_earlier_ones(self):
        store = Store()
        self.save(store, 180)
        before = copy.deepcopy(self.log(store))
        self.save(store, 120)
        self.save(store, 60, {"p": 0.7})
        after = self.log(store)
        self.assertEqual(len(after["runs"]), 3)
        self.assertEqual(after["runs"][:1], before["runs"])
        self.assertEqual(after["states"], [{"p": 0.6}, {"p": 0.7}])
        self.assertEqual([after["states"][r[1]]["p"] for r in after["runs"]], [0.6, 0.6, 0.7])

    def test_never_saves_near_or_after_kickoff(self):
        store = Store()
        for minutes in (5.9, 0, -60):
            self.assertIsNone(self.save(store, minutes))
        self.assertEqual(store.meta, {})
        self.assertTrue(self.save(store, 6))
        # The Lambda stops after 5 minutes, so the cutoff must be longer.
        self.assertGreater(runs.MARGIN, timedelta(minutes=5))

    def test_an_older_or_repeated_run_is_not_added(self):
        store = Store()
        self.save(store, 60)
        self.save(store, 60, {"p": 0.9})
        self.save(store, 90, {"p": 0.9})
        self.assertEqual(self.log(store)["states"], [{"p": 0.6}])

    def test_failed_or_damaged_read_never_overwrites_the_log(self):
        store = Store()
        self.save(store, 180)
        saved = dict(store.meta)
        with mock.patch.object(store, "get_meta", side_effect=RuntimeError("down")):
            self.assertIs(self.save(store, 60), False)
        self.assertEqual(store.meta, saved)
        store.meta[runs.key("G")] = {"z": "damaged"}
        self.assertIs(self.save(store, 60), False)
        self.assertEqual(store.meta[runs.key("G")], {"z": "damaged"})


class Evidence(unittest.TestCase):
    GOOD = {"games": 1000, "log_loss_gain": 0.004, "range": [0.001, 0.007], "brier_gain": 0.001, "accuracy_change": 0.0}

    def test_ranges_are_wide_for_few_games(self):
        few, many = evaluate.wilson(7, 10), evaluate.wilson(700, 1000)
        self.assertGreater(few[1] - few[0], 4 * (many[1] - many[0]))
        self.assertIsNone(evaluate.wilson(0, 0))
        self.assertLess(evaluate.wilson(10, 10)[0], 1)

    def test_paired_comparison_uses_the_same_games(self):
        c = evaluate.paired([(0.6, 0.7, 1.0), (0.6, 0.5, 0.0)] * 50)
        self.assertGreater(c["range"][0], 0)
        self.assertGreater(c["brier_gain"], 0)
        same = evaluate.paired([(0.6, 0.6, 1.0)] * 10)
        self.assertEqual((same["log_loss_gain"], same["range"]), (0, [0, 0]))
        self.assertIsNone(evaluate.paired([(0.6, 0.7, 1.0)])["range"])
        self.assertIsNone(evaluate.paired([(0.6, 0.7, 0.5)] * 3)["accuracy_change"])

    def test_every_rule_must_pass(self):
        self.assertTrue(evaluate.gate(self.GOOD, self.GOOD, self.GOOD)["passed"])
        for part, change in ((0, {"log_loss_gain": 0.0009}), (1, {"games": 199}), (1, {"range": [-0.0001, 0.01]}),
                             (1, {"range": [0, 0.01]}), (1, {"brier_gain": -0.0001}), (1, {"accuracy_change": -0.011}),
                             (2, {"log_loss_gain": -0.0001}), (2, {"log_loss_gain": None})):
            parts = [dict(self.GOOD) for _ in range(3)]
            parts[part].update(change)
            self.assertFalse(evaluate.gate(*parts)["passed"], (part, change))

    def test_live_results_need_200_games_and_never_change_the_active_model(self):
        row = {"models": {"a": 0.6, "b": 0.7}, "outcome": 1.0}
        other = {"models": {"a": 0.6, "b": 0.5}, "outcome": 0.0}
        active = variants.ACTIVE
        for games, status in ((198, "collecting"), (200, "review")):
            b = evaluate.live([row, other] * (games // 2), "a", ["a", "b"])[1]
            self.assertEqual((b["games"], b["status"]), (games, status))
        self.assertEqual(evaluate.live([row, other] * 100, "b", ["a", "b"])[0]["status"], "keep_current")
        self.assertEqual(variants.ACTIVE, active)
        self.assertEqual(evaluate.live([{"models": {}, "outcome": 1.0}], "a", ["a"])[0]["games"], 0)

    def test_a_bad_week_or_small_group_is_not_a_pattern(self):
        def rows(n, misses):
            return [{"backup_qb": True, "wrong_qb": None, "uncertain": None, "old_injuries": None, "qb_news": None,
                     "form": None, "picked_home": True, "win_probability": 0.65, "correct": i >= misses} for i in range(n)]

        def status(n, misses):
            return evaluate.patterns(rows(n, misses))[0]["status"]

        self.assertEqual((status(16, 16), status(40, 18), status(40, 30)), ("too_few", "normal", "investigate"))
        # Details that were not saved are left out.
        self.assertEqual(evaluate.patterns(rows(40, 30))[3]["games"], 0)


class Models(unittest.TestCase):
    EFFECTS = {"clinch": -60.0, "injuries": 15.0, "age": -5.0, "workload": 1.0}

    def test_each_model_uses_only_its_own_factors(self):
        self.assertEqual(variants.extra(self.EFFECTS), {"clinch": -60.0, "injuries": 15.0})
        self.assertEqual(variants.extra(self.EFFECTS, "elo-1.4"), {})
        self.assertEqual(variants.extra(self.EFFECTS, "elo-1.5"), self.EFFECTS)
        qb = {"available": True, "change_elo": -10.0, "form_elo": 4.0, "elo": -10.0, "options": []}
        self.assertEqual([quarterbacks.for_model(qb, n)["elo"] for n in variants.MODELS], [-10.0, -6.0, -10.0])
        self.assertEqual(qb["elo"], -10.0)

    def test_one_line_rollback(self):
        with mock.patch.object(variants, "ACTIVE", "elo-1.4"):
            self.assertEqual(variants.extra(self.EFFECTS), {})
            self.assertFalse(variants.uses("clinch"))

    def test_active_model_is_documented(self):
        self.assertIn(variants.ACTIVE, variants.MODELS)
        self.assertEqual(model.MODEL_VERSION, variants.ACTIVE)
        log, history = (ROOT / "MODEL_LOG.md").read_text(), {h["version"] for h in model.MODEL_HISTORY}
        for name in variants.MODELS:
            self.assertIn(f"| {name} |", log)
            self.assertIn(name, history)
        self.assertRegex(log, rf"\| {variants.ACTIVE} \|.*\*\*Active\.")


class Benchmarks(unittest.TestCase):
    game = {"game_id": "G", "home": "NE", "away": "BUF", "kickoff": KICK}

    def source(self, **prediction):
        return [{"name": "Example", "url": "https://example.com", "load": lambda fetch, ua: {"G": prediction}}]

    def collect(self, store, minutes, **prediction):
        benchmarks.collect([self.game], "ua", None, KICK - timedelta(minutes=minutes), store, self.source(**prediction))
        return (store.meta.get(benchmarks.CACHE_KEY) or {}).get("Example", {}).get("G")

    def test_latest_pregame_forecast_is_kept_unchanged_after_kickoff(self):
        store = Store()
        self.collect(store, 120, pick="NE", home_probability=0.6)
        kept = self.collect(store, 60, pick="NE", home_probability=0.65)
        self.assertEqual(kept["home_probability"], 0.65)
        for minutes in (5, -200):
            self.assertEqual(self.collect(store, minutes, pick="BUF", home_probability=0.1), kept)

    def test_bad_forecasts_are_rejected(self):
        for p in ({"pick": "KC"}, {"pick": "NE", "home_probability": 1.2}, {"pick": "NE", "home_probability": 0.3}):
            self.assertIsNone(self.collect(Store(), 60, **p))
        self.assertIsNone(self.collect(Store(), 60, pick="NE")["home_probability"])

    def test_scores_only_shared_pregame_forecasts(self):
        store = Store()
        self.collect(store, 60, pick="NE")
        row = {"game_id": "G", "kickoff": model.iso(KICK), "correct": False, "actual_winner": "NE",
               "home_win_probability": 0.4, "outcome": 1.0}
        out = benchmarks.compare([row, {**row, "game_id": "H"}], store, self.source())["sources"][0]
        self.assertEqual((out["games"], out["source_correct"], out["our_correct"]), (1, 1, 0))
        self.assertIsNone(out["probabilities"]["log_loss_gain"])
        # If the game moved earlier, the saved forecast may have come after kickoff.
        moved = {**row, "kickoff": model.iso(KICK - timedelta(hours=2))}
        self.assertEqual(benchmarks.compare([moved], store, self.source())["sources"][0]["games"], 0)

    def test_no_source_means_no_comparison(self):
        out = benchmarks.compare([], Store())
        self.assertEqual((benchmarks.SOURCES, out["sources"]), ((), []))
        self.assertTrue(all(r["reason"] for r in out["checked"]["results"]))


if __name__ == "__main__":
    unittest.main()
