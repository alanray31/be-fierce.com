from __future__ import annotations
from datetime import datetime, timedelta
import variants
SEVERITY = {'high': 0, 'medium': 1, 'low': 2, 'info': 3}

def report_due(kickoff: datetime) -> datetime:
    back = (kickoff.weekday() - 2) % 7 or 7
    return (kickoff - timedelta(days=back)).replace(hour=21, minute=0, second=0, microsecond=0)

def _wind_mph(w: dict) -> int:
    txt = (w.get('wind') or '0').split(' to ')[-1]
    digits = ''.join((ch for ch in txt if ch.isdigit()))
    return int(digits) if digits else 0

def build(g: dict, kickoff: datetime, now: datetime, qb: dict, injuries: dict, inj_current: dict, key_absences: dict | None, factors: list[dict], roster_moves: dict | None, weather: dict, depth_usable: bool, blocked: bool) -> tuple[list[dict], list[str]]:
    flags, issues = ([], [])
    soon = now >= report_due(kickoff)

    def add(kind, severity, text, team=None, model_input=False):
        flags.append({'type': kind, 'severity': severity, 'text': text, 'team': team, 'model_input': model_input})
    if blocked:
        add('feed_lag', 'high', "An earlier game's final score is not in the results feed yet; ratings wait for it.")
        issues.append('an earlier result is missing from the feed')
    if not depth_usable:
        add('qb_unknown', 'medium', 'Depth chart unavailable or more than 24 hours old: QB changes are not applied.')
        issues.append('QB depth chart unavailable')
    for side in ('away', 'home'):
        team = g[side]
        q = qb.get(side) or {}
        if depth_usable and (not q.get('available')):
            add('qb_unknown', 'high', f"{team}: starting QB unknown ({q.get('reason', 'no data')}).", team)
            issues.append(f'{team} starting QB unknown')
        elif q.get('available'):
            if q.get('change'):
                add('qb_change', 'high', f"{team}: {q['projected']} projected to start; did not start any of the team's last 4 games ({q['elo']:+.0f} Elo)" + (f" (last start: {q['last_start']})" if q.get('last_start') else '') + '.', team, model_input=True)
            if q.get('uncertain'):
                add('qb_uncertain', 'high', f"{team}: {q['uncertain_reason']}. See the QB scenarios.", team, model_input=True)
                issues.append(f'{team} starting QB not settled')
            if q.get('evidence_missing'):
                add('qb_evidence', 'medium', f"{team}: {q['evidence']['reason']}, so the older QB rule is used: -70 Elo for a QB with no recent starts, otherwise no change.", team, model_input=True)
                issues.append(f'{team} QB evidence unavailable')
            if q.get('note'):
                add('qb_depth', 'medium', f"{team}: {q['note']}; next QB on the depth chart used.", team, model_input=True)
        if injuries.get('available') is False:
            pass
        elif soon and (not inj_current.get(side)):
            add('report_pending', 'info', f"{team}: this week's official injury report is not in yet.", team)
    if injuries.get('available') is False:
        add('injuries_unavailable', 'medium', 'Official injury report could not be loaded this refresh.')
        issues.append('injury report unavailable')
    elif injuries.get('stale'):
        add('injuries_stale', 'medium', f"Injury report is from an earlier refresh ({injuries.get('fetched_at')}).")
        issues.append('injury report is from an earlier refresh')
    elif soon and (not (inj_current.get('home') and inj_current.get('away'))):
        issues.append("this week's injury report not in yet")
    for side in ('away', 'home'):
        qb_name = (qb.get(side) or {}).get('projected')
        for a in (key_absences or {}).get(side) or []:
            if a['name'] == qb_name and a['status'] == 'Questionable':
                continue
            if a['status'] in ('Out', 'Doubtful'):
                add('key_injury', 'medium', f"{g[side]}: {a['name']} ({a['position']}, {a['impact']}) listed {a['status']}.", g[side], model_input=variants.uses('injuries'))
            elif a['status'] == 'Questionable':
                add('key_injury', 'low', f"{g[side]}: {a['name']} ({a['position']}, {a['impact']}) listed Questionable.", g[side])
    for f in factors or []:
        if f['type'] == 'short_week':
            add('short_rest', 'low', f['text'] + '.', f.get('team'))
        elif f['type'] in ('travel', 'international'):
            add('travel', 'low', f['text'] + '.', f.get('team'))
    for side in ('away', 'home'):
        for m in (roster_moves or {}).get(side) or []:
            if m.get('key') and m['type'] in ('reserve', 'released', 'left', 'exempt', 'traded'):
                add('lineup_change', 'medium', f"{g[side]}: {m['name']} ({m['position']}) {m['label'][0].lower() + m['label'][1:]}.", g[side])
    if weather.get('available'):
        wind = _wind_mph(weather)
        bits = []
        if wind >= 15:
            bits.append(f"wind {weather.get('wind')}")
        if (weather.get('precip_chance') or 0) >= 50:
            bits.append(f"{weather['precip_chance']}% chance of precipitation")
        t = weather.get('temperature_f')
        if t is not None and t <= 32:
            bits.append(f'{t}°F')
        if bits:
            add('weather', 'low', 'Forecast: ' + ', '.join(bits) + ' (NWS).')
    flags.sort(key=lambda f: SEVERITY[f['severity']])
    return (flags, sorted(set(issues), key=issues.index))
