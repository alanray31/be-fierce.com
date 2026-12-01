from __future__ import annotations
import json
import sys
from datetime import datetime
BANNED = ('moneyline', 'spread_line', 'sportsbook', 'over_odds', 'under_odds', 'total_line')

def _ts(v) -> bool:
    try:
        datetime.strptime(v, '%Y-%m-%dT%H:%M:%SZ')
        return True
    except (TypeError, ValueError):
        return False

def validate(d: dict) -> list[str]:
    errs = []
    if d.get('schema_version') != 2:
        errs.append('schema_version must be 2')
    for k in ('generated_at', 'model_version', 'season', 'upcoming', 'standings', 'live_record', 'backtest', 'sources'):
        if k not in d:
            errs.append(f'missing key {k}')
    if errs:
        return errs
    if not _ts(d['generated_at']):
        errs.append('generated_at not ISO UTC')
    text = json.dumps(d).lower()
    for b in BANNED:
        if b in text:
            errs.append(f'betting field present: {b}')
    for g in d['upcoming']:
        p = g.get('prediction')
        if not p:
            continue
        for k in ('game_id', 'home_team', 'away_team', 'kickoff', 'predicted_winner', 'win_probability', 'model_version', 'created_at', 'data_cutoff', 'explanation'):
            if k not in p:
                errs.append(f"{g['game_id']}: prediction missing {k}")
        wp = p.get('win_probability')
        if not isinstance(wp, (int, float)) or not 0.5 <= wp <= 1.0:
            errs.append(f"{g['game_id']}: win_probability out of range: {wp}")
        for k in ('kickoff', 'created_at', 'data_cutoff'):
            if not _ts(p.get(k)):
                errs.append(f"{g['game_id']}: bad timestamp {k}")
        if _ts(p.get('created_at')) and _ts(p.get('kickoff')) and (p['created_at'] >= p['kickoff']):
            errs.append(f"{g['game_id']}: prediction created after kickoff")
        if p.get('predicted_winner') not in (p.get('home_team'), p.get('away_team')):
            errs.append(f"{g['game_id']}: winner not a participant")
        if not isinstance(p.get('qb_adjustment', 0), (int, float)):
            errs.append(f"{g['game_id']}: qb_adjustment not numeric")
        for pk in ('prediction', 'current', 'final'):
            q = g.get(pk)
            if not q:
                continue
            ph, pa = (q.get('home_win_probability'), q.get('away_win_probability'))
            if pa is not None and abs(ph + pa - 1.0) > 0.0002:
                errs.append(f"{g['game_id']}: {pk} probabilities do not total 100%")
            ps = q.get('projected_score')
            if ps:
                if ps['home'] < 0 or ps['away'] < 0:
                    errs.append(f"{g['game_id']}: {pk} negative projected score")
                lead = g['home_team'] if ps['home'] > ps['away'] else g['away_team']
                if abs(ps['home'] - ps['away']) >= 1 and lead != q['predicted_winner']:
                    errs.append(f"{g['game_id']}: {pk} projected score disagrees with the pick")
        if g.get('forecast_type', 'standard') not in ('standard', 'weighted', 'conditional'):
            errs.append(f"{g['game_id']}: unknown forecast type")
        for side in ('home', 'away'):
            for o in (((g.get('context') or {}).get('qb') or {}).get(side) or {}).get('options', []):
                if o.get('basis') not in ('assumption', 'projected', 'ruled_out') or not o.get('assumption'):
                    errs.append(f"{g['game_id']}: QB scenario without a stated assumption")
                sp = o.get('home_win_probability')
                if (o.get('basis') == 'ruled_out') != (sp is None) or (sp is not None and not 0 <= sp <= 1):
                    errs.append(f"{g['game_id']}: QB scenario probability is wrong")
            if ((g.get('team_context') or {}).get(side) or {}).get('elo', 0):
                errs.append(f"{g['game_id']}: team context must not change the forecast")
        if not isinstance(g.get('flags', []), list):
            errs.append(f"{g['game_id']}: flags malformed")
        for it in g.get('what_changed') or []:
            if it.get('verification') not in ('official', 'reported', 'unconfirmed', 'calculated'):
                errs.append(f"{g['game_id']}: what_changed item without a verification label")
            if it.get('url') and (not str(it['url']).startswith(('https://', 'http://'))):
                errs.append(f"{g['game_id']}: what_changed item with a bad link")
        for k in ('current', 'current_view'):
            cv = g.get(k)
            if cv and (not 0.5 <= cv.get('win_probability', -1) <= 1.0):
                errs.append(f"{g['game_id']}: {k} probability out of range")
        f = g.get('final')
        if f:
            if not _ts(f.get('created_at')) or f['created_at'] >= g['kickoff']:
                errs.append(f"{g['game_id']}: final pick not locked before kickoff")
            if not 0.5 <= f.get('win_probability', -1) <= 1.0:
                errs.append(f"{g['game_id']}: final probability out of range")
        for it in (g.get('news') or {}).get('items', []):
            if not str(it.get('url', '')).startswith(('https://', 'http://')) or not it.get('title'):
                errs.append(f"{g['game_id']}: malformed news item")
    teams = d.get('teams')
    if teams is not None and (not isinstance(teams, dict) or not all((isinstance(k, str) and 2 <= len(k) <= 3 for k in teams))):
        errs.append('teams section malformed')
    rec = d['live_record'].get('overall', {})
    if rec.get('games', 0) and rec.get('correct', 0) + rec.get('incorrect', 0) + rec.get('ties', 0) != rec['games']:
        errs.append('live_record counts do not add up')
    return errs
if __name__ == '__main__':
    data = json.load(open(sys.argv[1], encoding='utf-8'))
    problems = validate(data)
    for p in problems:
        print('INVALID:', p)
    print('data.json VALID' if not problems else f'data.json has {len(problems)} problem(s)')
    sys.exit(1 if problems else 0)
