import json
import sys
import unittest
import urllib.error
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "backend/nfl-predictor"))
import handler_impl as h  # noqa: E402
import model  # noqa: E402
import news  # noqa: E402
import timeline  # noqa: E402

KICK = datetime(2026, 12, 6, 18, tzinfo=timezone.utc)


def game(gid="G1", away="BUF", home="NE", **kw):
    return {"game_id": gid, "away": away, "home": home, "kickoff": KICK, "roof": "outdoors",
            "stadium_id": "BOS00", **kw}


class Store:
    def __init__(self):
        self.meta = {}

    def get_meta(self, key):
        return json.loads(json.dumps(self.meta.get(key)))

    def put_meta(self, key, value):
        self.meta[key] = value


class Weather(unittest.TestCase):
    def setUp(self):
        self.store, self.calls, self.down = Store(), [], False

    def fetch(self, url, *args, **kw):
        self.calls.append(url)
        if self.down:
            raise RuntimeError("down")
        if "/points/" in url:
            return json.dumps({"properties": {"forecastHourly": "https://hourly"}}).encode(), {}
        period = {"startTime": "2026-12-06T18:00:00+00:00", "endTime": "2026-12-06T19:00:00+00:00",
                  "temperature": 25, "windSpeed": "20 mph", "shortForecast": "Snow"}
        return json.dumps({"properties": {"periods": [period]}}).encode(), {}

    def run_at(self, hours_before, g=None):
        g = g or game()
        return h.pregame_weather([g], g["kickoff"] - timedelta(hours=hours_before), "ua", self.store, self.fetch)["G1"]

    def test_no_requests_before_the_pregame_window(self):
        for hours in (150, 24, 3.1):
            self.assertTrue(self.run_at(hours)["pending"])
        self.assertEqual(self.calls, [])

    def test_fetches_once_then_reuses_the_forecast(self):
        first = self.run_at(3)
        self.assertEqual(first["temperature_f"], 25)
        self.assertEqual(len(self.calls), 2)
        self.down = True
        self.assertEqual([self.run_at(2), self.run_at(1)], [first, first])
        self.assertEqual(len(self.calls), 2)

    def test_retries_only_after_a_failure(self):
        self.down = True
        self.assertFalse(self.run_at(2.9)["available"])
        self.down = False
        self.assertTrue(self.run_at(1.9)["available"])

    def test_rescheduled_game_gets_a_new_forecast(self):
        self.run_at(2)
        self.assertTrue(self.run_at(20, game(kickoff=KICK + timedelta(days=1)))["pending"])

    def test_indoor_games_make_no_requests(self):
        self.assertFalse(self.run_at(1, game(roof="dome"))["applicable"])
        self.assertEqual(self.calls, [])


class WeatherFeed(unittest.TestCase):
    def out(self, temp=None):
        weather = {"available": False} if temp is None else {
            "available": True, "temperature_f": temp, "summary": "Snow", "wind": "20 mph"}
        return {"game_id": "G1", "kickoff": model.iso(KICK), "home_team": "NE", "away_team": "BUF",
                "current": {"home_win_probability": 0.5}, "context": {}, "weather": weather}

    def test_posts_at_most_one_pregame_update(self):
        early = model.iso(KICK - timedelta(hours=30))
        trail = {"G1": {"points": [[early, 0.5]], "facts": ["Weather: old"],
                        "events": [[early, "new", "Weather: old"]]}}
        t = timeline.update_trail(trail, self.out(), KICK - timedelta(hours=20))
        self.assertEqual((t["events"], t["facts"]), ([], []))
        for hours, temp in ((2.5, 25), (1.5, 20), (0.5, 60)):
            t = timeline.update_trail(trail, self.out(temp), KICK - timedelta(hours=hours))
        self.assertEqual([e[1:] for e in t["events"]], [["new", "Weather: 25°F, Snow, wind 20 mph"]])


class News(unittest.TestCase):
    games = [game(f"G{i}", a, b) for i, (a, b) in enumerate(
        [("BUF", "NE"), ("KC", "LA"), ("DAL", "SEA"), ("GB", "NO"), ("MIA", "DEN"), ("SF", "NYG")])]

    def setUp(self):
        self.store, self.calls, self.limited = Store(), 0, set()
        self.now = KICK - timedelta(days=2)

    def fetch(self, url, *args, **kw):
        self.calls += 1
        if self.calls in self.limited:
            raise RuntimeError("HTTP 429") from urllib.error.HTTPError(url, 429, "", None, None)
        return b'{"articles": []}', {}

    def load(self, hours=0):
        return h.load_news(self.games, "ua", self.fetch, self.now + timedelta(hours=hours), self.store,
                           {"sleep": lambda s: None, "clock": lambda: 0})

    def test_keeps_successful_checks_when_others_fail(self):
        self.limited = {2}
        self.assertEqual(set(self.load()["checked_at"]), {"G0", "G1", "G4", "G5"})

    def test_stops_after_repeated_rate_limits(self):
        self.limited = {1, 2}
        res = self.load()
        self.assertEqual((self.calls, res["available"], res["fetched_at"]), (2, False, None))

    def test_next_run_requests_only_missing_games(self):
        self.limited = {2}
        self.load()
        self.calls, self.limited = 0, set()
        res = self.load(1)
        self.assertEqual(self.calls, 1)
        self.assertEqual(len(res["checked_at"]), 6)
        # The reported time is the oldest check, not the newest.
        self.assertEqual(res["fetched_at"], model.iso(self.now))

    def test_checks_expire_after_24_hours(self):
        self.load()
        self.limited = set(range(1, 99))
        self.assertFalse(self.load(25)["available"])

    def test_a_game_is_checked_only_if_both_teams_were(self):
        res = news.collect(self.games[:1], "ua", self.fetch, self.now, sleep=lambda s: None, clock=lambda: 0)
        self.assertEqual(res["by_game"], {"G0": []})


if __name__ == "__main__":
    unittest.main()
