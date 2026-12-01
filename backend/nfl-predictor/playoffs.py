"""Playoff places that are mathematically certain before a game.

A team counts as clinched only if it cannot lose its place even when every tiebreaker goes
against it. This misses places won on tiebreakers, but never marks a team as clinched too early.
"""
from __future__ import annotations
from collections import Counter
from datetime import timedelta
import model

FIRST_SEASON = 2002
FIRST_WEEK = 9
GAME_LENGTH = timedelta(hours=4)
DIVISIONS = (
    (('BUF', 'MIA', 'NE', 'NYJ'), ('BAL', 'CIN', 'CLE', 'PIT'), ('HOU', 'IND', 'JAX', 'TEN'), ('DEN', 'KC', 'LV', 'LAC')),
    (('DAL', 'NYG', 'PHI', 'WAS'), ('CHI', 'DET', 'GB', 'MIN'), ('ATL', 'CAR', 'NO', 'TB'), ('ARI', 'LA', 'SF', 'SEA')),
)
NONE = {'place': False, 'top_seed': False, 'eliminated': False}


def status(schedule: list[dict], season: int, cutoff) -> dict:
    """Use one season's regular-season games, counting only results from games that started by the cutoff."""
    won, left = Counter(), Counter()
    for g in schedule:
        if g['played'] and g['kickoff'] <= cutoff:
            o = model.outcome_of(g)
            won[g['home']] += o
            won[g['away']] += 1 - o
        else:
            left[g['home']] += 1
            left[g['away']] += 1
    wild_cards = 3 if season >= 2020 else 2
    best = lambda t: won[t] + left[t]
    out = {}
    for conference in DIVISIONS:
        for division in conference:
            for team in division:
                # Teams that could still finish level or better, then teams certain to finish better.
                could = [sum(best(x) >= won[team] for x in d if x != team) for d in conference]
                ahead = [sum(won[x] > best(team) for x in d if x != team) for d in conference]
                mine = conference.index(division)
                # In each division, the best team takes the division place. The rest need wild cards.
                out[team] = {
                    'top_seed': not any(could),
                    'place': not could[mine] or sum(max(0, n - 1) for n in could) < wild_cards,
                    'eliminated': ahead[mine] > 0 and sum(max(0, n - 1) for n in ahead) >= wild_cards,
                }
    return out


class Tracker:
    """Work out playoff status before each game, with one calculation per kickoff time."""

    def __init__(self, games: list[dict]):
        self.schedule: dict[int, list] = {}
        self.cache: dict = {}
        for g in games:
            if g['game_type'] == 'REG' and g['season'] >= FIRST_SEASON:
                self.schedule.setdefault(g['season'], []).append(g)

    def before(self, g: dict) -> dict:
        if g['game_type'] != 'REG' or g['season'] < FIRST_SEASON or g['week'] < FIRST_WEEK:
            return {'home': NONE, 'away': NONE}
        key = (g['season'], g['kickoff'])
        if key not in self.cache:
            self.cache[key] = status(self.schedule[g['season']], g['season'], g['kickoff'] - GAME_LENGTH)
        return {s: self.cache[key].get(g[s], NONE) for s in ('home', 'away')}

    def effect(self, g: dict) -> float:
        """Elo effect, home minus away."""
        s = self.before(g)
        return team_effect(s['home']) - team_effect(s['away'])


def team_effect(s: dict) -> float:
    return (model.CLINCHED_ELO if s['place'] else 0.0) + (model.TOP_SEED_ELO if s['top_seed'] else 0.0)


def describe(team: str, s: dict) -> str | None:
    if s['top_seed']:
        return f'{team} has clinched the No. 1 seed and home field'
    if s['place']:
        return f'{team} has clinched a playoff place'
    if s['eliminated']:
        return f'{team} is out of the playoffs'
    return None
