"""Age, playing time and missing regulars, based on snap counts.

Uses only games before the one being predicted. Arrest records are never collected or used.
"""
from __future__ import annotations
import csv
import io
import logging
from datetime import date
import context
import model

LOG = logging.getLogger()
BASE = context.BASE
SNAPS_URL = BASE + '/snap_counts/snap_counts_{season}.csv'
PLAYERS_URL = BASE + '/players/players.csv'
CACHE_KEY = '__player_ids__'
MIN_GAMES = 2
REGULAR = 0.5
SOURCE = 'nflverse snap counts and player directory'


def _rows(body: bytes):
    return csv.DictReader(io.StringIO(body.decode('utf-8-sig')))


def _directory(needed: set, season: int, ua: str, fetch, store) -> dict:
    """Map each snap-count player ID to [player ID, birth date]. Reload only when a new player appears."""
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    saved = {}
    if get_meta:
        try:
            saved = get_meta(CACHE_KEY) or {}
        except Exception as e:
            LOG.warning('player directory cache read failed: %s', e)
    if saved.get('season') == season and needed <= set(saved['seen']):
        return saved['players']
    body, _ = fetch(PLAYERS_URL, ua, attempts=2)
    players = {r['pfr_id']: [r['gsis_id'], r.get('birth_date') or ''] for r in _rows(body)
               if r.get('pfr_id') in needed and r.get('gsis_id')}
    if len(players) < 0.9 * len(needed):
        raise ValueError(f'only {len(players)} of {len(needed)} players matched')
    if put_meta:
        try:
            put_meta(CACHE_KEY, {'season': season, 'seen': sorted(needed), 'players': players})
        except Exception as e:
            LOG.warning('player directory cache write failed: %s', e)
    return players


def load(season: int, ua: str, fetch, store) -> dict:
    """Return {team: {week: {player: [snap share, snaps]}}}, birth dates and the feed time."""
    from handler import last_modified_iso
    try:
        body, headers = fetch(SNAPS_URL.format(season=season), ua, attempts=2)
        rows = [r for r in _rows(body) if r['pfr_player_id']]
        players = _directory({r['pfr_player_id'] for r in rows}, season, ua, fetch, store)
        teams: dict[str, dict] = {}
        for r in rows:
            if r['pfr_player_id'] in players:
                team = model.TEAM_ALIASES.get(r['team'], r['team'])
                share = max(context._f(r['offense_pct']), context._f(r['defense_pct']))
                snaps = context._f(r['offense_snaps']) + context._f(r['defense_snaps'])
                teams.setdefault(team, {}).setdefault(int(r['week']), {})[players[r['pfr_player_id']][0]] = [share, snaps]
        return {'available': bool(teams), 'teams': teams, 'born': {p: b for p, b in players.values()},
                'source_updated': last_modified_iso(headers)}
    except Exception as e:
        LOG.warning('snap counts unavailable: %s', e)
        return {'available': False, 'teams': {}, 'born': {}, 'source_updated': None}


def age(born: str | None, on: date) -> float | None:
    try:
        return (on - date.fromisoformat(born or '')).days / 365.25
    except ValueError:
        return None


def profile(data: dict, team: str, week: int, on: date) -> dict | None:
    weeks = data['teams'].get(team) or {}
    past = [w for w in weeks if w < week]
    if len(past) < MIN_GAMES:
        return None
    share, snaps = {}, {}
    for w in past:
        for p, (pct, n) in weeks[w].items():
            share[p] = share.get(p, 0.0) + pct / len(past)
            snaps[p] = snaps.get(p, 0.0) + n
    regulars = [p for p in share if share[p] >= REGULAR]
    ages = [(a, share[p]) for p in regulars if (a := age(data['born'].get(p), on)) is not None]
    if not ages:
        return None
    return {'games': len(past), 'regulars': len(regulars), 'share': share,
            'age': sum(a * w for a, w in ages) / sum(w for _, w in ages),
            'snaps': sum(snaps[p] for p in regulars) / len(regulars) / len(past)}


def missing(prof: dict, report: dict | None, week: int) -> float | None:
    """Add up the usual snap shares of non-QBs listed Out or Doubtful this week."""
    if not report or report['week'] != week:
        return None
    # Count each player once.
    latest = {p['gsis_id']: p for p in report['players'] if p['gsis_id']}
    return sum(min(1.0, prof['share'].get(pid, 0.0)) for pid, p in latest.items()
               if p['status'] in ('Out', 'Doubtful') and p['position'] != 'QB')


def effects(g: dict, data: dict, reports: dict) -> dict:
    """Return Elo effects (home minus away) and details. An effect is 0 unless both teams have the data."""
    prof = {s: profile(data, g[s], g['week'], g['kickoff'].date()) for s in ('home', 'away')}
    out = {'elo': {'age': 0.0, 'workload': 0.0, 'injuries': 0.0}, 'profile': prof, 'missing': {'home': None, 'away': None}}
    h, a = prof['home'], prof['away']
    if h and a:
        out['elo']['age'] = round(model.AGE_ELO_PER_YEAR * (h['age'] - a['age']), 1)
        out['elo']['workload'] = round(model.WORKLOAD_ELO_PER_SNAP * (h['snaps'] - a['snaps']), 1)
        out['missing'] = {s: missing(prof[s], reports.get(g[s]), g['week']) for s in ('home', 'away')}
        if None not in out['missing'].values():
            out['elo']['injuries'] = round(model.MISSING_ELO * (out['missing']['home'] - out['missing']['away']), 1)
    return out
