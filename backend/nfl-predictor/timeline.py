from __future__ import annotations
from datetime import datetime, timedelta, timezone
import model
import playoffs
import variants
FINAL_LOCK_BEFORE = timedelta(hours=2)
FINAL_WINDOW = timedelta(hours=3)
TRAIL_KEY = '__trail__'
TRAIL_MIN_MOVE = 0.005
TRAIL_KEEP_DAYS = 10
FACTS_KEEP_HOURS = 72
LOG_KEEP = 12
STALE_HOURS = 24

def _dt(v):
    try:
        return datetime.strptime(v, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None

def split_picks(preds: list[dict]) -> tuple[dict, dict]:
    opening, final = ({}, {})
    for p in sorted(preds, key=lambda p: p['created_at']):
        if p.get('model_version') == 'final':
            final.setdefault(p['game_id'], p)
        else:
            opening.setdefault(p['game_id'], p)
    return (opening, final)

def official(opening: dict, final: dict, game_id: str):
    return final.get(game_id) or opening.get(game_id)

def final_due(kickoff: datetime, now: datetime) -> bool:
    return kickoff - FINAL_WINDOW <= now < kickoff

def make_final(cand: dict, kickoff: datetime, now: datetime) -> dict:
    f = dict(cand)
    f['engine'] = cand['model_version']
    f['model_version'] = 'final'
    f['pick_type'] = 'final'
    f['late'] = now > kickoff - FINAL_LOCK_BEFORE
    return f

def facts(g_out: dict) -> list[str]:
    out = []
    c = g_out.get('context') or {}
    for side in ('away', 'home'):
        team = g_out[f'{side}_team']
        q = (c.get('qb') or {}).get(side) or {}
        if q.get('available'):
            out.append(f"{team} QB: {q['projected']}" + (' (new starter)' if q.get('change') else ''))
            if q.get('uncertain'):
                out.append(f"{team} QB status: {q['uncertain_reason']}")
        playoff = playoffs.describe(team, (c.get('playoffs') or {}).get(side) or playoffs.NONE)
        if playoff:
            out.append(playoff)
        for p in ((g_out.get('availability') or {}).get(side) or {}).get('players', []):
            if p['inactive']['value'] == 'Inactive':
                out.append(f"{team} inactive: {p['name']} ({p['position']})")
        for a in (c.get('key_absences') or {}).get(side) or []:
            out.append(f"{team} {a['status']}: {a['name']} ({a['position']})")
        for m in (c.get('roster_moves') or {}).get(side) or []:
            if m.get('key'):
                out.append(f"{team} {m['label'].lower()}: {m['name']} ({m['position']})")
    for side in ('away', 'home'):
        hh = (c.get('hot') or {}).get(side) or {}
        team = g_out[f'{side}_team']
        if (hh.get('team') or {}).get('tag'):
            out.append(f"{team} {hh['team']['tag']}: {hh['team']['points']:+} pts/game vs. expectation")
        if (hh.get('qb') or {}).get('tag'):
            out.append(f"{team} QB {hh['qb']['name']} {hh['qb']['tag']}: ANY/A {hh['qb']['recent']} last 3 vs {hh['qb']['season']}")
    w = g_out.get('weather') or {}
    if w.get('available'):
        wind = int(''.join((ch for ch in (w.get('wind') or '0').split(' to ')[-1] if ch.isdigit())) or 0)
        if wind >= 15 or (w.get('precip_chance') or 0) >= 50 or (w.get('temperature_f') or 60) <= 32:
            out.append(f"Weather: {w['temperature_f']}°F, {w['summary']}, wind {w['wind']}")
    return sorted(set(out))

def update_trail(trail: dict, g_out: dict, now: datetime) -> dict:
    gid = g_out['game_id']
    t = trail.setdefault(gid, {'points': [], 'facts': [], 'events': []})
    p = g_out['current']['home_win_probability']
    stamp = model.iso(now)
    last = t['points'][-1] if t['points'] else None
    new_day = not last or last[0][:10] != stamp[:10]
    if not last or abs(last[1] - p) >= TRAIL_MIN_MOVE or new_day:
        t['points'].append([stamp, round(p, 4)])
    # Weather is a pregame update: drop anything recorded before the pregame window.
    kickoff = _dt(g_out.get('kickoff'))
    if kickoff:
        opens = model.iso(kickoff - FINAL_WINDOW)
        t['events'] = [e for e in t['events'] if not (e[2].startswith('Weather:') and e[0] < opens)]
    if not (g_out.get('weather') or {}).get('available'):
        t['facts'] = [f for f in t['facts'] if not f.startswith('Weather:')]
    c = g_out.get('context') or {}
    # An older report says nothing about this week, so it is neither new nor cleared.
    current = {g_out[f'{s}_team']: bool((c.get('injury_current') or {}).get(s)) for s in ('home', 'away')}
    outdated = lambda f: any(f.startswith(f'{team} {st}:') for team, ok in current.items() if not ok for st in ('Out', 'Doubtful', 'Questionable'))
    t['facts'] = [f for f in t['facts'] if not outdated(f)]
    t['events'] = [e for e in t['events'] if not outdated(e[2])]
    weather_posted = any(e[2].startswith('Weather:') for e in t['events'])
    now_facts = facts(g_out)
    seen = {' hot:': True, ' cold:': True, 'QB:': any((((c.get('qb') or {}).get(s) or {}).get('available') for s in ('home', 'away'))), 'QB status:': any((((c.get('qb') or {}).get(s) or {}).get('available') for s in ('home', 'away'))), 'Out:': c.get('key_absences') is not None, 'Doubtful:': c.get('key_absences') is not None, 'Questionable:': c.get('key_absences') is not None, 'Weather:': bool((g_out.get('weather') or {}).get('available'))}

    def observable(f):
        for k, ok in seen.items():
            if k in f:
                return ok
        return c.get('roster_moves') is not None
    carried = [f for f in t['facts'] if not observable(f)]
    now_facts = sorted(set(now_facts) | set(carried))
    if t['facts'] or t['points'][:-1]:
        before = set(t['facts'])
        for f in now_facts:
            if f not in before and not (f.startswith('Weather:') and weather_posted):
                t['events'].append([stamp, 'new', f])
        for f in before - set(now_facts):
            if f.startswith('Weather:'):
                continue
            t['events'].append([stamp, 'cleared', f])
    change = forecast_change(t, g_out, stamp)
    if change:
        t['log'] = (t.get('log', []) + [change])[-LOG_KEEP:]
        t['events'].append([stamp, 'forecast', change['text']])
    t['facts'] = now_facts
    cutoff = model.iso(now - timedelta(hours=FACTS_KEEP_HOURS))
    t['events'] = [e for e in t['events'] if e[0] >= cutoff][-20:]
    return t

def forecast_change(t: dict, g_out: dict, stamp: str) -> dict | None:
    """Record a material forecast change and only the causes shown by its inputs."""
    cur, qbs = g_out['current'], (g_out.get('context') or {}).get('qb') or {}
    state = {'p': cur['home_win_probability'], 'pick': cur.get('predicted_winner'), 'engine': cur.get('engine'),
             'results': (cur.get('data_as_of') or {}).get('results'),
             'extra': {k: (cur.get('drivers') or {}).get(k) for k in model.EXTRA_NAMES},
             'qb': {s: [q.get('projected'), q.get('uncertain_reason') or q.get('reason'), q.get('elo')] for s, q in qbs.items()}}
    old = t.get('last')
    moved = bool(old) and (abs(old['p'] - state['p']) >= TRAIL_MIN_MOVE or old['pick'] != state['pick'])
    # Keep the old state until a change is recorded, so small moves add up.
    if not old or moved:
        t['last'] = state
    if not moved:
        return None
    causes = []
    for s in ('away', 'home'):
        a, b = old['qb'].get(s) or [None] * 3, state['qb'].get(s) or [None] * 3
        team = g_out[f'{s}_team']
        if a[0] != b[0]:
            causes.append(f"{team} QB assumption changed from {a[0] or 'unknown'} to {b[0] or 'unknown'}")
        elif a[1] != b[1]:
            causes.append(f"{team} QB status changed" + (f': {b[1]}' if b[1] else ''))
        elif a[2] != b[2]:
            causes.append(f'{team} QB evidence changed')
    for k, name in model.EXTRA_NAMES.items():
        a, b = (old.get('extra') or {}).get(k), state['extra'][k]
        if a is not None and b is not None and abs(a - b) >= 1:
            causes.append(f'{name.lower()} changed from {a:+.0f} to {b:+.0f} Elo')
    if old['results'] != state['results']:
        causes.append('newer game results')
    if old['engine'] != state['engine']:
        causes.append(f"model updated from {old['engine']} to {state['engine']}")
    home = g_out['home_team']
    text = f"Forecast: {home} win chance {old['p']:.0%} to {state['p']:.0%}"
    if old['pick'] != state['pick']:
        text += f"; pick changed from {old['pick']} to {state['pick']}"
    text += '. ' + ('Inputs that changed: ' + '; '.join(causes) if causes else 'The saved inputs do not show why') + '.'
    return {'at': stamp, 'home_probability_before': old['p'], 'home_probability_after': state['p'],
            'pick_before': old['pick'], 'pick_after': state['pick'], 'causes': causes, 'text': text}

def prune_trail(trail: dict, keep_ids: set, now: datetime) -> dict:
    cutoff = model.iso(now - timedelta(days=TRAIL_KEEP_DAYS))
    return {k: v for k, v in trail.items() if k in keep_ids and v['points'] and (v['points'][-1][0] >= cutoff)}

def freshness(sources: dict, now: datetime, in_season: bool) -> dict:
    rules = {'schedule': (('schedule', 'source_updated'), STALE_HOURS), 'injuries': (('injuries', 'source_updated'), STALE_HOURS), 'depth_chart': (('depth_chart', 'source_updated'), STALE_HOURS), 'news': (('news', 'fetched_at'), STALE_HOURS), 'rosters': (('rosters', 'source_updated'), 8 * 24), 'player_stats': (('player_stats', 'source_updated'), 8 * 24)}
    out = {}
    for name, ((src, field), limit) in rules.items():
        s = sources.get(src) or {}
        ts = _dt(s.get(field))
        if s.get('available') is False:
            out[name] = {'updated': None, 'age_hours': None, 'limit_hours': limit, 'stale': in_season, 'state': 'unavailable'}
            continue
        age = round((now - ts).total_seconds() / 3600, 1) if ts else None
        stale = in_season and (age is None or age > limit)
        out[name] = {'updated': s.get(field), 'age_hours': age, 'limit_hours': limit, 'stale': stale, 'state': 'stale' if stale else 'fresh'}
    return out
INJURY_REPORT_URL = 'https://www.nfl.com/injuries/'
NEWS_PANEL_CATEGORIES = ('injury', 'suspension', 'roster', 'lineup', 'local', 'coaching')

def classify_fact(text: str) -> dict:
    if ' has clinched ' in text or text.endswith(' is out of the playoffs'):
        return {'source': 'Be Fierce calculation from final scores', 'verification': 'calculated', 'factor': 'Playoff status', 'model_input': ' has clinched ' in text and variants.uses('clinch'), 'summary': 'Mathematically certain even if every tiebreaker goes against the team.' if ' has clinched ' in text else 'Mathematically certain from current records.'}
    if text.startswith('Forecast:'):
        return {'source': 'Be Fierce model', 'verification': 'calculated', 'factor': 'Forecast', 'model_input': True, 'summary': 'Compares this forecast with the last one recorded.'}
    if ' QB status: ' in text:
        return {'source': 'Injury reports, depth charts and game starts via nflverse', 'verification': 'calculated', 'factor': 'Starting QB', 'model_input': True, 'summary': 'No starter is confirmed. The QB scenarios show each assumption.'}
    if ' QB: ' in text:
        return {'source': 'Team depth chart via nflverse', 'verification': 'reported', 'factor': 'Starting QB', 'model_input': '(new starter)' in text, 'summary': "Projected starter from the team's latest depth chart (teams publish these unofficially)."}
    for st in ('Out:', 'Doubtful:', 'Questionable:'):
        if f' {st} ' in text:
            return {'source': 'Official NFL injury report via nflverse', 'verification': 'official', 'factor': 'Injuries', 'model_input': st != 'Questionable:' and variants.uses('injuries'), 'url': INJURY_REPORT_URL, 'summary': f'Official game designation: {st[:-1]}.'}
    if ' hot:' in text or ' cold:' in text:
        return {'source': 'Be Fierce model, from final scores', 'verification': 'calculated', 'factor': 'Recent form' if ' QB ' not in text else 'QB form', 'model_input': ' QB ' not in text or variants.uses('qb_form'), 'summary': 'Recent results compared with what Elo expected.'}
    if text.startswith('Weather:'):
        return {'source': 'National Weather Service forecast', 'verification': 'official', 'factor': 'Weather', 'model_input': False, 'summary': 'Forecast for kickoff; shown for context, not a model input.'}
    return {'source': 'Weekly team rosters via nflverse', 'verification': 'official', 'factor': 'Roster', 'model_input': False, 'summary': 'Roster status change between the two latest weekly rosters.'}

def _team_of(text: str, g_out: dict) -> str | None:
    for side in ('away', 'home'):
        if text.startswith(g_out[f'{side}_team'] + ' '):
            return g_out[f'{side}_team']
    return None

def what_changed(g_out: dict, news_items: list[dict], news_stale: bool, now: datetime) -> list[dict]:
    out = []
    for c in g_out.get('changes') or []:
        info = classify_fact(c['text'])
        out.append({'at': c['at'], 'kind': c['kind'], 'text': c['text'], 'team': _team_of(c['text'], g_out), 'player': None, 'url': info.pop('url', None), 'stale': False, **info})
    names = {}
    c = g_out.get('context') or {}
    for side in ('away', 'home'):
        team = g_out[f'{side}_team']
        q = (c.get('qb') or {}).get(side) or {}
        if q.get('projected'):
            names[q['projected']] = team
        for p in ((g_out.get('injuries') or {}).get(side) or {}).get('players', []):
            if p.get('name'):
                names[p['name']] = team
    for it in news_items or []:
        if it.get('category') not in NEWS_PANEL_CATEGORIES:
            continue
        player = next((n for n in names if n and n in it['title']), None)
        teams = it.get('teams') or []
        out.append({'at': it['seen_at'], 'kind': 'news', 'text': it['title'], 'team': names.get(player) or (teams[0] if len(teams) == 1 else None), 'player': player, 'url': it['url'], 'source': it['outlet'], 'verification': it.get('verification', 'reported'), 'factor': it.get('factor', 'Context'), 'model_input': bool(it.get('factor_is_model_input')), 'stale': news_stale, 'summary': f"Headline only; the full story is at {it['outlet']}. " + ('Context only: news never changes a pick by itself.' if not it.get('factor_is_model_input') else 'A QB change counts only once the depth chart or injury report confirms it.')})
    out.sort(key=lambda x: x['at'], reverse=True)
    return out[:12]
