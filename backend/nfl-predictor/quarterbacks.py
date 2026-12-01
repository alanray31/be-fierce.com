"""Quarterback evidence and starter scenarios.

Start rates count QBs who started their team's previous game of the season, by that week's
injury listing (2016-2025 regular seasons, nflverse injury reports and schedules, with starters
corrected from passing stats).
tools/backtest_qb.py reproduces them.
"""
from __future__ import annotations
import csv
import io
import itertools
import logging
import context
import model
import variants

LOG = logging.getLogger()
CACHE_KEY = '__qb_prior__'
MIN_RATE_SAMPLE = 30
SMALL_SAMPLE_DROPBACKS = 200
START_RATES = {
    ('Questionable', 'full'): (31, 34),
    ('Questionable', 'limited'): (59, 112),
    ('Questionable', 'dnp'): (9, 23),
    ('Questionable', None): (99, 169),
    ('Doubtful', None): (0, 27),
}
PRACTICE = (('did not', 'dnp'), ('limited', 'limited'), ('full', 'full'))
DEPTH_SOURCE = 'Team depth chart via nflverse (unofficial)'
REPORT_SOURCE = 'Official NFL injury report via nflverse'
ROSTER_SOURCE = 'Weekly team rosters via nflverse'


def practice_code(text: str | None) -> str | None:
    low = (text or '').lower()
    return next((code for word, code in PRACTICE if word in low), None)


def start_rate(status: str | None, practice: str | None) -> dict | None:
    key = (status, None if status == 'Doubtful' else practice_code(practice))
    if key not in START_RATES:
        return None
    started, total = START_RATES[key]
    return {'started': started, 'listed': total, 'rate': round(started / total, 3), 'usable': total >= MIN_RATE_SAMPLE}


# ---- evidence: this season and last season, matching the backtest

def totals(rows, season: int) -> dict:
    out: dict[str, dict] = {}
    for r in rows:
        dropbacks = context._f(r.get('attempts')) + context._f(r.get('sacks_suffered'))
        if r.get('position') != 'QB' or not dropbacks:
            continue
        team = model.TEAM_ALIASES.get(r['team'], r['team'])
        week = int(r.get('week') or 0)
        p = out.setdefault(r['player_id'], {'dropbacks': 0.0, 'epa': 0.0, 'teams': {}, 'last': [season, week]})
        p['dropbacks'] += dropbacks
        p['epa'] += context._f(r.get('passing_epa'))
        p['teams'][team] = p['teams'].get(team, 0.0) + dropbacks
        p['last'] = max(p['last'], [season, week])
    return out


def _prior(season: int, ua: str, fetch, store) -> dict:
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    if get_meta:
        try:
            saved = get_meta(CACHE_KEY)
            if saved and saved.get('season') == season - 1:
                return saved
        except Exception as e:
            LOG.warning('QB history cache read failed: %s', e)
    body, _ = fetch(context.PLAYER_WEEK_URL.format(season=season - 1), ua, attempts=2)
    players = totals(csv.DictReader(io.StringIO(body.decode('utf-8-sig'))), season - 1)
    dropbacks = sum(p['dropbacks'] for p in players.values())
    if dropbacks < 10000:
        raise ValueError('last season has too few dropbacks')
    saved = {'season': season - 1, 'players': players, 'league': sum(p['epa'] for p in players.values()) / dropbacks}
    if put_meta:
        try:
            put_meta(CACHE_KEY, saved)
        except Exception as e:
            LOG.warning('QB history cache write failed: %s', e)
    return saved


def correct_starters(games: list[dict], rows: list[dict] | None) -> tuple[list[dict], list[dict]]:
    """Replace a listed starter who had no dropbacks with the QB who had the most. Return every conflict."""
    played: dict[tuple, dict] = {}
    for r in rows or []:
        n = context._f(r.get('attempts')) + context._f(r.get('sacks_suffered'))
        if r.get('position') == 'QB' and n:
            key = (r['game_id'], model.TEAM_ALIASES.get(r['team'], r['team']))
            played.setdefault(key, {})[r['player_id']] = (n, r.get('player_display_name') or r.get('player_name', ''))
    out, conflicts = [], []
    for g in games:
        for s in ('home', 'away'):
            found, listed = played.get((g['game_id'], g[s])), g[f'{s}_qb_id']
            if g['played'] and found and listed and listed not in found:
                pid = max(found, key=lambda x: found[x][0])
                conflicts.append({'game_id': g['game_id'], 'season': g['season'], 'week': g['week'], 'team': g[s], 'listed': g[f'{s}_qb_name'],
                                  'used': found[pid][1], 'dropbacks': int(found[pid][0])})
                g = {**g, f'{s}_qb_id': pid, f'{s}_qb_name': found[pid][1]}
        out.append(g)
    return out, conflicts


def load_evidence(season: int, rows: list[dict] | None, rows_season: int | None, season_started: bool,
                  ua: str, fetch, store) -> dict:
    if season_started and rows_season != season:
        return {'available': False, 'reason': "this season's player stats are unavailable", 'players': {}}
    try:
        prior = _prior(season, ua, fetch, store)
    except Exception as e:
        LOG.warning('QB history unavailable: %s', e)
        return {'available': False, 'reason': "last season's player stats are unavailable", 'players': {}}
    players = {k: {**v, 'teams': dict(v['teams'])} for k, v in prior['players'].items()}
    for pid, cur in totals(rows or [] if rows_season == season else [], season).items():
        p = players.setdefault(pid, {'dropbacks': 0.0, 'epa': 0.0, 'teams': {}, 'last': cur['last']})
        p['dropbacks'] += cur['dropbacks']
        p['epa'] += cur['epa']
        p['last'] = cur['last']
        for team, n in cur['teams'].items():
            p['teams'][team] = p['teams'].get(team, 0.0) + n
    return {'available': True, 'league': prior['league'], 'players': players, 'seasons': [season - 1, season]}


def change_elo(team: str, pid: str, tracker, evidence: dict, season: int) -> float:
    """Elo effect on the QB's own team. Zero if he started all of its last 4 games."""
    if not tracker.share(team, pid):
        return 0.0
    if not evidence['available']:
        # Without stats, use the older rule: adjust only for a QB with no recent starts.
        return -model.QB_CHANGE_ELO if tracker.is_change(team, pid) else 0.0
    none = {'dropbacks': 0.0, 'epa': 0.0}
    recent = tracker.starts[team][-tracker.lookback:]
    return model.qb_change_elo(evidence['players'].get(pid, none),
                               [evidence['players'].get(x, none) for x in recent], evidence['league'], tracker.penalty_share(team, season, pid))


def describe(team: str, pid: str, tracker, evidence: dict) -> dict:
    starts = tracker.starts.get(team, []).count(pid)
    recent = tracker.starts.get(team, [])[-tracker.lookback:]
    used = {'starts_for_team': starts, 'recent_starts': recent.count(pid), 'recent_games': len(recent)}
    if not evidence['available']:
        return {'available': False, 'reason': evidence['reason'], **used}
    p = evidence['players'].get(pid) or {'dropbacks': 0.0, 'epa': 0.0, 'teams': {}, 'last': None}
    n = p['dropbacks']
    return {'available': True, 'seasons': evidence['seasons'], 'dropbacks': int(n),
            'epa_per_dropback': round(p['epa'] / n, 3) if n else None,
            'team_dropbacks': int(p['teams'].get(team, 0)), **used,
            'last_played': {'season': p['last'][0], 'week': p['last'][1]} if p['last'] else None,
            'small_sample': n < SMALL_SAMPLE_DROPBACKS}


# ---- who may start

def situation(team: str, week: int, depth: dict, report: dict | None, tracker, season_starts: list[str],
              names: dict, roster_status, sources: dict) -> dict:
    """Work out who may start. Only an official Out or a roster move rules a QB out."""
    qbs = depth.get(team) or []
    if not qbs:
        return {'available': False, 'reason': 'No depth chart', 'uncertain': True}
    report = report or {}
    current = report.get('week') is not None and report['week'] >= week
    listed = {p['gsis_id']: p for p in report.get('players', []) if p.get('gsis_id')}
    row = lambda pid: listed.get(pid) or {}

    def ruled_out(pid):
        rs = roster_status(pid)
        if rs in context.UNAVAILABLE_ROSTER:
            return (context.UNAVAILABLE_ROSTER[rs], ROSTER_SOURCE, sources.get('rosters'))
        if current and row(pid).get('status') == 'Out':
            return ('listed Out', REPORT_SOURCE, sources.get('injuries'))
        return None

    out = {q['id']: ruled_out(q['id']) for q in qbs}
    alive = [q for q in qbs if not out[q['id']]]
    if not alive:
        return {'available': False, 'reason': 'No available QB on the depth chart', 'uncertain': True}
    primary, others = alive[0], alive[1:]
    r, last_id = row(primary['id']), tracker.last(team)
    status, name = r.get('status'), primary['name']
    # A tie keeps the projected QB as the usual starter.
    usual = primary['id'] if model.is_usual(season_starts, primary['id']) else max(season_starts, key=season_starts.count, default=None)
    alternative, assumed = (others[0] if others else None), primary
    reason = rate = None
    if current and status == 'Doubtful':
        healthy = [q for q in others if row(q['id']).get('status') != 'Doubtful']
        alternative = healthy[0] if healthy else alternative
        assumed = healthy[0] if healthy else primary
        reason, rate = f'{name} is listed Doubtful, which does not rule him out', start_rate(status, r.get('practice'))
    elif current and status == 'Questionable':
        reason = f'{name} is listed Questionable'
        # The rates cover only QBs who started the previous game.
        rate = start_rate(status, r.get('practice')) if last_id == primary['id'] else None
    elif current and not status and practice_code(r.get('practice')) == 'dnp':
        reason = f'{name} did not practice and has no game status'
    elif not current and status in context.KEY_STATUSES:
        reason = f"{name} was listed {status} in the week {report['week']} report, and there is no week {week} report yet"
    elif last_id and last_id != primary['id'] and any(q['id'] == last_id for q in others):
        alternative = next(q for q in others if q['id'] == last_id)
        reason = f"{name} is first on the depth chart, but {alternative['name']} is recorded as the last game's starter"
    elif usual and usual != primary['id'] and usual in tracker.starts.get(team, [])[-tracker.lookback:] and any(
            q['id'] == usual for q in others):
        alternative = next(q for q in others if q['id'] == usual)
        reason = f"{name} is first on the depth chart, but the usual starter, {alternative['name']}, has not been ruled out"
    skipped = [q for q in qbs[:qbs.index(primary)] if out[q['id']]][:1]
    # The last or usual starter may be lower on the depth chart, or missing from it.
    for pid in (last_id, usual):
        if not skipped and pid and pid != primary['id']:
            out[pid] = ruled_out(pid)
            if out[pid]:
                skipped = [{'id': pid, 'name': names.get(pid) or 'Last starter'}]
    options = []

    def option(q, basis, text, source, updated):
        if q and all(o['id'] != q['id'] for o in options):
            options.append({'id': q['id'], 'player': q['name'], 'basis': basis, 'assumption': text, 'source': source,
                            'source_updated': updated, 'game_status': row(q['id']).get('status') if current else None,
                            'practice': row(q['id']).get('practice') if current else None})

    for q in skipped:
        why, source, updated = out[q['id']]
        option(q, 'ruled_out', f"{q['name']} is ruled out: {why}.", source, updated)
    if reason or skipped or tracker.is_change(team, primary['id']) or (
            usual not in (None, primary['id']) and tracker.share(team, primary['id'])):
        from_report = bool(reason and status and (current or status in context.KEY_STATUSES)) or (
            current and practice_code(r.get('practice')) == 'dnp')
        src = (REPORT_SOURCE, sources.get('injuries')) if from_report else (DEPTH_SOURCE, sources.get('depth'))
        option(primary, 'assumption' if reason else 'projected',
               f'Assumes {name} starts. {reason}.' if reason else f'{name} is the projected starter. No starter is confirmed.', *src)
        if reason:
            if alternative:
                option(alternative, 'assumption', f"Assumes {alternative['name']} starts instead of {name}.",
                       DEPTH_SOURCE, sources.get('depth'))
    # The regular starter has the most starts this season; ties go to the higher QB on the depth chart.
    regular = max(options, key=lambda o: season_starts.count(o['id']), default=None)
    for o in options:
        o['role'] = 'starter' if o is regular and season_starts.count(o['id']) else 'backup'
    if options and not any(o['role'] == 'starter' for o in options) and not season_starts:
        options[0]['role'] = 'starter'
    if reason and not alternative:
        rate = None
    note = f"{skipped[0]['name']} {out[skipped[0]['id']][0]}" if skipped else None
    return {'available': True, 'projected': assumed['name'], 'id': assumed['id'],
            'last_start': names.get(last_id) if last_id else None, 'change': tracker.is_change(team, assumed['id']),
            'note': note, 'designation': row(assumed['id']).get('status') if current else None,
            'uncertain': bool(reason), 'uncertain_reason': reason, 'start_rate': rate,
            'primary_id': primary['id'], 'options': options}


def total_elo(change: float, form: float, name: str | None = None) -> float:
    return round(change + (form if variants.uses('qb_form', name) else 0.0), 1)


def for_model(qb: dict, name: str) -> dict:
    """Copy a team's QB situation with the numbers another model would use."""
    if not qb.get('available'):
        return qb
    use = lambda q: {**q, 'elo': total_elo(q['change_elo'], q['form_elo'], name)}
    return {**use(qb), 'options': [use(o) for o in qb['options']]}


def add_numbers(team: str, qb: dict, tracker, evidence: dict, season: int, starts: dict | None=None) -> dict:
    # Each QB uses his own recent form, so a backup never gets the starter's.
    def numbers(pid):
        form = model.hot_qb((starts or {}).get(pid, []))['elo']
        change = change_elo(team, pid, tracker, evidence, season)
        return {'change_elo': change, 'form_elo': form, 'elo': total_elo(change, form)}

    if qb.get('available'):
        qb.update(numbers(qb['id']))
        qb['evidence'] = describe(team, qb['id'], tracker, evidence)
        qb['evidence_missing'] = bool(tracker.share(team, qb['id'])) and not evidence['available']
        for o in qb['options']:
            o.update(numbers(o['id']))
            o['evidence'] = describe(team, o['id'], tracker, evidence)
    return qb


def weights(qb: dict) -> list[tuple[float, float]] | None:
    """Return (likelihood, Elo) pairs for a team, or None when no reliable likelihood exists."""
    if not qb.get('available'):
        return None
    if not qb['uncertain']:
        return [(1.0, qb['elo'])]
    rate = qb['start_rate']
    open_options = [o for o in qb['options'] if o['basis'] != 'ruled_out']
    if not rate or not rate['usable'] or len(open_options) != 2:
        return None
    p = rate['rate']
    return [(p if o['id'] == qb['primary_id'] else 1 - p, o['elo']) for o in open_options]


def combine(home: dict, away: dict) -> tuple[str, list[tuple[float, float]] | None]:
    """Return the forecast type and its weighted Elo adjustments (home minus away)."""
    if not any(q.get('uncertain') for q in (home, away)):
        return ('standard', None)
    h, a = weights(home), weights(away)
    if h is None or a is None:
        return ('conditional', None)
    # Treats the two teams' QB decisions as independent.
    return ('weighted', [(x[0] * y[0], x[1] - y[1]) for x, y in itertools.product(h, a)])
