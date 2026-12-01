from __future__ import annotations
from datetime import datetime, timedelta, timezone
import model
FINAL_LOCK_BEFORE = timedelta(hours=2)
FINAL_WINDOW = timedelta(hours=3)
TRAIL_KEY = '__trail__'
TRAIL_MIN_MOVE = 0.005
TRAIL_KEEP_DAYS = 10
FACTS_KEEP_HOURS = 72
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
    weather_posted = any(e[2].startswith('Weather:') for e in t['events'])
    now_facts = facts(g_out)
    c = g_out.get('context') or {}
    seen = {' hot:': True, ' cold:': True, 'QB:': any((((c.get('qb') or {}).get(s) or {}).get('available') for s in ('home', 'away'))), 'Out:': c.get('key_absences') is not None, 'Doubtful:': c.get('key_absences') is not None, 'Questionable:': c.get('key_absences') is not None, 'Weather:': bool((g_out.get('weather') or {}).get('available'))}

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
    t['facts'] = now_facts
    cutoff = model.iso(now - timedelta(hours=FACTS_KEEP_HOURS))
    t['events'] = [e for e in t['events'] if e[0] >= cutoff][-20:]
    return t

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
    if ' QB: ' in text:
        return {'source': 'Team depth chart via nflverse', 'verification': 'reported', 'factor': 'Starting QB', 'model_input': '(new starter)' in text, 'summary': "Projected starter from the team's latest depth chart (teams publish these unofficially)."}
    for st in ('Out:', 'Doubtful:', 'Questionable:'):
        if f' {st} ' in text:
            return {'source': 'Official NFL injury report via nflverse', 'verification': 'official', 'factor': 'Injuries', 'model_input': False, 'url': INJURY_REPORT_URL, 'summary': f'Official game designation: {st[:-1]}.'}
    if ' hot:' in text or ' cold:' in text:
        return {'source': 'Be Fierce model, from final scores', 'verification': 'calculated', 'factor': 'Recent form' if ' QB ' not in text else 'QB form (shown, not weighted)', 'model_input': ' QB ' not in text, 'summary': 'Recent results compared with what Elo expected.'}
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
