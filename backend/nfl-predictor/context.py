from __future__ import annotations
import csv
import io
import logging
import math
import urllib.request
from datetime import datetime, timedelta, timezone
import model
LOG = logging.getLogger()
BASE = 'https://github.com/nflverse/nflverse-data/releases/download'
PLAYER_WEEK_URL = BASE + '/stats_player/stats_player_week_{season}.csv'
TEAM_WEEK_URL = BASE + '/stats_team/stats_team_week_{season}.csv'
DEPTH_URL = BASE + '/depth_charts/depth_charts_{season}.csv'
VENUES = {'ATL97': (33.7554, -84.4008), 'BAL00': (39.278, -76.6227), 'BOS00': (42.0909, -71.2643), 'BUF00': (42.7738, -78.787), 'CAR00': (35.2258, -80.8528), 'CHI98': (41.8623, -87.6167), 'CIN00': (39.0955, -84.5161), 'CLE00': (41.5061, -81.6995), 'DAL00': (32.7473, -97.0945), 'DEN00': (39.7439, -105.0201), 'DET00': (42.34, -83.0456), 'GNB00': (44.5013, -88.0622), 'HOU00': (29.6847, -95.4107), 'IND00': (39.7601, -86.1639), 'JAX00': (30.3239, -81.6373), 'KAN00': (39.0489, -94.4839), 'LAX01': (33.9535, -118.3392), 'MIA00': (25.958, -80.2389), 'MIN01': (44.9738, -93.2581), 'NAS00': (36.1665, -86.7713), 'NOR00': (29.9511, -90.0812), 'NYC01': (40.8135, -74.0745), 'PHI00': (39.9008, -75.1675), 'PHO00': (33.5276, -112.2626), 'PIT00': (40.4468, -80.0158), 'SEA00': (47.5952, -122.3316), 'SFO01': (37.403, -121.97), 'TAM00': (27.9759, -82.5033), 'VEG00': (36.0909, -115.1833), 'WAS00': (38.9076, -76.8645)}
INTERNATIONAL = {'wembley': (51.556, -0.2796, 'London'), 'tottenham': (51.6043, -0.0664, 'London'), 'bernabeu': (40.4531, -3.6883, 'Madrid'), 'melbourne': (-37.82, 144.9834, 'Melbourne'), 'banorte': (19.3029, -99.1505, 'Mexico City'), 'azteca': (19.3029, -99.1505, 'Mexico City'), 'bayern': (48.2188, 11.6247, 'Munich'), 'allianz': (48.2188, 11.6247, 'Munich'), 'stade de france': (48.9245, 2.3602, 'Paris'), 'maracana': (-22.9122, -43.2302, 'Rio de Janeiro'), 'olympiastadion': (52.5147, 13.2395, 'Berlin'), 'deutsche bank park': (50.0686, 8.6455, 'Frankfurt'), 'croke': (53.3607, -6.2512, 'Dublin')}
KEY_STATUSES = ('Out', 'Doubtful', 'Questionable')
STALE_DEPTH_DAYS = 1

def _f(v) -> float:
    try:
        return float(v) if v not in ('', 'NA', None) else 0.0
    except ValueError:
        return 0.0

def miles(a, b) -> int:
    la1, lo1, la2, lo2 = map(math.radians, (a[0], a[1], b[0], b[1]))
    h = math.sin((la2 - la1) / 2) ** 2 + math.cos(la1) * math.cos(la2) * math.sin((lo2 - lo1) / 2) ** 2
    return round(3958.8 * 2 * math.asin(math.sqrt(h)))

def venue_coords(g: dict):
    name = g['stadium'].lower()
    for key, (lat, lon, city) in INTERNATIONAL.items():
        if key in name:
            return ((lat, lon), city)
    c = VENUES.get(g['stadium_id'])
    return (c, None) if c else (None, None)

def load_csv(url: str, ua: str, fetch) -> tuple[list[dict], str | None]:
    from handler import last_modified_iso
    body, headers = fetch(url, ua, attempts=2)
    return (list(csv.DictReader(io.StringIO(body.decode('utf-8-sig')))), last_modified_iso(headers))

def latest_depth_rows(text_stream, max_rows: int=250000) -> list[dict]:
    rows, latest, first_dt = ([], {}, None)
    for i, row in enumerate(csv.DictReader(text_stream)):
        dt = row.get('dt', '')
        first_dt = first_dt or dt
        if i >= max_rows or dt[:10] < _days_before(first_dt, 3):
            break
        team = model.TEAM_ALIASES.get(row['team'], row['team'])
        if latest.setdefault(team, dt) == dt:
            rows.append(row)
    return rows

def stream_latest_depth(url: str, ua: str) -> list[dict]:
    req = urllib.request.Request(url, headers={'User-Agent': ua})
    with urllib.request.urlopen(req, timeout=60) as r:
        return latest_depth_rows(io.TextIOWrapper(r, encoding='utf-8-sig', newline=''))

def _days_before(iso: str, days: int) -> str:
    try:
        return (datetime.strptime(iso[:10], '%Y-%m-%d') - timedelta(days=days)).strftime('%Y-%m-%d')
    except ValueError:
        return '0000-00-00'

def load_all(season: int, ua: str, fetch, depth_loader=stream_latest_depth) -> dict:
    out = {'player_week': None, 'team_week': None, 'depth': None, 'updated': {}, 'errors': [], 'stats_season': {}}
    for key, url in (('player_week', PLAYER_WEEK_URL), ('team_week', TEAM_WEEK_URL)):
        for yr in (season, season - 1):
            try:
                rows, upd = load_csv(url.format(season=yr), ua, fetch)
                rows = [r for r in rows if r.get('season_type', 'REG') in ('REG', 'POST')]
                if not rows or 'team' not in rows[0] or 'week' not in rows[0]:
                    raise ValueError('no rows or unexpected schema')
                out[key], out['updated'][key], out['stats_season'][key] = (rows, upd, yr)
                break
            except Exception as e:
                LOG.warning('%s %s unavailable: %s', key, yr, e)
        if out[key] is None:
            out['errors'].append(key)
    try:
        rows = depth_loader(DEPTH_URL.format(season=season), ua)
        if not rows or 'pos_abb' not in rows[0]:
            raise ValueError('unexpected schema')
        out['depth'] = rows
        out['updated']['depth'] = max((r['dt'] for r in rows))
    except Exception as e:
        LOG.warning('depth chart unavailable: %s', e)
        out['errors'].append('depth')
    return out

def season_player_totals(rows: list[dict]) -> tuple[dict, dict, int]:
    players, teams, through = ({}, {}, 0)
    for r in rows:
        if r.get('season_type') not in ('REG', '', None):
            continue
        team = model.TEAM_ALIASES.get(r['team'], r['team'])
        through = max(through, int(r['week'] or 0))
        p = players.setdefault(r['player_id'], {'id': r['player_id'], 'name': r.get('player_display_name') or r.get('player_name', ''), 'pos': r.get('position', ''), 'team': team, 'games': 0, 's': {}, 'last_week': 0})
        wk = int(r['week'] or 0)
        if wk >= p['last_week']:
            p['team'], p['last_week'] = (team, wk)
        p['games'] += 1
        for k in ('completions', 'attempts', 'passing_yards', 'passing_tds', 'passing_interceptions', 'sacks_suffered', 'passing_epa', 'carries', 'rushing_yards', 'rushing_tds', 'receptions', 'targets', 'receiving_yards', 'receiving_tds', 'def_sacks', 'def_interceptions', 'def_tackles_solo', 'def_tackle_assists'):
            p['s'][k] = p['s'].get(k, 0.0) + _f(r.get(k))
        t = teams.setdefault(team, {'attempts': 0.0, 'carries': 0.0, 'targets': 0.0})
        for k in t:
            t[k] += _f(r.get(k))
    return (players, teams, through)

def _usage(p: dict, team_tot: dict) -> tuple[str, float] | None:
    s, pos = (p['s'], p['pos'])
    if pos == 'QB' and team_tot['attempts']:
        return ('team pass attempts', s['attempts'] / team_tot['attempts'])
    if pos in ('RB', 'FB') and team_tot['carries']:
        return ('team carries', s['carries'] / team_tot['carries'])
    if pos in ('WR', 'TE') and team_tot['targets']:
        return ('team targets', s['targets'] / team_tot['targets'])
    return None

def is_key_player(p: dict, team_tot: dict) -> str | None:
    s = p['s']
    u = _usage(p, team_tot or {'attempts': 0, 'carries': 0, 'targets': 0})
    if u:
        label, share = u
        floor = {'team pass attempts': 0.4, 'team carries': 0.3, 'team targets': 0.15}[label]
        if share >= floor:
            return f'{share:.0%} of {label}'
    if s['def_sacks'] >= 3:
        return f"{s['def_sacks']:g} sacks"
    if s['def_interceptions'] >= 2:
        return f"{s['def_interceptions']:g} INTs"
    return None

def qb_starts(rows: list[dict]) -> dict:
    per: dict[str, list] = {}
    for r in rows:
        if r.get('position') != 'QB' or r.get('season_type') not in ('REG', 'POST', '', None):
            continue
        att, sk = (_f(r.get('attempts')), _f(r.get('sacks_suffered')))
        if att < 10:
            continue
        anya = (_f(r.get('passing_yards')) + 20 * _f(r.get('passing_tds')) - 45 * _f(r.get('passing_interceptions')) - _f(r.get('sack_yards_lost'))) / (att + sk)
        per.setdefault(r['player_id'], []).append((int(r.get('week') or 0), anya))
    return {k: [m for _, m in sorted(v)] for k, v in per.items()}

def team_leaders(players: dict, teams: dict, team: str) -> dict:
    mine = [p for p in players.values() if p['team'] == team]
    tt = teams.get(team, {'targets': 0})

    def top(key, n, pos=None):
        c = [p for p in mine if p['s'][key] > 0 and (pos is None or p['pos'] in pos)]
        return sorted(c, key=lambda p: -p['s'][key])[:n]
    out = {}
    qb = top('attempts', 1, ('QB',))
    if qb:
        s = qb[0]['s']
        drop = s['attempts'] + s['sacks_suffered']
        out['passer'] = {'name': qb[0]['name'], 'games': qb[0]['games'], 'line': f"{s['completions']:.0f}/{s['attempts']:.0f}, {s['passing_yards']:.0f} yds, {s['passing_tds']:.0f} TD, {s['passing_interceptions']:.0f} INT", 'epa_per_dropback': round(s['passing_epa'] / drop, 2) if drop else None}
    out['rushers'] = [{'name': p['name'], 'pos': p['pos'], 'games': p['games'], 'line': f"{p['s']['carries']:.0f} car, {p['s']['rushing_yards']:.0f} yds, {p['s']['rushing_tds']:.0f} TD"} for p in top('rushing_yards', 2, ('RB', 'FB', 'QB', 'WR'))[:1]]
    out['receivers'] = [{'name': p['name'], 'pos': p['pos'], 'games': p['games'], 'line': f"{p['s']['receptions']:.0f} rec, {p['s']['receiving_yards']:.0f} yds, {p['s']['receiving_tds']:.0f} TD", 'target_share': round(p['s']['targets'] / tt['targets'], 3) if tt.get('targets') else None} for p in top('receiving_yards', 2)]
    out['pass_rusher'] = [{'name': p['name'], 'pos': p['pos'], 'line': f"{p['s']['def_sacks']:g} sacks"} for p in top('def_sacks', 1)]
    return out

def team_form(team_rows: list[dict], games: list[dict], season: int, team: str, n: int=4) -> dict | None:
    by_game = {}
    for r in team_rows:
        t = model.TEAM_ALIASES.get(r['team'], r['team'])
        by_game.setdefault(r['game_id'], {})[t] = r
    played = [g for g in games if g['season'] == season and g['game_type'] == 'REG' and g['played'] and (team in (g['home'], g['away']))]
    if not played:
        return None
    recent = played[-n:]

    def plays(r):
        return _f(r.get('attempts')) + _f(r.get('sacks_suffered')) + _f(r.get('carries'))

    def epa(r):
        return _f(r.get('passing_epa')) + _f(r.get('rushing_epa'))

    def giveaways(r):
        return _f(r.get('passing_interceptions')) + _f(r.get('sack_fumbles_lost')) + _f(r.get('rushing_fumbles_lost')) + _f(r.get('receiving_fumbles_lost'))
    o_epa = o_pl = d_epa = d_pl = 0.0
    have = 0
    for g in recent:
        rows = by_game.get(g['game_id'], {})
        opp = g['away'] if g['home'] == team else g['home']
        if team in rows and opp in rows:
            have += 1
            o_epa += epa(rows[team])
            o_pl += plays(rows[team])
            d_epa += epa(rows[opp])
            d_pl += plays(rows[opp])
    tov = 0.0
    for g in played:
        rows = by_game.get(g['game_id'], {})
        opp = g['away'] if g['home'] == team else g['home']
        if team in rows and opp in rows:
            tov += giveaways(rows[opp]) - giveaways(rows[team])
    results = []
    for g in recent:
        mine, theirs = (g['home_score'], g['away_score']) if g['home'] == team else (g['away_score'], g['home_score'])
        results.append('W' if mine > theirs else 'L' if mine < theirs else 'T')
    pf = sum((g['home_score'] if g['home'] == team else g['away_score'] for g in recent))
    pa = sum((g['away_score'] if g['home'] == team else g['home_score'] for g in recent))
    return {'games': len(recent), 'results': ''.join(results), 'points_for_avg': round(pf / len(recent), 1), 'points_against_avg': round(pa / len(recent), 1), 'off_epa_per_play': round(o_epa / o_pl, 3) if have and o_pl else None, 'def_epa_per_play': round(d_epa / d_pl, 3) if have and d_pl else None, 'turnover_margin_season': int(tov) if have else None}

def projected_qbs(depth_rows: list[dict] | None) -> dict:
    out: dict[str, list] = {}
    for r in depth_rows or []:
        if r.get('pos_abb') != 'QB':
            continue
        team = model.TEAM_ALIASES.get(r['team'], r['team'])
        try:
            rank = int(r.get('pos_rank') or 99)
        except ValueError:
            rank = 99
        out.setdefault(team, []).append((rank, r.get('player_name', ''), r.get('gsis_id', '')))
    return {t: [{'name': n, 'id': i} for _, n, i in sorted(set(v))] for t, v in out.items()}
UNAVAILABLE_ROSTER = {'RES': 'on the reserve list', 'CUT': 'released', 'EXE': 'on the exempt list', 'RET': 'retired', 'TRD': 'traded', 'TRT': 'traded', 'TRC': 'traded'}

def qb_status(team: str, depth: dict, injuries_by_team: dict, injury_current: bool, tracker, name_by_id: dict, roster_status=None) -> dict:
    qbs = depth.get(team) or []
    if not qbs:
        return {'available': False, 'reason': 'No depth chart'}
    inj = {p.get('gsis_id'): p['status'] for p in (injuries_by_team.get(team) or {}).get('players', [])}
    starter, note = (qbs[0], None)
    for cand in qbs:
        why = None
        rs = roster_status(cand['id']) if roster_status else None
        if rs in UNAVAILABLE_ROSTER:
            why = f"{cand['name']} {UNAVAILABLE_ROSTER[rs]}"
        elif injury_current and inj.get(cand['id']) in ('Out', 'Doubtful'):
            why = f"{cand['name']} listed {inj[cand['id']]}"
        if why is None:
            starter = cand
            break
        note = note or why
    else:
        return {'available': False, 'reason': 'No available QB on the depth chart', 'note': note}
    last_id = tracker.last(team)
    change = tracker.is_change(team, starter['id'])
    designation = inj.get(starter['id']) if injury_current else None
    backup = None
    for cand in qbs[qbs.index(starter) + 1:]:
        rs = roster_status(cand['id']) if roster_status else None
        if rs in UNAVAILABLE_ROSTER or (injury_current and inj.get(cand['id']) in ('Out', 'Doubtful')):
            continue
        backup = {'name': cand['name'], 'id': cand['id'], 'change': tracker.is_change(team, cand['id'])}
        break
    return {'available': True, 'projected': starter['name'], 'id': starter['id'], 'last_start': name_by_id.get(last_id, None) if last_id else None, 'change': change, 'note': note, 'designation': designation, 'backup': backup}

def schedule_factors(g: dict, games: list[dict], home_venue: dict) -> list[dict]:
    f = []
    hr, ar = (g['home_rest'], g['away_rest'])
    for side, rest in (('home', hr), ('away', ar)):
        if rest is None:
            continue
        team = g[side]
        if rest >= 13:
            f.append({'type': 'bye', 'team': team, 'text': f'{team} coming off a bye ({rest} days rest)'})
        elif rest <= 5:
            f.append({'type': 'short_week', 'team': team, 'text': f'{team} on a short week ({rest} days rest)'})
    if hr is not None and ar is not None and (abs(hr - ar) >= 3) and (not any((x['type'] in ('bye',) for x in f))):
        more = g['home'] if hr > ar else g['away']
        f.append({'type': 'rest_edge', 'team': more, 'text': f'Rest edge {more}: {max(hr, ar)} vs {min(hr, ar)} days'})
    if g.get('div_game'):
        f.append({'type': 'division', 'text': 'Division game'})
    coords, city = venue_coords(g)
    if city:
        f.append({'type': 'international', 'text': f'International game in {city}'})
    if coords:
        for side in ('away', 'home') if g['neutral'] or city else ('away',):
            hv = home_venue.get(g[side])
            if hv:
                d = miles(hv, coords)
                if d >= 1500:
                    f.append({'type': 'travel', 'team': g[side], 'text': f'{g[side]} travels {d:,} miles'})
    if model.kickoff_eastern_hour(g['kickoff']) >= 19:
        f.append({'type': 'primetime', 'text': 'Prime-time kickoff'})
    return f

def home_venues(games: list[dict], season: int) -> dict:
    counts: dict[str, dict] = {}
    for g in games:
        if g['season'] == season and (not g['neutral']) and (g['stadium_id'] in VENUES) and (not venue_coords(g)[1]):
            c = counts.setdefault(g['home'], {})
            c[g['stadium_id']] = c.get(g['stadium_id'], 0) + 1
    return {t: VENUES[max(c, key=c.get)] for t, c in counts.items()}

def key_absences(team: str, injuries: dict, players: dict, teams: dict) -> list[dict]:
    rep = (injuries.get('by_team') or {}).get(team)
    if not rep:
        return []
    out = []
    for p in rep['players']:
        sp = players.get(p.get('gsis_id'))
        if not sp:
            continue
        why = is_key_player(sp, teams.get(team))
        if why:
            out.append({'name': p['name'], 'position': p['position'], 'status': p['status'], 'injury': p['injury'], 'impact': why})
    order = {s: i for i, s in enumerate(KEY_STATUSES)}
    return sorted(out, key=lambda x: order.get(x['status'], 9))
