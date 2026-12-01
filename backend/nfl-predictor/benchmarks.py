"""Other NFL predictors, used only for comparison and never for a pick.

A source may be added only if:
  1. its published terms or license allow collection and display;
  2. betting odds, spreads, totals and win totals are not inputs at any stage; and
  3. each prediction can be fetched and saved by this program before kickoff.
Give each source a `load(fetch, ua)` function that returns {game_id: {'pick': team,
'home_probability': number or None}}. Record its terms and the date checked in MODEL_LOG.md.
"""
from __future__ import annotations
import logging
import evaluate
import model
import runs

LOG = logging.getLogger()
CACHE_KEY = '__benchmarks__'
SOURCES: tuple = ()
CHECKED = {
    'date': '2026-12-01',
    'results': [
        {'name': 'nfelo', 'reason': 'Its license allows reuse, but its win probabilities use betting lines. Its earlier numbers may use team win totals.'},
        {'name': 'Neil Paine NFL Elo', 'reason': 'No updates since February 2025.'},
        {'name': 'FiveThirtyEight NFL Elo', 'reason': 'The data link now opens a web page instead of the data.'},
        {'name': 'GU57AV nfl-predictions', 'reason': 'A four-day-old project with no track record. Its data also includes betting-market prices.'},
        {'name': 'ESPN FPI, Massey, Sagarin and Prediction Tracker', 'reason': 'No terms were found that clearly allow this use.'},
    ],
}


def collect(upcoming: list[dict], ua: str, fetch, now, store, sources=None) -> None:
    """Save each source's latest forecast before kickoff. Never change one after that."""
    sources = SOURCES if sources is None else sources
    if not sources:
        return
    try:
        saved = store.get_meta(CACHE_KEY) or {}
    except Exception as e:
        LOG.warning('benchmark read failed: %s', e)
        return
    for source in sources:
        try:
            found = source['load'](fetch, ua)
        except Exception as e:
            LOG.warning('benchmark unavailable: %s: %s', source['name'], e)
            continue
        for g in upcoming:
            p = found.get(g['game_id'])
            if not p or not runs.open_for(g['kickoff'], now) or p.get('pick') not in (g['home'], g['away']):
                continue
            prob = p.get('home_probability')
            if prob is not None and (not 0 < prob < 1 or (prob != 0.5 and (prob > 0.5) != (p['pick'] == g['home']))):
                continue
            saved.setdefault(source['name'], {})[g['game_id']] = {
                'pick': p['pick'], 'home_probability': prob, 'saved_at': model.iso(now), 'kickoff': model.iso(g['kickoff'])}
    try:
        store.put_meta(CACHE_KEY, saved)
    except Exception as e:
        LOG.warning('benchmark write failed: %s', e)


def compare(rows: list[dict], store, sources=None) -> dict:
    """Score sources separately, using only games where both forecasts were saved before kickoff."""
    sources = SOURCES if sources is None else sources
    out = []
    if sources:
        try:
            saved = store.get_meta(CACHE_KEY) or {}
        except Exception as e:
            LOG.warning('benchmark read failed: %s', e)
            saved = {}
        for source in sources:
            theirs = saved.get(source['name']) or {}
            use = [(r, theirs[r['game_id']]) for r in rows if r['game_id'] in theirs and r['correct'] is not None
                   and theirs[r['game_id']]['saved_at'] < min(r['kickoff'], theirs[r['game_id']]['kickoff'])]
            probs = [(r['home_win_probability'], t['home_probability'], r['outcome']) for r, t in use if t['home_probability'] is not None]
            right = sum(t['pick'] == r['actual_winner'] for r, t in use)
            out.append({'name': source['name'], 'url': source['url'], 'games': len(use), 'source_correct': right,
                        'our_correct': sum(r['correct'] for r, _ in use), 'source_accuracy_range': evaluate.wilson(right, len(use)),
                        'probabilities': evaluate.paired(probs)})
    return {'sources': out, 'checked': CHECKED}


def home_baseline(rows: list[dict]) -> dict:
    """Our own simple baseline on the same games: always pick the home team."""
    use = [r for r in rows if r['correct'] is not None and not r.get('neutral')]
    right = sum(r['actual_winner'] == r['home_team'] for r in use)
    return {'games': len(use), 'correct': right, 'range': evaluate.wilson(right, len(use)), 'our_correct': sum(r['correct'] for r in use)}
