from __future__ import annotations
import csv
import io
import logging
import model
LOG = logging.getLogger()
URL = 'https://github.com/nflverse/nflverse-data/releases/download/weekly_rosters/roster_weekly_{season}.csv'
STATUS = {'ACT': 'active roster', 'INA': 'active roster', 'DEV': 'practice squad', 'RES': 'reserve list (IR/PUP/NFI)', 'CUT': 'released/waived', 'RET': 'retired', 'EXE': 'exempt list', 'TRD': 'traded', 'TRT': 'traded', 'TRC': 'traded'}
GROUP = {'ACT': 'active', 'INA': 'active', 'DEV': 'ps', 'RES': 'reserve', 'CUT': 'cut', 'RET': 'retired', 'EXE': 'exempt', 'TRD': 'traded', 'TRT': 'traded', 'TRC': 'traded'}
ORDER = {'reserve': 0, 'activated': 1, 'added': 2, 'promoted': 3, 'demoted': 4, 'released': 5, 'exempt': 6, 'traded': 7, 'retired': 8, 'left': 9}

def load(season: int, ua: str, fetch) -> dict:
    from handler import last_modified_iso
    try:
        body, headers = fetch(URL.format(season=season), ua, attempts=2)
    except Exception as e:
        LOG.warning('weekly rosters unavailable: %s', e)
        return {'available': False, 'teams': {}}
    rows = list(csv.DictReader(io.StringIO(body.decode('utf-8-sig'))))
    if not rows or not {'team', 'week', 'status', 'gsis_id', 'full_name'} <= set(rows[0]):
        return {'available': False, 'teams': {}, 'reason': 'schema changed'}
    weeks = sorted({int(r['week']) for r in rows if r.get('game_type', 'REG') in ('REG', 'POST') and r['week']})
    if not weeks:
        return {'available': False, 'teams': {}}
    wk = weeks[-1]
    prev = weeks[-2] if len(weeks) > 1 else None
    team_weeks: dict[str, set] = {}
    for r in rows:
        if r.get('game_type', 'REG') in ('REG', 'POST') and r['week']:
            team_weeks.setdefault(model.TEAM_ALIASES.get(r['team'], r['team']), set()).add(int(r['week']))
    pair = {}
    for t, ws in team_weeks.items():
        ws = sorted((w for w in ws if w >= wk - 4))
        if ws:
            pair[t] = (ws[-1], ws[-2] if len(ws) > 1 else None)
    teams: dict[str, dict] = {}
    for r in rows:
        w = int(r['week'] or 0)
        t = model.TEAM_ALIASES.get(r['team'], r['team'])
        now_w, prev_w = pair.get(t, (None, None))
        if w not in (now_w, prev_w):
            continue
        key = r['gsis_id'] or f"{r['full_name']}|{r.get('birth_date', '')}"
        entry = teams.setdefault(t, {'now': {}, 'prev': {}, 'week': now_w, 'prev_week': prev_w})
        slot = entry['now' if w == now_w else 'prev']
        slot[key] = {'name': r['full_name'], 'pos': r.get('position', ''), 'status': r['status'], 'id': r['gsis_id']}
    return {'available': True, 'week': wk, 'prev_week': prev, 'teams': teams, 'source_updated': last_modified_iso(headers)}

def _move(old: str | None, new: str | None) -> tuple[str, str] | None:
    go, gn = (GROUP.get(old or '', 'none'), GROUP.get(new or '', 'none'))
    if go == gn:
        return None
    if go == 'none':
        if gn == 'active':
            return ('added', 'Added to active roster')
        if gn == 'ps':
            return ('added', 'Added to practice squad')
        if gn == 'reserve':
            return ('reserve', 'Added to reserve list')
        return None
    if gn == 'none':
        return ('left', 'No longer on the roster')
    if gn == 'reserve':
        return ('reserve', 'Placed on reserve list (IR/PUP/NFI)')
    if go == 'reserve' and gn == 'active':
        return ('activated', 'Activated from reserve list')
    if go == 'ps' and gn == 'active':
        return ('promoted', 'Moved from practice squad to active roster')
    if go == 'active' and gn == 'ps':
        return ('demoted', 'Moved from active roster to practice squad')
    if gn == 'cut':
        return ('released', 'Released/waived')
    if gn == 'exempt':
        return ('exempt', 'Moved to exempt list')
    if gn == 'traded':
        return ('traded', 'Traded')
    if gn == 'retired':
        return ('retired', 'Retired')
    if go == 'reserve' and gn == 'ps':
        return ('activated', 'Moved from reserve list to practice squad')
    return None

def moves(rosters: dict, team: str, key_reason=None) -> list[dict]:
    t = (rosters.get('teams') or {}).get(team)
    if not t or not t.get('prev_week', rosters.get('prev_week')):
        return []
    out = []
    for k in set(t['now']) | set(t['prev']):
        a, b = (t['prev'].get(k), t['now'].get(k))
        m = _move(a['status'] if a else None, b['status'] if b else None)
        if not m:
            continue
        p = b or a
        why = key_reason(p['id']) if key_reason and p['id'] else None
        out.append({'type': m[0], 'label': m[1], 'name': p['name'], 'position': p['pos'], 'key': bool(why) or p['pos'] in ('QB', 'K'), 'impact': why or ('starting kicker' if p['pos'] == 'K' else None)})
    out.sort(key=lambda x: (not x['key'], ORDER[x['type']], x['position'], x['name']))
    return out

def status_of(rosters: dict, team: str, gsis_id: str) -> str | None:
    t = (rosters.get('teams') or {}).get(team)
    if not t or not gsis_id:
        return None
    p = t['now'].get(gsis_id)
    return p['status'] if p else None
