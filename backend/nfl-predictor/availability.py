"""Player availability. Practice, game status and game-day inactives stay separate."""
from __future__ import annotations
from datetime import datetime, timedelta, timezone
import athletics
import context

INACTIVES_BEFORE = timedelta(minutes=90)
SOURCE = 'Official NFL injury report via nflverse'
ROSTER_SOURCE = 'Weekly team rosters via nflverse'


def _time(value):
    try:
        return datetime.strptime(value, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None


def inactive(team: str, pid: str, g: dict, rosters: dict) -> dict:
    """Use a roster INA only if it is for this week and dated after inactives were due."""
    updated = _time(rosters.get('source_updated'))
    entry = (rosters.get('teams') or {}).get(team) or {}
    status = (entry.get('now') or {}).get(pid, {}).get('status')
    if (updated and updated >= g['kickoff'] - INACTIVES_BEFORE and entry.get('week') == g['week']
            and status in ('ACT', 'INA')):
        return {'state': 'confirmed', 'value': 'Inactive' if status == 'INA' else 'Active',
                'source': ROSTER_SOURCE, 'source_updated': rosters['source_updated']}
    return {'state': 'unavailable', 'value': None, 'source': None, 'source_updated': None}


def build(g: dict, side: str, injuries: dict, rosters: dict, qb: dict, key_reason,
          profile: dict | None=None, born: dict | None=None) -> dict:
    team = g[side]
    report = (injuries.get('reports') or {}).get(team) or {}
    if not injuries.get('available'):
        state = 'unavailable'
    elif not report:
        state = 'unknown'
    elif report['week'] < g['week']:
        state = 'not_recent'
    else:
        state = 'stale' if injuries.get('stale') else 'current'
    qb_ids = {qb.get('id'), *(o['id'] for o in qb.get('options', []))}
    players = []
    for p in report.get('players', []):
        pid = p.get('gsis_id')
        impact = key_reason(pid) or ('may start at QB' if pid and pid in qb_ids else None)
        if not impact:
            continue
        years = athletics.age((born or {}).get(pid), g['kickoff'].date())
        share = (profile or {}).get('share', {}).get(pid)
        players.append({'age': int(years) if years else None, 'snap_share': round(min(1.0, share), 3) if share is not None else None, 'id': pid, 'name': p['name'], 'position': p['position'], 'impact': impact,
                        'injury': p['injury'], 'practice': p['practice'], 'game_status': p['status'],
                        'inactive': inactive(team, pid, g, rosters)})
    order = {s: i for i, s in enumerate(context.KEY_STATUSES)}
    players.sort(key=lambda p: (order.get(p['game_status'], 9), p['name']))
    return {'state': state, 'report_week': report.get('week'), 'source': SOURCE,
            'source_updated': injuries.get('source_updated'), 'checked_at': injuries.get('fetched_at'),
            'players': players}
