"""Compare forecasts with results and similar past games.

The review describes results; it does not explain why a pick missed and never changes the model.
Test model changes on many past games first (tools/backtest_model.py).
"""
from __future__ import annotations
import math
import context
import model

CLOSE = 8
SIMILAR = 0.025
MIN_SIMILAR = 50
GIVEAWAYS = ('passing_interceptions', 'sack_fumbles_lost', 'rushing_fumbles_lost', 'receiving_fumbles_lost')


def similar_games(rows: list[dict], season: int, p_winner: float) -> dict:
    """How often the favorite won past games with a similar win probability."""
    found = []
    for r in rows:
        o = model.outcome_of(r['game'])
        if season - 6 <= r['game']['season'] < season and o != 0.5:
            if abs(max(r['p_home'], 1 - r['p_home']) - p_winner) <= SIMILAR:
                found.append((r['p_home'] >= 0.5) == (o == 1.0))
    n = len(found)
    return {'games': n, 'won': sum(found), 'rate': round(sum(found) / n, 3) if n >= MIN_SIMILAR else None,
            'seasons': [season - 6, season - 1], 'range': [round(max(0.5, p_winner - SIMILAR), 3), round(min(1.0, p_winner + SIMILAR), 3)]}


def describe(pick: dict, g: dict, games_rows: dict, actual_qbs: dict) -> dict:
    """Facts about one graded pick. None means the data is not available."""
    team = pick['predicted_winner']
    other = g['away'] if team == g['home'] else g['home']
    rows = games_rows.get(g['game_id'], {})
    turnovers = None
    if team in rows and other in rows:
        lost = {t: sum(context._f(rows[t].get(k)) for k in GIVEAWAYS) for t in (team, other)}
        turnovers = int(lost[other] - lost[team])
    wrong_qb = None
    saved = (pick.get('record') or {}).get('qb')
    if saved and all(saved[s].get('assumed_id') and actual_qbs.get(s) for s in ('home', 'away')):
        wrong_qb = [f"{g[s]}: assumed {saved[s]['assumed']}, but {actual_qbs[s][1]} started" for s in ('away', 'home')
                    if saved[s]['assumed_id'] != actual_qbs[s][0]]
    return {'close': abs(g['home_score'] - g['away_score']) <= CLOSE, 'turnover_margin': turnovers, 'wrong_qb': wrong_qb}


def summarize(items: list[dict]) -> dict:
    """Compare missed and correct picks, so a trait they share does not look like the reason for a miss."""
    def group(rows):
        t = [r['turnover_margin'] for r in rows if r['turnover_margin'] is not None]
        q = [r['wrong_qb'] for r in rows if r['wrong_qb'] is not None]
        b = [r['backup_qb'] for r in rows if r['backup_qb'] is not None]
        return {'games': len(rows), 'close': sum(r['close'] for r in rows),
                'lost_turnovers': {'count': sum(x < 0 for x in t), 'known': len(t)},
                'backup_qb': {'count': sum(b), 'known': len(b)},
                'wrong_qb': {'count': sum(bool(x) for x in q), 'known': len(q)}}

    decided = [i for i in items if i['correct'] is not None]
    misses = [i for i in decided if not i['correct']]
    expected = sum(1 - i['win_probability'] for i in decided)
    spread = math.sqrt(sum(i['win_probability'] * (1 - i['win_probability']) for i in decided))
    gap = len(misses) - expected
    enough = len(decided) >= 30
    return {'games': len(decided), 'misses': group(misses), 'correct': group([i for i in decided if i['correct']]),
            'expected_misses': round(expected, 1), 'typical_range': [max(0, round(expected - 2 * spread)), round(expected + 2 * spread)],
            'verdict': 'too_few' if not enough else 'more' if gap > 2 * spread else 'fewer' if gap < -2 * spread else 'expected'}
