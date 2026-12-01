import json
import sys
import unittest
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/nfl-predictor"))
import feeds  # noqa: E402
import model  # noqa: E402
import news  # noqa: E402
import review  # noqa: E402

NOW = datetime(2026, 12, 1, 5, tzinfo=timezone.utc)
ESPN, YAHOO = feeds.FEEDS


def rss(*items):
    body = "".join(f"<item><title>{t}</title><link>{u}</link><pubDate>{d}</pubDate>{x}</item>" for t, u, d, x in items)
    return f"<rss><channel>{body}</channel></rss>".encode()


def entry(title="Browns name Smith QB1", url="https://www.espn.com/a", date="Mon, 30 Nov 2026 23:00:00 EST", extra=""):
    return title, url, date, extra


class Store:
    def __init__(self):
        self.meta = {}

    def get_meta(self, key):
        return json.loads(json.dumps(self.meta.get(key)))

    def put_meta(self, key, value):
        self.meta[key] = value


class Feeds(unittest.TestCase):
    def test_keeps_the_full_headline_time_and_outlet(self):
        title = "Browns name Smith QB1 " + "x" * 250
        item = feeds.parse(rss(entry(title)), ESPN, NOW)[0]
        self.assertEqual((item["title"], item["seen_at"], item["outlet"]), (title, "2026-12-01T04:00:00Z", "ESPN"))
        double = entry("Browns&amp;#39; QB injured", "https://sports.yahoo.com/a", extra="<source>USA TODAY Sports</source>")
        item = feeds.parse(rss(double), YAHOO, NOW)[0]
        self.assertEqual((item["title"], item["outlet"]), ("Browns' QB injured", "USA TODAY Sports via Yahoo Sports"))

    def test_rejects_other_sites_old_future_and_excluded_items(self):
        bad = [entry(url=u) for u in ("http://www.espn.com/a", "https://espn.com.example.org/a", "javascript:alert(1)", "https://[bad")]
        bad += [entry(date=d) for d in ("Mon, 23 Nov 2026 23:00:00 EST", "Wed, 02 Dec 2026 23:00:00 EST", "unknown")]
        bad += [entry("Browns QB1 betting odds"), entry("A quarterback is injured")]
        self.assertEqual(feeds.parse(rss(*bad), ESPN, NOW), [])

    def test_rejects_unsafe_or_empty_feeds(self):
        for body in (b'<!DOCTYPE x [<!ENTITY a "b">]><rss/>', b"<rss><channel/></rss>", b"<html>"):
            with self.assertRaises((ValueError, SyntaxError)):
                feeds.parse(body, ESPN, NOW)

    def test_one_failed_feed_does_not_affect_the_other(self):
        store, down = Store(), set()

        def fetch(url, *args, **kw):
            if url in down:
                raise RuntimeError("down")
            return rss(entry(url=f"https://www.{ESPN['host'] if url == ESPN['url'] else YAHOO['host']}/a")), {}

        feeds.load("ua", fetch, NOW, store)
        down.add(ESPN["url"])
        espn, yahoo = feeds.load("ua", fetch, NOW + timedelta(hours=2), store)["status"]
        self.assertEqual((espn["available"], espn["failed"], espn["checked_at"]), (True, True, model.iso(NOW)))
        self.assertEqual((yahoo["failed"], yahoo["checked_at"]), (False, model.iso(NOW + timedelta(hours=2))))
        late = feeds.load("ua", fetch, NOW + timedelta(hours=25), store)
        self.assertEqual((late["status"][0]["available"], late["status"][0]["checked_at"]), (False, None))

    def test_coverage_stays_separate_and_outlets_are_limited(self):
        items = [{**feeds.parse(rss(entry(f"Browns QB {i} injured")), ESPN, NOW)[0]} for i in range(6)]
        games = [{"game_id": "G", "home": "CLE", "away": "CIN"}, {"game_id": "H", "home": "NE", "away": "BUF"}]
        feed = {"items": items, "checked_at": model.iso(NOW), "status": []}
        out = feeds.add_to_games({"checked_at": {}, "by_game": {}}, games, feed)
        self.assertEqual((len(out["by_game"]["G"]), out["by_game"]["H"]), (feeds.PER_OUTLET, []))
        gdelt = out["status"][-1]
        self.assertEqual((len(out["checked_at"]), gdelt["games_checked"], gdelt["available"]), (2, 0, False))


class QbNews(unittest.TestCase):
    def alert(self, title, depth="2026-11-30T07:00:00Z", names=("Deshaun Watson",)):
        return feeds.qb_alert("CLE", feeds.parse(rss(entry(title)), ESPN, NOW), list(names), depth)

    def test_only_newer_clear_single_team_qb_reports_count(self):
        self.assertEqual(self.alert("Browns name Smith QB1")["outlets"], ["ESPN"])
        self.assertIsNotNone(self.alert("Browns say Watson needs surgery"))
        for title in ("Sources: Browns to start QB Smith", "Browns QB could be out for weeks", "Browns, Bengals QB injured",
                      "Browns linebacker Jones has knee surgery"):
            self.assertIsNone(self.alert(title), title)
        self.assertIsNone(self.alert("Browns name Smith QB1", "2026-12-01T04:30:00Z"))

    def test_news_is_never_a_model_input(self):
        self.assertEqual(news.factor_for("lineup", "Browns name Smith QB1"), ("Starting QB", False))


class Review(unittest.TestCase):
    g = {"game_id": "G", "home": "NE", "away": "BUF", "home_score": 20, "away_score": 24}

    def test_facts_use_player_ids_and_leave_missing_data_unknown(self):
        self.assertEqual(review.describe({"predicted_winner": "NE"}, self.g, {}, {}),
                         {"close": True, "turnover_margin": None, "wrong_qb": None})
        record = {"qb": {"home": {"assumed": "Gardner Minshew", "assumed_id": "A"}, "away": {"assumed": "Allen", "assumed_id": "B"}}}
        rows = {"G": {"NE": {"passing_interceptions": "2"}, "BUF": {"rushing_fumbles_lost": "1"}}}
        actual = {"home": ("A", "Gardner Minshew II"), "away": ("C", "Backup")}
        out = review.describe({"predicted_winner": "NE", "record": record}, self.g, rows, actual)
        self.assertEqual((out["turnover_margin"], out["wrong_qb"]), (-1, ["BUF: assumed Allen, but Backup started"]))

    def test_summary_compares_misses_with_correct_picks(self):
        def item(correct):
            return {"correct": correct, "win_probability": 0.7, "close": True, "turnover_margin": -1, "wrong_qb": None, "backup_qb": None}

        s = review.summarize([item(True)] * 70 + [item(False)] * 30 + [item(None)])
        self.assertEqual((s["games"], s["expected_misses"], s["verdict"]), (100, 30.0, "expected"))
        self.assertEqual((s["misses"]["close"], s["correct"]["close"], s["misses"]["wrong_qb"]["known"]), (30, 70, 0))
        self.assertEqual(review.summarize([item(True)] * 40 + [item(False)] * 60)["verdict"], "more")
        self.assertEqual(review.summarize([item(False)] * 5)["verdict"], "too_few")

    def test_similar_games_need_enough_past_games(self):
        g = {"season": 2025, "home_score": 1, "away_score": 0}
        rows = [{"game": g, "p_home": 0.6}] * 60 + [{"game": {**g, "season": 2026}, "p_home": 0.6}]
        self.assertEqual(review.similar_games(rows, 2026, 0.6)["games"], 60)
        self.assertIsNone(review.similar_games(rows[:10], 2026, 0.6)["rate"])


if __name__ == "__main__":
    unittest.main()
