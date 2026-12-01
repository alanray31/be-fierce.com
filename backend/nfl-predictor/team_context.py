"""Observable team context. It never changes a forecast and makes no claim about morale."""
from __future__ import annotations
from statistics import pstdev
import context
import model

MIN_GAMES = 6
RECENT = 4
MIN_AFTER_LOSS = 3
NOT_AVAILABLE = [
    'Performance after turnovers: needs play-by-play data, which this site does not load.',
    'Team unity and morale: public data cannot measure them.',
]


def efficiency(row: dict) -> float | None:
    plays = sum(context._f(row.get(k)) for k in ('attempts', 'sacks_suffered', 'carries'))
    return (context._f(row.get('passing_epa')) + context._f(row.get('rushing_epa'))) / plays if plays else None


def by_game(rows: list[dict] | None) -> dict:
    out: dict[str, dict] = {}
    for r in rows or []:
        out.setdefault(r['game_id'], {})[model.TEAM_ALIASES.get(r['team'], r['team'])] = r
    return out


def season_games(team: str, games: list[dict], season: int) -> list[dict]:
    return [g for g in games if g['season'] == season and g['played'] and team in (g['home'], g['away'])]


def pass_defense(games_rows: dict, teams) -> dict:
    """Opponent passing EPA allowed per dropback. Rank 1 allows the least."""
    total: dict[str, list] = {}
    for rows in games_rows.values():
        if len(rows) != 2:
            continue
        a, b = rows
        for defense, offense in ((a, b), (b, a)):
            t = total.setdefault(defense, [0.0, 0.0])
            t[0] += context._f(rows[offense].get('passing_epa'))
            t[1] += context._f(rows[offense].get('attempts')) + context._f(rows[offense].get('sacks_suffered'))
    vals = {t: e / n for t, (e, n) in total.items() if n and t in teams}
    ranked = sorted(vals, key=vals.get)
    return {t: {'epa_allowed': round(vals[t], 3), 'rank': i + 1, 'of': len(ranked)} for i, t in enumerate(ranked)}


def build(team: str, games: list[dict], season: int, games_rows: dict, availability: dict, roster_moves: list[dict] | None,
          news_items: list[dict], season_starts: list[str], sources: dict) -> dict:
    mine = season_games(team, games, season)
    paired = [(g, games_rows[g['game_id']]) for g in mine if len(games_rows.get(g['game_id'], {})) == 2]
    facts, notes = [], []

    def fact(kind, text, source, updated, sample=None):
        facts.append({'kind': kind, 'text': text, 'source': source, 'source_updated': updated, 'sample_games': sample})

    stats = ('nflverse weekly team stats', sources.get('team_stats'))
    if len(paired) >= MIN_GAMES:
        offense = [efficiency(rows[team]) for _, rows in paired]
        defense = [efficiency(rows[next(t for t in rows if t != team)]) for _, rows in paired]
        if None not in offense + defense:
            fact('consistency', 'Game-to-game spread (standard deviation) in EPA per play: '
                 f'offense {pstdev(offense):.2f}, defense {pstdev(defense):.2f}. Lower means steadier, not better.', *stats, len(paired))
        pens = [context._f(rows[team].get('penalties')) for _, rows in paired]
        recent, before = pens[-RECENT:], pens[:-RECENT]
        r, b = sum(recent) / len(recent), sum(before) / len(before)
        fact('execution', f'Penalties per game: {r:.1f} in the last {len(recent)} games, {b:.1f} in the {len(before)} before that.',
             *stats, len(paired))
        if abs(r - b) >= 2:
            notes.append(f"Penalties are {'up' if r > b else 'down'} recently. {RECENT} games is a small sample, and this does not show why.")
        made, tried = (sum(context._f(rows[team].get(k)) for _, rows in paired) for k in ('fg_made', 'fg_att'))
        if tried:
            fact('special_teams', f'Field goals: {made:.0f} of {tried:.0f}. This covers only part of special teams.', *stats, len(paired))
    after = []
    for prev, g in zip(mine, mine[1:]):
        margin = lambda x: (x['home_score'] - x['away_score']) * (1 if x['home'] == team else -1)
        if margin(prev) < 0:
            after.append(margin(g))
    if len(after) >= MIN_AFTER_LOSS:
        w, l = sum(m > 0 for m in after), sum(m < 0 for m in after)
        ties = len(after) - w - l
        fact('setbacks', f"Record in the game after a loss: {w}-{l}{f'-{ties}' if ties else ''}. Not adjusted for opponent.",
             'nflverse schedules and final scores', sources.get('schedule'), len(after))
    used = len(set(season_starts))
    if used > 1:
        fact('lineup', f'{used} different starting quarterbacks this season.', 'nflverse schedules and final scores',
             sources.get('schedule'), len(season_starts))
    if availability['state'] in ('current', 'stale'):
        for p in availability['players']:
            if p['game_status'] == 'Out':
                fact('lineup', f"{p['name']} ({p['position']}, {p['impact']}) is listed Out.", availability['source'],
                     availability['source_updated'])
    for m in roster_moves or []:
        if m.get('key') and m['type'] in ('reserve', 'released', 'left', 'exempt', 'traded'):
            fact('lineup', f"{m['name']} ({m['position']}): {m['label']}.", 'Weekly team rosters via nflverse', sources.get('rosters'))
    reports = [{'text': n['title'], 'source': n['outlet'], 'date': n['seen_at'], 'url': n['url'], 'verification': n['verification']}
               for n in news_items if n.get('category') == 'coaching' and n.get('verification') in ('official', 'reported')
               and team in (n.get('teams') or [])][:3]
    return {'available': bool(facts or reports), 'confidence': 'low', 'elo': 0.0, 'facts': facts, 'reports': reports,
            'interpretation': notes, 'not_available': NOT_AVAILABLE}
