from __future__ import annotations
from collections import Counter
from datetime import datetime, timedelta, timezone
import model
import timeline

def _ts(v):
    try:
        return datetime.strptime(v, '%Y-%m-%dT%H:%M:%SZ').replace(tzinfo=timezone.utc)
    except (TypeError, ValueError):
        return None

def run(payload: dict, games: list[dict], now: datetime, rosters: dict, injuries: dict, stored_list: list, in_season: bool) -> dict:
    checks = []
    opening, finals = timeline.split_picks(stored_list)
    stored = {gid: timeline.official(opening, finals, gid) for gid in opening.keys() | finals.keys()}

    def add(name, ok, detail, warn_only=False):
        checks.append({'name': name, 'status': 'PASS' if ok else 'WARN' if warn_only else 'FAIL', 'detail': detail})
    season = payload['season']
    sg = [g for g in games if g['season'] == season]
    reg = [g for g in sg if g['game_type'] == 'REG']
    per_team = Counter((t for g in reg for t in (g['home'], g['away'])))
    bad = {t: n for t, n in per_team.items() if n != 17}
    add('Schedule: 17 regular-season games per team', not bad and len(per_team) == 32, f'{len(reg)} games, {len(per_team)} teams' + (f'; off: {bad}' if bad else ''), warn_only=not in_season)
    dup = [f'{t} wk{w}' for (t, w), n in Counter(((t, g['week']) for g in reg for t in (g['home'], g['away']))).items() if n > 1]
    add('Schedule: no team plays twice in a week', not dup, ', '.join(dup[:5]) or 'ok')
    future_scored = [g['game_id'] for g in sg if g['played'] and g['kickoff'] > now]
    add('Results: no scores on games not yet played', not future_scored, ', '.join(future_scored[:5]) or 'ok')
    neg = [g['game_id'] for g in sg if g['played'] and (g['home_score'] < 0 or g['away_score'] < 0)]
    add('Results: scores are valid', not neg, ', '.join(neg) or 'ok')
    missing = [g['game_id'] for g in sg if not g['played'] and g['kickoff'] < now - timedelta(hours=8)]
    add('Results: finished games have final scores', not missing, f"waiting on {', '.join(missing[:5])}" if missing else 'all in', warn_only=True)
    st = payload['standings']
    w, l = (sum((t['w'] for t in st)), sum((t['l'] for t in st)))
    played_reg = sum((1 for g in reg if g['played']))
    ties = sum((1 for g in reg if g['played'] and g['home_score'] == g['away_score']))
    add('Standings: wins equal losses league-wide', w == l, f'{w} wins, {l} losses')
    add('Standings: every played game counted', w + ties == played_reg, f'{played_reg} games played, {w} wins + {ties} ties')
    up = payload['upcoming']
    unpicked = [g['game_id'] for g in up if not g['prediction'] and g['prediction_status'] not in ('waiting for prior results', 'too close to kickoff')]
    add('Picks: every game in the next 8 days has a locked pick', not unpicked, ', '.join(unpicked) or f'{len(up)} games')
    late = [p['game_id'] for p in list(opening.values()) + list(finals.values()) if p['created_at'] >= p['kickoff']]
    add('Picks: every stored pick was made before kickoff', not late, ', '.join(late) or f'{len(opening)} opening, {len(finals)} final')
    due = [g['game_id'] for g in payload['upcoming'] if not g.get('final') and _ts(g['final_lock_at']) and (now >= _ts(g['final_lock_at'])) and (g['prediction_status'] != 'waiting for prior results')]
    add('Picks: final pick locked 2 hours before kickoff', not due, ', '.join(due) or 'on schedule')
    late_f = [p['game_id'] for p in finals.values() if p.get('late')]
    add('Picks: no final pick locked late', not late_f, ', '.join(late_f[-5:]) or f'{len(finals)} finals on time', warn_only=True)
    ranged = [g['game_id'] for g in up if g['prediction'] and (not 0.5 <= g['prediction']['win_probability'] <= 1)]
    add('Picks: probabilities between 50% and 100%', not ranged, ', '.join(ranged) or 'ok')
    rr = payload.get('run_records') or {}
    add('Runs: inputs saved for every open game', not rr.get('failed'), ', '.join(rr.get('failed') or []) or f"{rr.get('saved', 0)} saved", warn_only=True)
    final_ids = {g['game_id'] for g in games if g['played']}
    should_grade = sum((1 for p in stored.values() if p['game_id'] in final_ids and p['created_at'] < p['kickoff']))
    graded = payload['live_record']['overall']['games']
    add('Grading: every finished pick is graded', graded == should_grade, f'{graded} graded of {should_grade}')
    both = {g['game_id'] for g in up} & {r['game_id'] for r in payload['live_record']['recent']}
    add('Grading: no game both upcoming and graded', not both, ', '.join(both) or 'ok')
    nxt = min((g for g in sg if not g['played'] and g['kickoff'] > now), key=lambda g: g['kickoff'], default=None)
    cw = payload.get('current_week')
    add('Week: current week matches the schedule', nxt is None and cw is None or (nxt and cw == nxt['week']), f"page week {cw}, next scheduled game week {(nxt['week'] if nxt else '-')}", warn_only=not in_season)
    if in_season:
        src = payload['sources']
        upd = _ts(src['schedule'].get('source_updated'))
        add('Fresh: schedule feed updated in the last 48 h', bool(upd) and now - upd < timedelta(hours=48), src['schedule'].get('source_updated') or 'unknown', warn_only=True)
        week = cw
        if week:
            on_report = [t for t, rep in (injuries.get('by_team') or {}).items() if rep.get('week') == week]
            playing = {g[s] for g in up if g['week'] == week for s in ('home_team', 'away_team')}
            first_game = min((_ts(g['kickoff']) for g in up if g['week'] == week), default=None)
            due = first_game and now >= _report_due(first_game)
            add(f'Fresh: week {week} injury reports in', not due or len(set(on_report) & playing) >= len(playing) * 0.75, f'{len(set(on_report) & playing)} of {len(playing)} teams' + ('' if due else ' (not due yet)'), warn_only=True)
        nw = src.get('news') or {}
        checked, total = (nw.get('games_checked', 0), nw.get('games_total', 0))
        add('Fresh: news checked for every upcoming game in the last 24 h', checked == total, f'{checked} of {total} games', warn_only=True)
        down = [o['name'] + (f" ({o['games_checked']} of {o['games_total']} games)" if 'games_total' in o else '') for o in nw.get('outlets', []) if o['failed']]
        add('Fresh: every news source checked', not down, 'incomplete: ' + ', '.join(down) if down else 'all working', warn_only=True)
        add('Fresh: snap counts loaded', (src.get('snap_counts') or {}).get('available') is not False or not week or week < 3, (src.get('snap_counts') or {}).get('source_updated') or 'unavailable; age, time played and missing regulars are not used', warn_only=True)
        ps = src.get('player_stats') or {}
        tw = ps.get('through_week')
        add('Fresh: player stats include last completed week', not ps.get('available') or not week or (tw or 0) >= week - 2, f'through week {tw}, current week {week}', warn_only=True)
        fr = payload.get('freshness') or {}
        stale = [f"{k.replace('_', ' ')} ({v['age_hours']} h)" if v['age_hours'] is not None else k.replace('_', ' ') for k, v in fr.items() if v['stale']]
        add('Fresh: no source older than its limit (24 h; weekly feeds 8 days)', not stale, ', '.join(stale) or 'all fresh')
        add('Fresh: weekly rosters cover the current week', not rosters.get('available') or not week or rosters.get('week', 0) >= week - 1, f"roster week {rosters.get('week')}, current week {week}", warn_only=True)
    if rosters.get('available'):
        not_on = []
        for t, rep in (injuries.get('by_team') or {}).items():
            team_r = (rosters['teams'].get(t) or {}).get('now', {})
            for p in rep.get('players', []):
                if p.get('gsis_id') and team_r and (p['gsis_id'] not in team_r):
                    not_on.append(f"{p['name']} ({t})")
        add("Cross-check: injury-report players are on the team's roster", len(not_on) <= 3, f'{len(not_on)} mismatches' + (f": {', '.join(not_on[:3])}" if not_on else ''), warn_only=True)
        qb_bad = []
        for g in up:
            for side in ('home', 'away'):
                q = ((g.get('context') or {}).get('qb') or {}).get(side) or {}
                stt = None
                if q.get('id'):
                    team_r = (rosters['teams'].get(g[f'{side}_team']) or {}).get('now', {})
                    stt = (team_r.get(q['id']) or {}).get('status')
                if q.get('available') and stt and (stt not in ('ACT', 'INA')):
                    qb_bad.append(f"{q['projected']} {g[side + '_team']} ({stt})")
        add('Cross-check: projected starting QBs are on the active roster', not qb_bad, ', '.join(qb_bad) or 'ok')
    clashes = [f"{c['team']} week {c['week']}" for c in payload.get('starter_conflicts', []) if c['season'] == season]
    add('Cross-check: listed starting QBs had a dropback', not clashes, f"{len(clashes)} corrected from passing stats: {', '.join(clashes[-5:])}" if clashes else 'ok', warn_only=True)
    teams_up = {g[s] for g in up for s in ('home_team', 'away_team')}
    unknown = sorted((t for t in teams_up if t not in model.TEAM_NAMES))
    add('Cross-check: team codes recognised in every source', not unknown, ', '.join(unknown) or 'ok')
    n = Counter((c['status'] for c in checks))
    return {'checked_at': model.iso(now), 'passed': n['PASS'], 'warnings': n['WARN'], 'failures': n['FAIL'], 'checks': checks}

def _report_due(first_kickoff: datetime) -> datetime:
    back = (first_kickoff.weekday() - 2) % 7 or 7
    return (first_kickoff - timedelta(days=back)).replace(hour=21, minute=0, second=0, microsecond=0)
