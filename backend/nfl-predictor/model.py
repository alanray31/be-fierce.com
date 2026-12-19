from __future__ import annotations
import csv
import io
import math
import evaluate
import variants
from datetime import datetime, timedelta, timezone
MODEL_VERSION = variants.ACTIVE
MODEL_HISTORY = [{'version': 'elo-1.0', 'summary': 'Team Elo from game results since 1999: home field, margin-of-victory updates, one-third regression to the mean between seasons.'}, {'version': 'elo-1.1', 'summary': 'Adds a starting-QB change adjustment from the depth chart and injury report.'}, {'version': 'elo-1.2', 'summary': "Adds a capped hot/cold team adjustment (recent margin vs. Elo's expectation)."}, {'version': 'elo-1.3', 'summary': 'Win probabilities unchanged from elo-1.2. Adds a projected score and expected margin, a confidence label that also reflects data quality, and uncertainty flags (QB status, key injuries, rest, travel, weather, roster moves).'}, {'version': 'elo-1.4', 'summary': 'Replaces the flat 70-Elo QB change with one based on each QB\'s passing results and share of recent starts. Corrects listed starters who had no dropbacks. Shows starter and backup scenarios, and weights them only when past start rates have at least 30 cases.'}, {'version': 'elo-1.5', 'summary': 'Adds a heavy penalty for teams that have clinched a playoff place or the No. 1 seed. Also adds missing regulars, plus small weights for hot/cold QBs, average age and time played.'}, {'version': 'elo-1.6', 'summary': 'Keeps clinched places and missing regulars. Hot/cold QB, average age and time played no longer affect forecasts; they are only tested in comparison models.'}]
POINTS_PER_ELO = 25.0
SCORE_PRIOR_GAMES = 4.0
LEAGUE_PRIOR_TEAM_GAMES = 16.0
BASE_RATING = 1505.0
K_FACTOR = 20.0
HOME_FIELD_ELO = 48.0
SEASON_REVERSION = 1.0 / 3.0
REST_ELO_PER_DAY = 0.0
QB_CHANGE_ELO = 70.0
# Evidence-based QB effect. These are the best tested settings on 2013-2020; 2021-2025 is the later check
# (tools/backtest_qb.py).
QB_BASE_ELO = 80.0
QB_ELO_PER_EPA = 600.0
QB_PRIOR_DROPBACKS = 400.0
# A usual starter gets half the base penalty. This was the best of four options on 2013-2020.
QB_USUAL_SHARE = 0.5
QB_ELO_MIN, QB_ELO_MAX = (-150.0, 25.0)
QB_LOOKBACK = 4
HOT_TEAM_ELO_PER_POINT = 1.0
HOT_TEAM_CAP = 25.0
HOT_TEAM_GAMES = 4
HOT_TEAM_TAG_POINTS = 4.0
HOT_QB_ELO_PER_ANYA = 2.0
HOT_QB_CAP = 25.0
# Weights were set before the 2021-2025 and 2026 checks (tools/backtest_factors.py). Clinched teams
# did worse than Elo expected, so both clinch weights are negative.
CLINCHED_ELO = -60.0
TOP_SEED_ELO = -100.0
MISSING_ELO = -15.0
# Added by request. Tests of these weights had mixed or slightly worse results.
AGE_ELO_PER_YEAR = -5.0
WORKLOAD_ELO_PER_SNAP = -1.0
HOT_QB_STARTS = 3
HOT_QB_TAG_ANYA = 1.0
BETTING_COLUMNS = {'away_moneyline', 'home_moneyline', 'spread_line', 'away_spread_odds', 'home_spread_odds', 'total_line', 'under_odds', 'over_odds'}
REQUIRED_COLUMNS = {'game_id', 'season', 'game_type', 'week', 'gameday', 'gametime', 'away_team', 'home_team', 'away_score', 'home_score', 'location', 'roof', 'stadium_id', 'stadium', 'away_rest', 'home_rest'}
TEAM_ALIASES = {'OAK': 'LV', 'SD': 'LAC', 'STL': 'LA'}
TEAM_NAMES = {'ARI': 'Arizona Cardinals', 'ATL': 'Atlanta Falcons', 'BAL': 'Baltimore Ravens', 'BUF': 'Buffalo Bills', 'CAR': 'Carolina Panthers', 'CHI': 'Chicago Bears', 'CIN': 'Cincinnati Bengals', 'CLE': 'Cleveland Browns', 'DAL': 'Dallas Cowboys', 'DEN': 'Denver Broncos', 'DET': 'Detroit Lions', 'GB': 'Green Bay Packers', 'HOU': 'Houston Texans', 'IND': 'Indianapolis Colts', 'JAX': 'Jacksonville Jaguars', 'KC': 'Kansas City Chiefs', 'LA': 'Los Angeles Rams', 'LAC': 'Los Angeles Chargers', 'LV': 'Las Vegas Raiders', 'MIA': 'Miami Dolphins', 'MIN': 'Minnesota Vikings', 'NE': 'New England Patriots', 'NO': 'New Orleans Saints', 'NYG': 'New York Giants', 'NYJ': 'New York Jets', 'PHI': 'Philadelphia Eagles', 'PIT': 'Pittsburgh Steelers', 'SEA': 'Seattle Seahawks', 'SF': 'San Francisco 49ers', 'TB': 'Tampa Bay Buccaneers', 'TEN': 'Tennessee Titans', 'WAS': 'Washington Commanders'}

class SchemaError(ValueError):
    pass

def _us_eastern_offset(dt_naive: datetime) -> timedelta:
    y = dt_naive.year
    march = datetime(y, 3, 8)
    dst_start = march + timedelta(days=(6 - march.weekday()) % 7, hours=2)
    nov = datetime(y, 11, 1)
    dst_end = nov + timedelta(days=(6 - nov.weekday()) % 7, hours=2)
    return timedelta(hours=-4) if dst_start <= dt_naive < dst_end else timedelta(hours=-5)

def kickoff_utc(gameday: str, gametime: str) -> datetime:
    local = datetime.strptime(f"{gameday} {gametime or '13:00'}", '%Y-%m-%d %H:%M')
    try:
        from zoneinfo import ZoneInfo
        return local.replace(tzinfo=ZoneInfo('America/New_York')).astimezone(timezone.utc)
    except Exception:
        return (local - _us_eastern_offset(local)).replace(tzinfo=timezone.utc)

def kickoff_eastern_hour(dt: datetime) -> int:
    try:
        from zoneinfo import ZoneInfo
        return dt.astimezone(ZoneInfo('America/New_York')).hour
    except Exception:
        naive = dt.astimezone(timezone.utc).replace(tzinfo=None)
        return (naive + _us_eastern_offset(naive - timedelta(hours=5))).hour

def iso(dt: datetime) -> str:
    return dt.astimezone(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')

def _int_or_none(v):
    v = (v or '').strip()
    if v == '' or v.upper() == 'NA':
        return None
    return int(float(v))

def parse_games(csv_text: str) -> list[dict]:
    reader = csv.DictReader(io.StringIO(csv_text))
    cols = set(reader.fieldnames or [])
    missing = REQUIRED_COLUMNS - cols
    if missing:
        raise SchemaError(f'schedule feed missing columns: {sorted(missing)}')
    games, seen = ([], set())
    for row in reader:
        gid = (row.get('game_id') or '').strip()
        if not gid or gid in seen:
            continue
        seen.add(gid)
        for c in BETTING_COLUMNS:
            row.pop(c, None)
        home = TEAM_ALIASES.get(row['home_team'], row['home_team'])
        away = TEAM_ALIASES.get(row['away_team'], row['away_team'])
        hs, as_ = (_int_or_none(row['home_score']), _int_or_none(row['away_score']))
        try:
            ko = kickoff_utc(row['gameday'], row['gametime'])
        except ValueError:
            continue
        games.append({'game_id': gid, 'season': int(row['season']), 'game_type': row['game_type'], 'week': int(row['week']), 'kickoff': ko, 'home': home, 'away': away, 'home_score': hs, 'away_score': as_, 'played': hs is not None and as_ is not None, 'neutral': (row.get('location') or '').strip() == 'Neutral', 'roof': (row.get('roof') or '').strip(), 'stadium_id': (row.get('stadium_id') or '').strip(), 'stadium': (row.get('stadium') or '').strip(), 'home_rest': _int_or_none(row.get('home_rest')), 'away_rest': _int_or_none(row.get('away_rest')), 'div_game': (row.get('div_game') or '').strip() == '1', 'home_qb_id': (row.get('home_qb_id') or '').strip(), 'away_qb_id': (row.get('away_qb_id') or '').strip(), 'home_qb_name': (row.get('home_qb_name') or '').strip(), 'away_qb_name': (row.get('away_qb_name') or '').strip()})
    games.sort(key=lambda g: (g['kickoff'], g['game_id']))
    return games

def win_prob(diff: float) -> float:
    return 1.0 / (1.0 + 10 ** (-diff / 400.0))

def matchup_diff(ratings: dict, g: dict, hfa: float=HOME_FIELD_ELO, qb_adj: float=0.0) -> tuple[float, dict]:
    rh = ratings.get(g['home'], BASE_RATING)
    ra = ratings.get(g['away'], BASE_RATING)
    home_adv = 0.0 if g['neutral'] else hfa
    rest_adj = 0.0
    if REST_ELO_PER_DAY and g['home_rest'] is not None and (g['away_rest'] is not None):
        rest_adj = max(-7, min(7, g['home_rest'] - g['away_rest'])) * REST_ELO_PER_DAY
    parts = {'home_rating': rh, 'away_rating': ra, 'home_field': home_adv, 'rest': rest_adj, 'qb': qb_adj}
    return (rh - ra + home_adv + rest_adj + qb_adj, parts)

class EloEngine:

    def __init__(self, k=K_FACTOR, hfa=HOME_FIELD_ELO, reversion=SEASON_REVERSION):
        self.k, self.hfa, self.reversion = (k, hfa, reversion)
        self.ratings: dict[str, float] = {}
        self.season = None
        self.resid: dict[str, list] = {}
        self.history: dict[str, list] = {}

    def _roll_season(self, season: int):
        if self.season is not None and season != self.season:
            for t, r in self.ratings.items():
                self.ratings[t] = r * (1 - self.reversion) + BASE_RATING * self.reversion
        self.season = season

    def predict(self, g: dict, qb_adj: float=0.0) -> dict:
        self._roll_season(g['season'])
        diff, parts = matchup_diff(self.ratings, g, self.hfa)
        p = {'p_home': win_prob(diff), 'diff': diff, **parts}
        if qb_adj:
            p['p_home_adj'] = win_prob(diff + qb_adj)
            p['qb'] = qb_adj
        return p

    def update(self, g: dict, pred: dict | None=None):
        if not g['played']:
            return
        pred = pred or self.predict(g)
        margin = g['home_score'] - g['away_score']
        outcome = 1.0 if margin > 0 else 0.0 if margin < 0 else 0.5
        winner_diff = pred['diff'] if margin >= 0 else -pred['diff']
        mov = math.log(abs(margin) + 1) * (2.2 / (winner_diff * 0.001 + 2.2)) if margin else 1.0
        shift = self.k * mov * (outcome - pred['p_home'])
        exp_margin = pred['diff'] / 25.0
        self.resid.setdefault(g['home'], []).append((g['season'], margin - exp_margin))
        self.resid.setdefault(g['away'], []).append((g['season'], -margin + exp_margin))
        self.ratings[g['home']] = pred['home_rating'] + shift
        self.ratings[g['away']] = pred['away_rating'] - shift

def is_usual(season_starts: list[str], qb_id: str) -> bool:
    """True if no other QB has more starts for the team this season."""
    return qb_id in season_starts and season_starts.count(qb_id) == max(map(season_starts.count, season_starts))

def backup_started(season_starts: list[str], qb_id: str) -> bool | None:
    """True if the starter changed since the last game or was not the season's most-used starter."""
    if not qb_id:
        return None
    if not season_starts:
        return False
    return qb_id != season_starts[-1] or not is_usual(season_starts, qb_id)

class QBTracker:

    def __init__(self, lookback: int=QB_LOOKBACK):
        self.lookback, self.starts = (lookback, {})
        self.by_season, self.backup_games, self.games = ({}, {}, {})

    def is_change(self, team: str, qb_id: str) -> bool:
        recent = self.starts.get(team, [])[-self.lookback:]
        return bool(qb_id) and len(recent) >= 2 and (qb_id not in recent)

    def recent_games(self, team: str) -> list[str]:
        return self.games.get(team, [])[-self.lookback:]

    def share(self, team: str, qb_id: str) -> float:
        """The part of the team's recent starts made by other QBs."""
        recent = self.starts.get(team, [])[-self.lookback:]
        return 1 - recent.count(qb_id) / len(recent) if qb_id and len(recent) >= 2 else 0.0

    def penalty_share(self, team: str, season: int, qb_id: str) -> float:
        share = self.share(team, qb_id)
        return share * QB_USUAL_SHARE if is_usual(self.by_season.get((season, team), []), qb_id) else share

    def last(self, team: str) -> str | None:
        s = self.starts.get(team)
        return s[-1] if s else None

    def record(self, g: dict):
        flags = []
        for team, qid in ((g['home'], g['home_qb_id']), (g['away'], g['away_qb_id'])):
            flags.append(backup_started(self.by_season.get((g['season'], team), []), qid))
            if qid:
                self.by_season.setdefault((g['season'], team), []).append(qid)
                self.starts.setdefault(team, []).append(qid)
                self.games.setdefault(team, []).append(g['game_id'])
        self.backup_games[g['game_id']] = True if True in flags else None if None in flags else False

def hot_team(eng: 'EloEngine', team: str, season: int, per_point: float=HOT_TEAM_ELO_PER_POINT) -> dict:
    rs = [r for s, r in eng.resid.get(team, []) if s == season][-HOT_TEAM_GAMES:][::-1]
    if len(rs) < 2:
        return {'elo': 0.0, 'points': None, 'games': len(rs), 'tag': None}
    w = [4, 3, 2, 1][:len(rs)]
    v = sum((a * b for a, b in zip(rs, w))) / sum(w)
    elo = max(-HOT_TEAM_CAP, min(HOT_TEAM_CAP, per_point * v))
    tag = 'hot' if v >= HOT_TEAM_TAG_POINTS else 'cold' if v <= -HOT_TEAM_TAG_POINTS else None
    return {'elo': round(elo, 1), 'points': round(v, 1), 'games': len(rs), 'tag': tag}

def hot_qb(starts: list[float]) -> dict:
    if len(starts) < HOT_QB_STARTS + 1:
        return {'elo': 0.0, 'recent': None, 'season': None, 'tag': None, 'starts': len(starts)}
    rec = sum(starts[-HOT_QB_STARTS:]) / HOT_QB_STARTS
    base = sum(starts) / len(starts)
    d = rec - base
    tag = 'hot' if d >= HOT_QB_TAG_ANYA else 'cold' if d <= -HOT_QB_TAG_ANYA else None
    return {'elo': round(max(-HOT_QB_CAP, min(HOT_QB_CAP, HOT_QB_ELO_PER_ANYA * d)), 1), 'recent': round(rec, 2), 'season': round(base, 2), 'tag': tag, 'starts': len(starts)}

class ScoreModel:

    def __init__(self):
        self.team: dict[tuple, list] = {}
        self.league: dict[int, list] = {}

    def league_avg(self, season: int) -> float | None:
        cur = self.league.get(season, [0.0, 0])
        prev = self.league.get(season - 1)
        if prev and prev[1]:
            prior = prev[0] / prev[1]
            return (prior * LEAGUE_PRIOR_TEAM_GAMES + cur[0]) / (LEAGUE_PRIOR_TEAM_GAMES + cur[1])
        return cur[0] / cur[1] if cur[1] >= 32 else None

    def project(self, g: dict, margin_home: float) -> dict | None:
        lg = self.league_avg(g['season'])
        if lg is None:
            return None

        def rates(t):
            pf, pa, n = self.team.get((g['season'], t), [0.0, 0.0, 0])
            k = SCORE_PRIOR_GAMES
            return ((pf + k * lg) / (n + k), (pa + k * lg) / (n + k), n)
        ho, hd, hn = rates(g['home'])
        ao, ad, an = rates(g['away'])
        total = max(20.0, min(70.0, ho + ad - lg + (ao + hd - lg)))
        home = max(0.0, total / 2 + margin_home / 2)
        away = max(0.0, total / 2 - margin_home / 2)
        return {'home': round(home, 1), 'away': round(away, 1), 'total': round(home + away, 1), 'margin_home': round(home - away, 1), 'games_used': {'home': hn, 'away': an}, 'league_avg': round(lg, 1)}

    def record(self, g: dict):
        if not g['played']:
            return
        for t, pf, pa in ((g['home'], g['home_score'], g['away_score']), (g['away'], g['away_score'], g['home_score'])):
            s = self.team.setdefault((g['season'], t), [0.0, 0.0, 0])
            s[0] += pf
            s[1] += pa
            s[2] += 1
        lg = self.league.setdefault(g['season'], [0.0, 0])
        lg[0] += g['home_score'] + g['away_score']
        lg[1] += 2

def expected_margin(diff_with_adjustments: float) -> float:
    return diff_with_adjustments / POINTS_PER_ELO

def qb_change_elo(candidate: dict, recent: list[dict], league: float, share: float=1.0) -> float:
    """Compare a QB with the team's recent starters. Small samples move toward the league average.

    share sets how much of the base penalty applies (see QBTracker.penalty_share).
    """
    value = lambda e: (e['epa'] - league * e['dropbacks']) / (e['dropbacks'] + QB_PRIOR_DROPBACKS)
    gap = value(candidate) - sum(map(value, recent)) / len(recent)
    return round(max(QB_ELO_MIN, min(QB_ELO_MAX, QB_ELO_PER_EPA * gap - QB_BASE_ELO * share)), 1)

def qb_adjustment(home_change: bool, away_change: bool, elo: float=QB_CHANGE_ELO) -> float:
    return (-elo if home_change else 0.0) + (elo if away_change else 0.0)

def run_history(games: list[dict], schedule: list[dict] | None=None, qb_elo: float=QB_CHANGE_ELO, hot_per_point: float=HOT_TEAM_ELO_PER_POINT, **kw):
    import playoffs
    clinched = playoffs.Tracker(schedule or games)
    eng, qbs, rows = (EloEngine(**kw), QBTracker(), [])
    scores = ScoreModel()
    for g in games:
        if not g['played']:
            continue
        adj = qb_adjustment(qbs.is_change(g['home'], g['home_qb_id']), qbs.is_change(g['away'], g['away_qb_id']), qb_elo)
        eng._roll_season(g['season'])
        adj += hot_team(eng, g['home'], g['season'], hot_per_point)['elo'] - hot_team(eng, g['away'], g['season'], hot_per_point)['elo']
        if variants.uses('clinch'):
            adj += clinched.effect(g)
        p = eng.predict(g, adj)
        proj = scores.project(g, expected_margin(p['diff'] + adj))
        rows.append({'game': g, 'p_home': p.get('p_home_adj', p['p_home']), 'proj': proj})
        eng.update(g, p)
        qbs.record(g)
        scores.record(g)
    eng.scores = scores
    return (eng, rows, qbs)

def score_error(rows: list[dict]) -> dict:
    """Projected-score errors. Margin is home minus away; bias is projected minus actual."""
    sel = [r for r in rows if r.get('proj')]
    n = len(sel)
    if not n:
        return {'games': 0, 'margin_mae': None, 'total_mae': None, 'team_points_mae': None,
                'margin_rmse': None, 'margin_bias': None, 'home_mae': None, 'away_mae': None}
    diff = [r['proj']['home'] - r['proj']['away'] - (r['game']['home_score'] - r['game']['away_score']) for r in sel]
    t = sum((abs(r['proj']['home'] + r['proj']['away'] - r['game']['home_score'] - r['game']['away_score']) for r in sel))
    h = sum(abs(r['proj']['home'] - r['game']['home_score']) for r in sel)
    a = sum(abs(r['proj']['away'] - r['game']['away_score']) for r in sel)
    return {'games': n, 'margin_mae': round(sum(abs(d) for d in diff) / n, 1), 'total_mae': round(t / n, 1),
            'team_points_mae': round((h + a) / (2 * n), 1), 'margin_rmse': round(math.sqrt(sum(d * d for d in diff) / n), 1),
            'margin_bias': round(sum(diff) / n, 1), 'home_mae': round(h / n, 1), 'away_mae': round(a / n, 1)}

def confidence_label(p_winner: float) -> str:
    if p_winner < 0.55:
        return 'Toss-up'
    if p_winner < 0.65:
        return 'Lean'
    if p_winner < 0.75:
        return 'Solid'
    return 'Strong'
CONFIDENCE_ORDER = ['Toss-up', 'Lean', 'Solid', 'Strong']

def confidence(p_winner: float, quality_issues: list[str] | None=None) -> dict:
    base = confidence_label(p_winner)
    issues = [q for q in quality_issues or [] if q]
    label = base
    if issues and base != 'Toss-up':
        label = CONFIDENCE_ORDER[CONFIDENCE_ORDER.index(base) - 1]
    return {'label': label, 'from_probability': base, 'data_quality': 'limited' if issues else 'good', 'issues': issues}

def explain(g: dict, p: dict, qb_notes: list[str] | None=None) -> str:
    h, a = (g['home'], g['away'])
    p_home = p.get('p_home_adj', p['p_home'])
    fav, pw = (h, p_home) if p_home >= 0.5 else (a, 1 - p_home)
    gap = p['home_rating'] - p['away_rating']
    lead = h if gap >= 0 else a
    bits = [f"{h} Elo {p['home_rating']:.0f} vs {a} {p['away_rating']:.0f} ({lead} +{abs(gap):.0f} on team strength)."]
    if p['home_field']:
        bits.append(f"Home field adds {p['home_field']:.0f} Elo to {h}.")
    else:
        bits.append('Neutral site: no home-field adjustment.')
    if g['home_rest'] is not None and g['away_rest'] is not None and (g['home_rest'] != g['away_rest']):
        bits.append(f"Rest: {h} {g['home_rest']}d, {a} {g['away_rest']}d (shown, not weighted in {MODEL_VERSION}).")
    for note in qb_notes or []:
        bits.append(note)
    bits.append(f'Model favors {fav} at {pw * 100:.1f}%.')
    return ' '.join(bits)

EXTRA_NAMES = {'clinch': 'Clinched playoff place', 'injuries': 'Missing regulars', 'age': 'Average age', 'workload': 'Time played'}

def make_prediction(eng: EloEngine, g: dict, created: datetime, data_cutoff: datetime, source_updated: str | None, qb: dict | None=None, hot: dict | None=None, quality_issues: list[str] | None=None, data_as_of: dict | None=None, forecast_type: str='standard', mix: list | None=None, extra: dict | None=None) -> dict:
    qb = qb or {}
    hot = hot or {}
    qb_elo = {s: (qb.get(s) or {}).get('elo') or 0.0 for s in ('home', 'away')}
    adj = qb_elo['home'] - qb_elo['away']
    notes = [] if mix else [f"QB effect: {g[s]} is projected to start {qb[s]['name']} ({qb_elo[s]:+.0f} Elo)." for s in ('home', 'away') if abs(qb_elo[s]) >= 1]
    if mix:
        notes.append('QB scenarios are weighted by past start rates.')
    elif forecast_type == 'conditional':
        notes.append('This forecast is conditional because a starting QB is not settled.')
    hot_elo = 0.0
    for s, sign in (('home', 1), ('away', -1)):
        ht = (hot.get(s) or {}).get('team') or {}
        # QB form is part of each QB's own effect.
        e = ht.get('elo') or 0.0
        hot_elo += sign * e
        if ht.get('points') is not None and abs(ht.get('elo') or 0) >= 1:
            notes.append(f"Form: {g[s]} {('+' if ht['points'] >= 0 else '')}{ht['points']} pts/game vs. expectation over last {ht['games']} ({('+' if ht['elo'] >= 0 else '')}{ht['elo']:.0f} Elo).")
    extra = extra or {}
    extra_elo = sum(extra.values())
    for name, v in extra.items():
        if abs(v) >= 1:
            notes.append(f"{EXTRA_NAMES[name]}: favors {g['home'] if v > 0 else g['away']} by {abs(v):.0f} Elo.")
    adj += hot_elo + extra_elo
    if mix:
        base = eng.predict(g)['diff'] + hot_elo + extra_elo
        mixed = sum(w * win_prob(base + x) for w, x in mix)
        # Use the single Elo gap that gives the weighted probability, so the score agrees with it.
        adj = hot_elo + extra_elo + (-400.0 * math.log10(1.0 / mixed - 1.0) - base)
    p = eng.predict(g, adj)
    p_home = round(p.get('p_home_adj', p['p_home']), 4)
    winner = g['home'] if p_home >= 0.5 else g['away']
    pw = p_home if winner == g['home'] else 1 - p_home
    margin = expected_margin(p['diff'] + adj)
    scores = getattr(eng, 'scores', None)
    proj = scores.project(g, margin) if scores else None
    conf = confidence(pw, quality_issues)
    expl = explain(g, p, notes)
    if proj:
        lead = g['home'] if proj['home'] >= proj['away'] else g['away']
        expl += f" Projected score {g['away']} {proj['away']:.0f}, {g['home']} {proj['home']:.0f} ({lead} by {abs(margin):.1f})." if round(abs(margin), 1) >= 0.5 else f" Projected score {g['away']} {proj['away']:.0f}, {g['home']} {proj['home']:.0f} (even)."
    if conf['issues']:
        expl += ' Confidence lowered one step: ' + '; '.join(conf['issues']) + '.'
    return {'game_id': g['game_id'], 'model_version': MODEL_VERSION, 'season': g['season'], 'week': g['week'], 'game_type': g['game_type'], 'home_team': g['home'], 'away_team': g['away'], 'kickoff': iso(g['kickoff']), 'predicted_winner': winner, 'win_probability': round(pw, 4), 'home_win_probability': p_home, 'away_win_probability': round(1 - p_home, 4), 'confidence': conf['label'], 'confidence_detail': conf, 'expected_margin_home': round(margin, 1), 'projected_score': proj, 'home_rating': round(p['home_rating'], 1), 'away_rating': round(p['away_rating'], 1), 'qb_adjustment': round(adj - hot_elo - extra_elo, 1), 'form_adjustment': round(hot_elo, 1), 'drivers': {'team_strength': round(p['home_rating'] - p['away_rating'], 1), 'home_field': p['home_field'], 'form': round(hot_elo, 1), 'qb': round(adj - hot_elo - extra_elo, 1), **extra}, 'forecast_type': forecast_type, 'uncertain': bool(conf['issues']) or forecast_type != 'standard', 'explanation': expl, 'created_at': iso(created), 'data_cutoff': iso(data_cutoff), 'source_updated': source_updated, 'data_as_of': data_as_of or {}}

def score(records: list[dict]) -> dict:
    n = len(records)
    if not n:
        return {'games': 0, 'correct': 0, 'incorrect': 0, 'ties': 0, 'accuracy': None, 'accuracy_range': None, 'brier': None, 'log_loss': None, 'calibration_error': None, 'calibration': []}
    decided = [r for r in records if r['outcome'] != 0.5]
    correct = sum((1 for r in decided if (r['p_home'] >= 0.5) == (r['outcome'] == 1.0)))
    brier = sum(((r['p_home'] - r['outcome']) ** 2 for r in records)) / n
    clip = lambda p: min(1 - 1e-6, max(1e-6, p))
    log_loss = -sum(r['outcome'] * math.log(clip(r['p_home'])) + (1 - r['outcome']) * math.log(1 - clip(r['p_home'])) for r in records) / n
    bins = []
    for lo in (0.5, 0.6, 0.7, 0.8, 0.9):
        hi = lo + 0.1
        sel = []
        for r in decided:
            pw = max(r['p_home'], 1 - r['p_home'])
            if lo <= pw < hi or (hi >= 1.0 and pw >= lo):
                sel.append((pw, (r['p_home'] >= 0.5) == (r['outcome'] == 1.0)))
        if sel:
            bins.append({'bin': f'{int(lo * 100)}-{int(min(hi, 1) * 100)}%', 'games': len(sel), 'avg_predicted': round(sum((s[0] for s in sel)) / len(sel), 4), 'actual_win_rate': round(sum((s[1] for s in sel)) / len(sel), 4)})
    # Expected calibration error: game-weighted gap between average confidence and hit rate per bin.
    ece = round(sum(b['games'] * abs(b['avg_predicted'] - b['actual_win_rate']) for b in bins) / len(decided), 4) if decided else None
    return {'games': n, 'correct': correct, 'incorrect': len(decided) - correct, 'ties': n - len(decided), 'accuracy': round(correct / len(decided), 4) if decided else None, 'accuracy_range': evaluate.wilson(correct, len(decided)), 'brier': round(brier, 4), 'log_loss': round(log_loss, 4), 'calibration_error': ece, 'calibration': bins}

def outcome_of(g: dict) -> float:
    m = g['home_score'] - g['away_score']
    return 1.0 if m > 0 else 0.0 if m < 0 else 0.5

def standings(games: list[dict], season: int, ratings: dict) -> list[dict]:
    tbl: dict[str, dict] = {}
    for g in games:
        if g['season'] != season or g['game_type'] != 'REG' or (not g['played']):
            continue
        for team, pf, pa in ((g['home'], g['home_score'], g['away_score']), (g['away'], g['away_score'], g['home_score'])):
            t = tbl.setdefault(team, {'team': team, 'w': 0, 'l': 0, 't': 0, 'pf': 0, 'pa': 0, 'last5': []})
            t['pf'] += pf
            t['pa'] += pa
            res = 'W' if pf > pa else 'L' if pf < pa else 'T'
            t[res.lower()] += 1
            t['last5'].append(res)
    out = []
    for team, t in tbl.items():
        gp = t['w'] + t['l'] + t['t']
        out.append({**t, 'name': TEAM_NAMES.get(team, team), 'last5': ''.join(t['last5'][-5:]), 'pct': round((t['w'] + 0.5 * t['t']) / gp, 3) if gp else 0.0, 'diff': t['pf'] - t['pa'], 'elo': round(ratings.get(team, BASE_RATING), 1)})
    out.sort(key=lambda r: -r['elo'])
    return out
