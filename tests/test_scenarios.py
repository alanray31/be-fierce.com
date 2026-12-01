import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/nfl-predictor"))
import availability  # noqa: E402
import evidence  # noqa: E402
import model  # noqa: E402
import quarterbacks as qbs  # noqa: E402
import team_context  # noqa: E402
import timeline  # noqa: E402

KICK = datetime(2026, 12, 6, 18, tzinfo=timezone.utc)
DEPTH = {"NE": [{"id": "A", "name": "Starter"}, {"id": "B", "name": "Backup"}, {"id": "C", "name": "Third"}]}
EVIDENCE = {"available": True, "league": 0.0, "seasons": [2025, 2026], "players": {
    "A": {"dropbacks": 900, "epa": 90, "teams": {"NE": 900}, "last": [2026, 12]},
    "B": {"dropbacks": 300, "epa": 30, "teams": {"NE": 20}, "last": [2025, 18]},
    "C": {"dropbacks": 40, "epa": -20, "teams": {"NE": 40}, "last": [2026, 3]}}}


def situation(status=None, practice=None, week=13, starts="AAAA", roster=None, extra=()):
    tracker = model.QBTracker()
    tracker.starts["NE"] = list(starts)
    players = [{"gsis_id": "A", "status": status, "practice": practice}, *extra]
    q = qbs.situation("NE", 13, DEPTH, {"week": week, "players": players}, tracker, list(starts),
                      {"A": "Starter", "X": "Old starter"}, (roster or {}).get, {})
    return qbs.add_numbers("NE", q, tracker, EVIDENCE, 2026)


SETTLED = {"available": True, "uncertain": False, "elo": 0.0}


class Scenarios(unittest.TestCase):
    def test_settled_starter_has_no_scenarios(self):
        q = situation()
        self.assertEqual((q["uncertain"], q["options"], qbs.combine(q, SETTLED)), (False, [], ("standard", None)))

    def test_questionable_uses_a_rate_only_with_enough_cases(self):
        for practice, kind in (("Full Participation in Practice", "weighted"), ("Limited Participation", "weighted"),
                               (None, "weighted"), ("Did Not Participate In Practice", "conditional")):
            with self.subTest(practice):
                q = situation("Questionable", practice)
                self.assertEqual([o["role"] for o in q["options"]], ["starter", "backup"])
                self.assertEqual(qbs.combine(q, SETTLED)[0], kind)
        mix = qbs.combine(situation("Questionable", "Limited"), situation("Questionable", "Full"))[1]
        self.assertEqual(len(mix), 4)
        self.assertAlmostEqual(sum(w for w, _ in mix), 1)

    def test_rate_needs_the_previous_starter(self):
        self.assertIsNone(situation("Questionable", "Limited", starts="AAAB")["start_rate"])

    def test_doubtful_is_not_out(self):
        q = situation("Doubtful")
        self.assertEqual(q["projected"], "Backup")
        self.assertEqual([o["basis"] for o in q["options"]], ["assumption"] * 2)
        self.assertEqual(qbs.combine(q, SETTLED)[0], "conditional")

    def test_only_current_out_or_a_roster_move_rules_out(self):
        for q in (situation("Out"), situation(roster={"A": "RES"})):
            self.assertEqual([(o["basis"], o["role"]) for o in q["options"]],
                             [("ruled_out", "starter"), ("projected", "backup")])
            self.assertFalse(q["uncertain"])
        old = situation("Out", week=12)
        self.assertEqual((old["projected"], old["uncertain"]), ("Starter", True))
        self.assertIsNone(old["options"][0]["game_status"])

    def test_missed_practice_is_uncertain_not_out(self):
        q = situation(None, "Did Not Participate In Practice")
        self.assertEqual((q["projected"], qbs.combine(q, SETTLED)[0]), ("Starter", "conditional"))

    def test_depth_chart_conflict_shows_both(self):
        q = situation(starts="AAAB")
        self.assertEqual([o["player"] for o in q["options"]], ["Starter", "Backup"])
        self.assertIn("recorded as the last game's starter", q["uncertain_reason"])

    def test_usual_starter_stays_open_until_ruled_out(self):
        depth = {"NE": [DEPTH["NE"][1], DEPTH["NE"][2], DEPTH["NE"][0]]}
        tracker = model.QBTracker()
        tracker.starts["NE"] = list("AAAB")

        def run(status, week=13):
            return qbs.situation("NE", 13, depth, {"week": week, "players": [{"gsis_id": "A", "status": status}]},
                                 tracker, list("AAAB"), {"A": "Starter"}, {}.get, {})
        q = run(None)
        self.assertEqual([o["player"] for o in q["options"]], ["Backup", "Starter"])
        self.assertEqual((q["uncertain"], q["start_rate"]), (True, None))
        q = run("Out")
        self.assertEqual([(o["player"], o["basis"]) for o in q["options"]],
                         [("Starter", "ruled_out"), ("Backup", "projected")])

    def test_effect_scales_with_recent_starts(self):
        effects = []
        for starts in ("AAAA", "AAAB", "AABB", "BBBB"):
            tracker = model.QBTracker()
            tracker.starts["NE"] = list(starts)
            effects.append(qbs.change_elo("NE", "B", tracker, EVIDENCE, 2026))
        self.assertEqual(effects, sorted(effects))
        self.assertEqual(effects[-1], 0)

    def test_usual_starter_gets_half_the_base_penalty(self):
        tracker = model.QBTracker()
        tracker.starts["NE"], tracker.by_season[2026, "NE"] = list("AABB"), list("AAAABB")
        self.assertEqual(tracker.penalty_share("NE", 2026, "A"), 0.25)
        self.assertEqual(tracker.penalty_share("NE", 2026, "B"), 0.5)
        self.assertEqual(tracker.penalty_share("NE", 2027, "A"), 0.5)

    def test_listed_starter_without_dropbacks_is_corrected_and_reported(self):
        g = {"game_id": "G", "season": 2026, "week": 12, "home": "NE", "away": "BUF", "played": True, "home_qb_id": "A",
             "home_qb_name": "Starter", "away_qb_id": "Z", "away_qb_name": "Z"}
        row = {"game_id": "G", "team": "NE", "position": "QB", "player_id": "B", "player_display_name": "Backup",
               "attempts": "22", "sacks_suffered": "2"}
        fixed, conflicts = qbs.correct_starters([g], [row])
        self.assertEqual((fixed[0]["home_qb_id"], fixed[0]["away_qb_id"], g["home_qb_id"]), ("B", "Z", "A"))
        self.assertEqual((conflicts[0]["listed"], conflicts[0]["used"], conflicts[0]["dropbacks"]), ("Starter", "Backup", 24))
        self.assertEqual(qbs.correct_starters([g], []), ([g], []))

    def test_missing_depth_chart_is_conditional(self):
        q = qbs.situation("KC", 13, DEPTH, None, model.QBTracker(), [], {}, {}.get, {})
        self.assertEqual(qbs.combine(q, SETTLED), ("conditional", None))

    def test_backups_get_different_effects(self):
        tracker = model.QBTracker()
        tracker.starts["NE"] = list("AAAA")
        good, poor = (qbs.change_elo("NE", x, tracker, EVIDENCE, 2026) for x in "BC")
        self.assertGreater(good, poor)
        self.assertEqual(qbs.change_elo("NE", "A", tracker, EVIDENCE, 2026), 0)
        self.assertEqual(qbs.change_elo("NE", "C", tracker, {"available": False}, 2026), -model.QB_CHANGE_ELO)
        self.assertTrue(qbs.describe("NE", "C", tracker, EVIDENCE)["small_sample"])
        self.assertFalse(qbs.describe("NE", "B", tracker, EVIDENCE)["small_sample"])

    def test_missing_season_stats_are_not_replaced_by_old_ones(self):
        e = qbs.load_evidence(2026, [], 2025, True, "ua", None, None)
        self.assertFalse(e["available"])


class Forecast(unittest.TestCase):
    g = {"game_id": "G", "season": 2026, "week": 13, "game_type": "REG", "home": "NE", "away": "BUF",
         "kickoff": KICK, "neutral": False, "home_rest": 7, "away_rest": 7}

    def test_weighted_probability_margin_and_pick_agree(self):
        mix = [(0.3, 0.0), (0.7, -120.0)]
        p = model.make_prediction(model.EloEngine(), self.g, KICK, KICK, None, forecast_type="weighted", mix=mix)
        want = sum(w * model.win_prob(model.HOME_FIELD_ELO + x) for w, x in mix)
        self.assertAlmostEqual(p["home_win_probability"], want, places=4)
        self.assertEqual(p["expected_margin_home"] > 0, p["predicted_winner"] == "NE")
        self.assertTrue(p["uncertain"])

    def test_log_loss_and_empty_score(self):
        s = model.score([{"p_home": 0.8, "outcome": 1.0}, {"p_home": 0.8, "outcome": 0.0}])
        self.assertAlmostEqual(s["log_loss"], 0.9163, places=4)
        self.assertIsNone(model.score([])["log_loss"])

    def test_backup_games_use_actual_starters(self):
        self.assertFalse(model.backup_started([], "A"))
        self.assertFalse(model.backup_started(list("AA"), "A"))
        self.assertTrue(model.backup_started(list("AAAB"), "B"))
        self.assertTrue(model.backup_started(list("AAAB"), "A"))
        self.assertIsNone(model.backup_started(list("AA"), ""))


class Availability(unittest.TestCase):
    g = {"home": "NE", "away": "BUF", "week": 13, "kickoff": KICK}

    def rosters(self, minutes_before, status="INA", week=13):
        return {"source_updated": model.iso(KICK - timedelta(minutes=minutes_before)),
                "teams": {"NE": {"week": week, "now": {"A": {"status": status}}}}}

    def test_inactives_need_a_current_late_update(self):
        for minutes, week, state in ((80, 13, "confirmed"), (100, 13, "unavailable"), (80, 12, "unavailable")):
            got = availability.inactive("NE", "A", self.g, self.rosters(minutes, week=week))
            self.assertEqual(got["state"], state)

    def test_practice_status_and_inactive_stay_separate(self):
        row = {"gsis_id": "A", "name": "Starter", "position": "QB", "injury": "Knee", "status": None, "practice": "Limited"}
        for week, state in ((13, "current"), (12, "not_recent")):
            injuries = {"available": True, "reports": {"NE": {"week": week, "players": [row]}}}
            got = availability.build(self.g, "home", injuries, {}, {}, lambda pid: "key player")
            self.assertEqual(got["state"], state)
            p = got["players"][0]
            self.assertEqual((p["practice"], p["game_status"], p["inactive"]["value"]), ("Limited", None, None))


class History(unittest.TestCase):
    def out(self, p, name="A", current=True, absences=()):
        return {"game_id": "G", "kickoff": model.iso(KICK), "home_team": "NE", "away_team": "BUF", "weather": {},
                "current": {"home_win_probability": p, "predicted_winner": "NE" if p >= .5 else "BUF",
                            "engine": "elo-1.4", "data_as_of": {"results": "R1"}},
                "context": {"qb": {"home": {"available": True, "projected": name, "elo": 0}},
                            "injury_current": {"home": current, "away": current},
                            "key_absences": {"home": list(absences)}}}

    def test_forecast_changes_name_only_proven_causes(self):
        trail = {}
        now = KICK - timedelta(hours=10)
        timeline.update_trail(trail, self.out(.60), now)
        timeline.update_trail(trail, self.out(.603), now)
        self.assertEqual(trail["G"].get("log", []), [])
        timeline.update_trail(trail, self.out(.40, "B"), now)
        timeline.update_trail(trail, self.out(.45, "B"), now)
        log = trail["G"]["log"]
        self.assertEqual(log[0]["causes"], ["NE QB assumption changed from A to B"])
        self.assertEqual((log[0]["pick_before"], log[0]["pick_after"]), ("NE", "BUF"))
        self.assertEqual(log[1]["causes"], [])
        self.assertIn("do not show why", log[1]["text"])

    def test_old_injury_report_is_neither_new_nor_cleared(self):
        now = KICK - timedelta(hours=10)
        fact = "NE Out: Player (WR)"
        trail = {"G": {"points": [[model.iso(now), .6]], "facts": [fact], "events": [[model.iso(now), "new", fact]]}}
        t = timeline.update_trail(trail, self.out(.6, current=False), now)
        self.assertFalse(any("Out:" in e[2] for e in t["events"]))

    def test_results_are_saved_once_and_corrections_keep_the_first(self):
        class Store:
            meta, writes = {}, 0

            def get_meta(self, k):
                return self.meta.get(k)

            def put_meta(self, k, v):
                self.meta[k], self.writes = v, self.writes + 1

        store = Store()
        row = {"game_id": "G", "season": 2026, "created_at": "2026-12-06T16:00:00Z", "away_score": 10, "home_score": 20,
               "actual_winner": "NE", "correct": True}
        trails = {"G": {"log": [{"at": "2026-12-06T15:00:00Z"}, {"at": "2026-12-06T17:00:00Z"}]}}
        saved = evidence.save_results(store, 2026, [row], trails, "T1")
        self.assertEqual(saved["G"]["late_updates"], [{"at": "2026-12-06T17:00:00Z"}])
        evidence.save_results(store, 2026, [row], {}, "T2")
        self.assertEqual((store.writes, saved["G"]["recorded_at"]), (1, "T1"))
        saved = evidence.save_results(store, 2026, [{**row, "home_score": 21}], {}, "T3")
        self.assertEqual((saved["G"]["home_score"], saved["G"]["first"]["home_score"]), (21, 20))

    def test_failed_read_never_overwrites_results(self):
        class Broken:
            def get_meta(self, k):
                raise RuntimeError("down")

            def put_meta(self, k, v):
                raise AssertionError("must not write")

        self.assertEqual(evidence.save_results(Broken(), 2026, [], {}, "T"), {})


class TeamContext(unittest.TestCase):
    def test_no_evidence_means_unavailable_and_no_adjustment(self):
        news = [{"category": "coaching", "verification": "unconfirmed", "teams": ["NE"], "title": "x", "outlet": "y",
                 "seen_at": "z", "url": "https://example.com"}]
        c = team_context.build("NE", [], 2026, {}, {"state": "unknown", "players": []}, None, news, [], {})
        self.assertEqual((c["available"], c["elo"], c["reports"]), (False, 0.0, []))


if __name__ == "__main__":
    unittest.main()
