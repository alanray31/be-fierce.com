"""Explain each forecast and build the record saved with each pick."""
from __future__ import annotations
import logging
import athletics
import model
import playoffs

LOG = logging.getLogger()


def factors(g: dict, cand: dict, hot: dict, qb: dict, form: dict | None, pass_defense: dict, schedule: list[dict],
            weather: dict, sources: dict, standing: dict, body: dict) -> list[dict]:
    """List the inputs. effect_elo is positive when it helps the home team."""
    out = []
    h, a = g['home'], g['away']

    def add(name, text, effect=None, source=None, updated=None, available=True):
        out.append({'name': name, 'text': text, 'model_input': effect is not None, 'effect_elo': effect,
                    'favors': None if not effect else h if effect > 0 else a, 'source': source,
                    'source_updated': updated, 'available': available})

    results = ('nflverse schedules and final scores', sources.get('schedule'))
    parts = cand['drivers']
    add('Team strength', f"{h} {cand['home_rating']:.0f}, {a} {cand['away_rating']:.0f} Elo. Adjusts for opponent strength.",
        parts['team_strength'], *results)
    add('Home field', 'Neutral site.' if g['neutral'] else f'{h} is at home.', parts['home_field'], *results)
    bits = [f"{g[s]} {hot[s]['team']['points']:+} points per game over {hot[s]['team']['games']} games"
            for s in ('away', 'home') if hot[s]['team']['points'] is not None]
    add('Recent form', ('Compared with what Elo expected: ' + '; '.join(bits) + '.') if bits else 'Fewer than 2 games this season.',
        parts['form'], *results)
    known = all(qb[s].get('available') for s in ('home', 'away'))
    names = '; '.join(f"{g[s]}: {qb[s]['projected'] if qb[s].get('available') else 'unknown'}" for s in ('away', 'home'))
    add('Quarterbacks', {'weighted': f'Weighted across the QB scenarios. Projected: {names}.',
                         'conditional': f'Depends on an unconfirmed starter. Assumes {names}.'}.get(
                             cand['forecast_type'], f'Projected: {names}.'),
        parts['qb'], 'Depth charts, injury reports, rosters and player stats via nflverse', sources.get('depth'), known)
    notes = [n for s in ('away', 'home') if (n := playoffs.describe(g[s], standing[s]))]
    if notes or (g['game_type'] == 'REG' and g['week'] >= playoffs.FIRST_WEEK):
        add('Clinched playoff place', ('. '.join(notes) + '.' if notes else 'Neither team has mathematically clinched.')
            + (' Teams that had clinched did worse than expected.' if parts.get('clinch') else ''), parts.get('clinch'), *results)
    prof, gone = body['profile'], body['missing']
    ready = bool(prof['home'] and prof['away'])
    snap = (athletics.SOURCE, sources.get('snaps'))
    listed = None not in gone.values()
    add('Missing regulars', '; '.join(f'{g[s]} is missing {gone[s]:.1f} full-time players' for s in ('away', 'home'))
        + '. Based on usual snap share for non-QBs listed Out or Doubtful so far this week.' if listed else
        'Unavailable until both teams have a report for this week and at least 2 games of snap counts.',
        parts.get('injuries') if listed else None,
        'Official NFL injury report and snap counts via nflverse', sources.get('injuries'), listed)
    add('Average age', '; '.join(f"{g[s]} {prof[s]['age']:.1f}" for s in ('away', 'home'))
        + '. Regulars only, weighted by playing time.' if ready else 'Unavailable until both teams have played 2 games.',
        parts.get('age') if ready else None, *snap, ready)
    add('Time played', '; '.join(f"{g[s]} {prof[s]['snaps']:.0f} snaps per regular per game" for s in ('away', 'home'))
        + '. This season, before this game.' if ready else 'Unavailable until both teams have played 2 games.',
        parts.get('workload') if ready else None, *snap, ready)
    for off, dfn in (('away', 'home'), ('home', 'away')):
        fo, fd = (form or {}).get(off) or {}, (form or {}).get(dfn) or {}
        o, d = fo.get('off_epa_per_play'), fd.get('def_epa_per_play')
        ok = o is not None and d is not None
        add(f'{g[off]} offense vs {g[dfn]} defense',
            f'Offense {o:+.2f} EPA per play; defense allows {d:+.2f}. Last {fo["games"]} games, not adjusted for opponent.' if ok else 'Unavailable.',
            None, 'nflverse weekly team stats', sources.get('team_stats'), ok)
        p = pass_defense.get(g[dfn])
        add(f'{g[dfn]} pass defense', f"Allows {p['epa_allowed']:+.2f} EPA per dropback, {p['rank']} of {p['of']} (1 is best). Applies to either QB."
            if p else 'Unavailable.', None, 'nflverse weekly team stats', sources.get('team_stats'), bool(p))
    if weather.get('available'):
        add('Weather', f"{weather['temperature_f']}°F, {weather['summary']}, wind {weather['wind']}.", None,
            'National Weather Service', weather.get('source_updated'))
    else:
        add('Weather', f"{weather['reason']}.", None, None, None, not weather['applicable'])
    for f in schedule:
        add('Schedule', f"{f['text']}.", None, *results)
    return out


def reasons(g: dict, items: list[dict]) -> list[str]:
    used = sorted((f for f in items if f['model_input'] and abs(f['effect_elo']) >= 1), key=lambda f: -abs(f['effect_elo']))
    return [f"{f['name']}: favors {f['favors']} by {abs(f['effect_elo']):.0f} Elo." for f in used[:3]]


def pick_record(g_out: dict, sources: dict, trail: dict) -> dict:
    """The evidence behind a pick. It is saved with the pick and never edited."""
    qb_keys = ('player', 'role', 'basis', 'assumption', 'game_status', 'practice', 'elo', 'home_win_probability')
    qb = {}
    for s in ('away', 'home'):
        q = g_out['context']['qb'][s]
        qb[s] = {'team': g_out[f'{s}_team'], 'assumed': q.get('projected'), 'assumed_id': q.get('id'), 'uncertain': bool(q.get('uncertain')),
                 'reason': q.get('uncertain_reason') or q.get('reason'), 'start_rate': q.get('start_rate'),
                 'options': [{k: o.get(k) for k in qb_keys} for o in q.get('options', [])]}
    players = {}
    for s in ('away', 'home'):
        av = g_out['availability'][s]
        players[s] = {'state': av['state'], 'report_week': av['report_week'], 'source_updated': av['source_updated'],
                      'checked_at': av['checked_at'],
                      'players': [{k: p[k] for k in ('name', 'position', 'impact', 'practice', 'game_status', 'age', 'snap_share')}
                                  | {'inactive': p['inactive']['value']}
                                  for p in av['players'] if p['game_status'] or p['practice'] or p['inactive']['value']]}
    return {'qb_news': g_out['qb_news'], 'reasons': g_out['reasons'], 'factors': g_out['factors'], 'qb': qb, 'availability': players,
            'sources': sources, 'updates': list(trail.get('log', []))}


def save_results(store, season: int, graded: list[dict], trails: dict, now: str) -> dict:
    """Save each result once. A corrected score keeps the first result too."""
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    if not (get_meta and put_meta):
        return {}
    key = f'__results_{season}__'
    try:
        saved = get_meta(key) or {}
    except Exception as e:
        LOG.warning('results read failed: %s', e)
        return {}
    changed = False
    for r in (x for x in graded if x['season'] == season):
        result = {k: r[k] for k in ('away_score', 'home_score', 'actual_winner', 'correct')}
        old = saved.get(r['game_id'])
        if old is None:
            late = [u for u in (trails.get(r['game_id']) or {}).get('log', []) if u['at'] > r['created_at']]
            saved[r['game_id']] = {**result, 'recorded_at': now, 'late_updates': late}
        elif any(old[k] != v for k, v in result.items()):
            first = old.get('first') or {k: old[k] for k in (*result, 'recorded_at')}
            saved[r['game_id']] = {**old, **result, 'first': first, 'corrected_at': now}
        else:
            continue
        changed = True
    if changed:
        try:
            put_meta(key, saved)
        except Exception as e:
            LOG.warning('results write failed: %s', e)
    return saved
