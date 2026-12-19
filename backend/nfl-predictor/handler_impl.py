from __future__ import annotations
import csv
import io
import json
import logging
import os
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from decimal import Decimal
import athletics
import availability
import benchmarks
import context
import evaluate
import evidence
import feeds
import integrity
import model
import news
import playoffs
import qa
import quarterbacks
import review
import rosters
import runs
import team_context
import timeline
import uncertainty
import variants
from validate_data import validate
LOG = logging.getLogger()
LOG.setLevel(logging.INFO)
SCHEDULE_URL = 'https://github.com/nflverse/nflverse-data/releases/download/schedules/games.csv'
INJURY_URL = 'https://github.com/nflverse/nflverse-data/releases/download/injuries/injuries_{season}.csv'
NWS_POINTS = 'https://api.weather.gov/points/{lat:.4f},{lon:.4f}'
LICENSE_NOTE = 'nflverse open data (CC BY 4.0 per nflverse); verify terms before commercial use'
STADIUMS = {'BAL00': (39.278, -76.6227, False), 'BOS00': (42.0909, -71.2643, False), 'BUF00': (42.7738, -78.787, False), 'CAR00': (35.2258, -80.8528, False), 'CHI98': (41.8623, -87.6167, False), 'CIN00': (39.0955, -84.5161, False), 'CLE00': (41.5061, -81.6995, False), 'DEN00': (39.7439, -105.0201, False), 'GNB00': (44.5013, -88.0622, False), 'JAX00': (30.3239, -81.6373, False), 'KAN00': (39.0489, -94.4839, False), 'MIA00': (25.958, -80.2389, False), 'NAS00': (36.1665, -86.7713, False), 'NYC01': (40.8135, -74.0745, False), 'PHI00': (39.9008, -75.1675, False), 'PIT00': (40.4468, -80.0158, False), 'SEA00': (47.5952, -122.3316, False), 'SFO01': (37.403, -121.97, False), 'TAM00': (27.9759, -82.5033, False), 'WAS00': (38.9076, -76.8645, False), 'ATL97': (33.7554, -84.4008, True), 'DAL00': (32.7473, -97.0945, True), 'HOU00': (29.6847, -95.4107, True), 'IND00': (39.7601, -86.1639, True), 'PHO00': (33.5276, -112.2626, True)}
INJURY_STATUSES = ('Out', 'Doubtful', 'Questionable')

def now_utc() -> datetime:
    return datetime.now(timezone.utc).replace(microsecond=0)

def http_get(url: str, user_agent: str, accept: str='*/*', attempts: int=3, timeout: int=20, max_bytes: int=20000000) -> tuple[bytes, dict]:
    last = None
    for i in range(attempts):
        try:
            req = urllib.request.Request(url, headers={'User-Agent': user_agent, 'Accept': accept})
            with urllib.request.urlopen(req, timeout=timeout) as r:
                body = r.read(max_bytes + 1)
                if len(body) > max_bytes:
                    raise ValueError('response too large')
                return (body, dict(r.headers))
        except urllib.error.HTTPError as e:
            last = e
            if e.code in (400, 401, 403, 404):
                break
        except Exception as e:
            last = e
        time.sleep(min(2 ** i, 8))
    reason = f'HTTP {last.code}' if isinstance(last, urllib.error.HTTPError) else type(last).__name__
    raise RuntimeError(f"GET failed for {url.split('?')[0]}: {reason}") from last

def last_modified_iso(headers: dict) -> str | None:
    v = headers.get('Last-Modified') or headers.get('last-modified')
    if not v:
        return None
    try:
        dt = datetime.strptime(v, '%a, %d %b %Y %H:%M:%S GMT').replace(tzinfo=timezone.utc)
        return model.iso(dt)
    except ValueError:
        return None

class DynamoStore:

    def __init__(self, table_name: str):
        import boto3
        from boto3.dynamodb.conditions import Attr
        self._attr = Attr
        self.table = boto3.resource('dynamodb').Table(table_name)
        self._cond_exc = self.table.meta.client.exceptions.ConditionalCheckFailedException

    def acquire_lock(self, owner: str, ttl_s: int=600) -> bool:
        now = int(time.time())
        try:
            self.table.put_item(Item={'game_id': '__lock__', 'model_version': 'run', 'owner': owner, 'expires_at': now + ttl_s}, ConditionExpression=self._attr('game_id').not_exists() | self._attr('expires_at').lt(now))
            return True
        except self._cond_exc:
            return False

    def release_lock(self, owner: str):
        try:
            self.table.delete_item(Key={'game_id': '__lock__', 'model_version': 'run'}, ConditionExpression=self._attr('owner').eq(owner))
        except self._cond_exc:
            pass

    def put_if_absent(self, item: dict) -> bool:
        # New picks carry a checksum so later edits can be detected (see integrity.py).
        clean = json.loads(json.dumps(integrity.seal(item)), parse_float=Decimal)
        try:
            self.table.put_item(Item=clean, ConditionExpression=self._attr('game_id').not_exists())
            return True
        except self._cond_exc:
            return False

    def get_meta(self, key: str):
        it = self.table.get_item(Key={'game_id': key, 'model_version': 'meta'}).get('Item')
        return json.loads(it['body']) if it else None

    def put_meta(self, key: str, value: dict):
        self.table.put_item(Item={'game_id': key, 'model_version': 'meta', 'body': json.dumps(value, separators=(',', ':'))})

    def all_predictions(self) -> list[dict]:
        items, kw = ([], {})
        while True:
            # Skip saved run data and other records that are not picks.
            page = self.table.scan(FilterExpression=~self._attr('game_id').begins_with('__'), **kw)
            items.extend(page['Items'])
            if 'LastEvaluatedKey' not in page:
                break
            kw['ExclusiveStartKey'] = page['LastEvaluatedKey']
        out = []
        for it in items:
            if it['game_id'].startswith('__'):
                continue
            out.append(json.loads(json.dumps(it, default=lambda d: float(d) if d % 1 else int(d))))
        return out

class S3Publisher:

    def __init__(self, bucket: str, key: str):
        import boto3
        self.s3, self.bucket, self.key = (boto3.client('s3'), bucket, key)

    def publish(self, body: bytes):
        self.s3.put_object(Bucket=self.bucket, Key=self.key, Body=body, ContentType='application/json; charset=utf-8', CacheControl='public, max-age=300', ServerSideEncryption='AES256')

def load_injuries(season: int, ua: str, fetch=http_get) -> dict:
    try:
        body, headers = fetch(INJURY_URL.format(season=season), ua, attempts=2)
    except Exception as e:
        LOG.warning('injuries unavailable: %s', e)
        return {'available': False, 'reason': 'Injury feed unavailable this run', 'by_team': {}}
    rows = list(csv.DictReader(io.StringIO(body.decode('utf-8-sig'))))
    if not rows or 'report_status' not in rows[0]:
        return {'available': False, 'reason': 'Injury feed schema changed', 'by_team': {}}
    latest_week: dict[str, int] = {}
    for r in rows:
        if r.get('game_type') == 'REG' or r.get('season_type') in ('REG', 'POST'):
            t = model.TEAM_ALIASES.get(r['team'], r['team'])
            latest_week[t] = max(latest_week.get(t, 0), int(r['week'] or 0))
    by_team: dict[str, dict] = {}
    # Every row in each team's latest report, including players with no game status.
    reports: dict[str, dict] = {}
    for r in rows:
        t = model.TEAM_ALIASES.get(r['team'], r['team'])
        if t not in latest_week or int(r['week'] or 0) != latest_week[t]:
            continue
        status = r.get('report_status')
        reports.setdefault(t, {'week': latest_week[t], 'players': []})['players'].append({'name': r.get('full_name', ''), 'position': r.get('position', ''), 'gsis_id': r.get('gsis_id', ''), 'status': status if status in INJURY_STATUSES else None, 'injury': r.get('report_primary_injury') or r.get('practice_primary_injury') or '', 'practice': (r.get('practice_status') or '').strip() or None})
    for r in rows:
        t = model.TEAM_ALIASES.get(r['team'], r['team'])
        if int(r['week'] or 0) != latest_week.get(t) or r.get('report_status') not in INJURY_STATUSES:
            continue
        e = by_team.setdefault(t, {'week': latest_week[t], 'players': []})
        e['players'].append({'name': r.get('full_name', ''), 'position': r.get('position', ''), 'gsis_id': r.get('gsis_id', ''), 'status': r['report_status'], 'injury': r.get('report_primary_injury') or '', 'practice': (r.get('practice_status') or '').strip() or None, 'updated': (r.get('date_modified') or '').strip() or None})
    order = {s: i for i, s in enumerate(INJURY_STATUSES)}
    for e in by_team.values():
        e['players'].sort(key=lambda p: (order[p['status']], p['position'], p['name']))
    return {'available': True, 'source_updated': last_modified_iso(headers), 'by_team': by_team, 'reports': reports}
INJURY_CACHE_KEY = '__injuries__'
INJURY_CACHE_DAYS = 7

def load_injuries_cached(season: int, ua: str, fetch, store, now: datetime) -> dict:
    inj = load_injuries(season, ua, fetch)
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    if inj['available']:
        inj['fetched_at'] = model.iso(now)
        if put_meta:
            try:
                put_meta(INJURY_CACHE_KEY, {'by_team': inj['by_team'], 'reports': inj['reports'], 'source_updated': inj.get('source_updated'), 'fetched_at': inj['fetched_at'], 'season': season})
            except Exception as e:
                LOG.warning('injury cache write failed: %s', e)
        return inj
    cached = None
    if get_meta:
        try:
            cached = get_meta(INJURY_CACHE_KEY)
        except Exception as e:
            LOG.warning('injury cache read failed: %s', e)
    if cached and cached.get('season') == season and (cached.get('fetched_at', '') >= model.iso(now - timedelta(days=INJURY_CACHE_DAYS))):
        return {'available': True, 'stale': True, 'reason': inj.get('reason'), 'by_team': cached['by_team'], 'reports': cached.get('reports') or {}, 'source_updated': cached.get('source_updated'), 'fetched_at': cached['fetched_at']}
    return inj

def game_weather(g: dict, now: datetime, ua: str, cache: dict, fetch=http_get) -> dict:
    roof = g['roof']
    if roof in ('dome', 'closed'):
        return {'available': False, 'applicable': False, 'reason': 'Indoor game'}
    st = STADIUMS.get(g['stadium_id'])
    if not st:
        return {'available': False, 'applicable': True, 'reason': 'No supported forecast for this venue'}
    if not timeline.final_due(g['kickoff'], now):
        return {'available': False, 'applicable': True, 'pending': True, 'reason': 'Forecast posts within 3 hours of kickoff'}
    lat, lon, retractable = st
    try:
        if g['stadium_id'] not in cache:
            body, _ = fetch(NWS_POINTS.format(lat=lat, lon=lon), ua, 'application/geo+json', attempts=1, timeout=8)
            cache[g['stadium_id']] = json.loads(body)['properties']['forecastHourly']
        body, headers = fetch(cache[g['stadium_id']], ua, 'application/geo+json', attempts=2, timeout=8)
        props = json.loads(body)['properties']
        for p in props['periods']:
            start = datetime.fromisoformat(p['startTime']).astimezone(timezone.utc)
            end = datetime.fromisoformat(p['endTime']).astimezone(timezone.utc)
            if start <= g['kickoff'] < end:
                pop = (p.get('probabilityOfPrecipitation') or {}).get('value')
                return {'available': True, 'applicable': True, 'temperature_f': p.get('temperature'), 'wind': p.get('windSpeed'), 'wind_direction': p.get('windDirection'), 'summary': p.get('shortForecast'), 'precip_chance': pop, 'forecast_for': model.iso(start), 'source_updated': props.get('updateTime') or props.get('generatedAt'), 'checked_at': model.iso(now), 'note': 'Retractable roof: may be closed' if retractable and roof != 'open' else None}
        return {'available': False, 'applicable': True, 'reason': 'Kickoff outside forecast window'}
    except Exception as e:
        LOG.warning('weather unavailable for %s: %s', g['game_id'], e)
        return {'available': False, 'applicable': True, 'reason': 'Weather service unavailable this run'}

WEATHER_CACHE_KEY = '__weather__'

def pregame_weather(upcoming: list[dict], now: datetime, ua: str, store, fetch=http_get) -> dict:
    """Fetch each game's forecast once, shortly before kickoff, then reuse it."""
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    saved = {}
    if get_meta:
        try:
            saved = get_meta(WEATHER_CACHE_KEY) or {}
        except Exception as e:
            LOG.warning('weather cache read failed: %s', e)
    out, keep, points = ({}, {}, {})
    for g in upcoming:
        gid, kickoff = (g['game_id'], model.iso(g['kickoff']))
        entry = saved.get(gid)
        # A rescheduled game needs a new forecast.
        if entry and entry.get('kickoff') == kickoff:
            out[gid] = entry['weather']
        else:
            out[gid] = game_weather(g, now, ua, points, fetch)
        if out[gid]['available']:
            keep[gid] = {'kickoff': kickoff, 'weather': out[gid]}
    if put_meta and keep != saved:
        try:
            put_meta(WEATHER_CACHE_KEY, keep)
        except Exception as e:
            LOG.warning('weather cache write failed: %s', e)
    return out

def team_pages(games, season, out_games, players, team_tot, ctx, eng, rost=None, key_reason=None) -> dict:
    out = {}
    next_by_team = {}
    for g in out_games:
        for side, opp in (('home', 'away'), ('away', 'home')):
            next_by_team.setdefault(g[f'{side}_team'], {'game_id': g['game_id'], 'opponent': g[f'{opp}_team'], 'home': side == 'home', 'kickoff': g['kickoff']})
    for team, name in model.TEAM_NAMES.items():
        results = []
        for g in games:
            if g['season'] != season or not g['played'] or team not in (g['home'], g['away']):
                continue
            home = g['home'] == team
            pf, pa = (g['home_score'], g['away_score']) if home else (g['away_score'], g['home_score'])
            results.append({'week': g['week'], 'game_type': g['game_type'], 'opponent': g['away'] if home else g['home'], 'home': home, 'neutral': g['neutral'], 'points_for': pf, 'points_against': pa, 'result': 'W' if pf > pa else 'L' if pf < pa else 'T'})
        out[team] = {'name': name, 'elo': round(eng.ratings.get(team, model.BASE_RATING), 1), 'results': results, 'form': context.team_form(ctx['team_week'], games, season, team) if ctx['team_week'] else None, 'leaders': context.team_leaders(players, team_tot, team) if players else None, 'next_game': next_by_team.get(team), 'roster_moves': rosters.moves(rost, team, key_reason(team)) if rost and rost.get('available') else None, 'roster_week': (rost or {}).get('week')}
    return out
NEWS_CACHE_KEY = '__news_v2__'
NEWS_CACHE_HOURS = 24
NEWS_REFETCH_HOURS = 3
NEWS_GAMES_PER_RUN = 8

def load_news(upcoming: list[dict], ua: str, fetch, now: datetime, store, opts: dict) -> dict:
    """Refresh the games checked longest ago and keep every other recent check."""
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    saved = {}
    if get_meta:
        try:
            saved = get_meta(NEWS_CACHE_KEY) or {}
        except Exception as e:
            LOG.warning('news cache read failed: %s', e)
    ids = {g['game_id'] for g in upcoming}
    expired = model.iso(now - timedelta(hours=NEWS_CACHE_HOURS))
    checks = {k: v for k, v in saved.items() if k in ids and v['at'] >= expired}
    refetch = model.iso(now - timedelta(hours=NEWS_REFETCH_HOURS))
    last = lambda g: checks[g['game_id']]['at'] if g['game_id'] in checks else ''
    due = sorted((g for g in upcoming if opts.get('force') or last(g) < refetch), key=lambda g: (last(g), g['kickoff']))
    if due:
        try:
            res = news.collect(due[:NEWS_GAMES_PER_RUN], ua, fetch, now, opts.get('deadline'), opts.get('sleep', time.sleep), opts.get('clock', time.monotonic))
            checks.update({gid: {'at': model.iso(now), 'items': items} for gid, items in res['by_game'].items()})
        except Exception as e:
            LOG.warning('news unavailable: %s', e)
    if put_meta and checks != saved:
        try:
            put_meta(NEWS_CACHE_KEY, checks)
        except Exception as e:
            LOG.warning('news cache write failed: %s', e)
    oldest = model.iso(now - timedelta(hours=72))
    by_game = {gid: [it for it in c['items'] if it['seen_at'] >= oldest] for gid, c in checks.items()}
    checked_at = {gid: c['at'] for gid, c in checks.items()}
    return {'available': bool(checks) or not upcoming, 'by_game': by_game, 'checked_at': checked_at, 'fetched_at': min(checked_at.values(), default=None)}

def earliest_by_game(preds: list[dict]) -> dict:
    out: dict[str, dict] = {}
    for p in sorted(preds, key=lambda p: p['created_at']):
        out.setdefault(p['game_id'], p)
    return out

HISTORY_GAMES = 20

def public_pick(p: dict | None) -> dict | None:
    return {k: v for k, v in p.items() if k not in ('record', 'models')} if p else None

def build_payload(games: list[dict], schedule_updated: str | None, store, now: datetime, ua: str, lookahead_days: int=8, fetch=http_get, depth_loader=context.stream_latest_depth, news_opts: dict | None=None) -> tuple[dict, dict]:
    played = [g for g in games if g['played']]
    if not played:
        raise model.SchemaError('feed contains no completed games')
    data_cutoff = max((g['kickoff'] for g in played))
    season = max((g['season'] for g in games if g['kickoff'] <= now + timedelta(days=200)))
    ctx = context.load_all(season, ua, fetch, depth_loader)
    # Check listed starters against passing stats before rating any team.
    games, starter_conflicts = quarterbacks.correct_starters(games, ctx['player_week'])
    eng, backtest_rows, qb_tracker = model.run_history(games, games)
    for c in starter_conflicts:
        qb_tracker.backup_games[c['game_id']] = None
    notices = []
    lagging = [g for g in games if not g['played'] and g['kickoff'] < now - timedelta(hours=8)]
    pending_teams = {t for g in lagging for t in (g['home'], g['away'])}
    if lagging:
        notices.append(f'{len(lagging)} completed game(s) not yet in the results feed; predictions for those teams wait until results arrive.')
    upcoming = [g for g in games if not g['played'] and now < g['kickoff'] <= now + timedelta(days=lookahead_days)]
    opening_picks, final_picks = timeline.split_picks(store.all_predictions())
    existing = opening_picks
    stats = {'created': 0, 'kept': 0, 'skipped': 0, 'finals': 0}
    get_meta = getattr(store, 'get_meta', None)
    trail = {}
    if get_meta:
        try:
            trail = get_meta(timeline.TRAIL_KEY) or {}
        except Exception as e:
            LOG.warning('trail read failed: %s', e)
    injuries = load_injuries_cached(season, ua, fetch, store, now)
    rost = rosters.load(season, ua, fetch)
    players, team_tot, stats_through = context.season_player_totals(ctx['player_week'] or [])
    stats_season = ctx['stats_season'].get('player_week')
    in_season = any((not g['played'] and now < g['kickoff'] <= now + timedelta(days=lookahead_days) for g in games))
    depth = context.projected_qbs(ctx['depth'])
    depth_age_days = None
    if ctx['updated'].get('depth'):
        depth_dt = datetime.strptime(ctx['updated']['depth'][:19], '%Y-%m-%dT%H:%M:%S').replace(tzinfo=timezone.utc)
        depth_age_days = (now - depth_dt).total_seconds() / 86400
    depth_usable = depth_age_days is not None and depth_age_days <= context.STALE_DEPTH_DAYS
    if ctx['depth'] and (not depth_usable):
        notices.append('Depth chart is more than 24 hours old; QB changes are not applied until it updates.')
    qb_names = {}
    for g in games:
        for side in ('home', 'away'):
            if g[f'{side}_qb_id']:
                qb_names[g[f'{side}_qb_id']] = g[f'{side}_qb_name']
    venues = context.home_venues(games, season)
    starts_by_qb = context.qb_starts(ctx['player_week'] or []) if stats_season == season else {}
    clinched = playoffs.Tracker(games)
    snaps = athletics.load(season, ua, fetch, store)
    season_started = any(g['season'] == season and g['game_type'] == 'REG' for g in played)
    qb_evidence = quarterbacks.load_evidence(season, ctx['player_week'], stats_season, season_started, ua, fetch, store)
    # Team context covers only this season, even if the feed fell back to last season.
    stat_rows = ctx['team_week'] if ctx['stats_season'].get('team_week') == season else None
    games_rows = team_context.by_game(stat_rows)
    pass_defense = team_context.pass_defense(games_rows, model.TEAM_NAMES)
    stamps = {'schedule': schedule_updated, 'injuries': injuries.get('source_updated'), 'depth': ctx['updated'].get('depth'), 'rosters': rost.get('source_updated'), 'player_stats': ctx['updated'].get('player_week'), 'team_stats': ctx['updated'].get('team_week'), 'snaps': snaps['source_updated']}
    feed_news = feeds.load(ua, fetch, now, store)
    team_news = feeds.add_to_games(load_news(upcoming, ua, fetch, now, store, news_opts or {}), upcoming, feed_news)

    def key_reason(team):

        def why(pid):
            p = players.get(pid)
            return context.is_key_player(p, team_tot.get(team)) if p else None
        return why
    forecasts = pregame_weather(upcoming, now, ua, store, fetch)
    out_games = []
    pending = {}
    run_states = {}
    run_records = {'saved': 0, 'failed': []}
    benchmarks.collect(upcoming, ua, fetch, now, store)
    for g in upcoming:
        inj_week = {s: (injuries['by_team'].get(g[s]) or {}).get('week') for s in ('home', 'away')}
        inj_current = {s: inj_week[s] is not None and inj_week[s] >= g['week'] for s in ('home', 'away')}
        season_starts = {s: qb_tracker.by_season.get((g['season'], g[s]), []) for s in ('home', 'away')}
        qb = {}
        for s in ('home', 'away'):
            if depth_usable:
                qb[s] = quarterbacks.situation(g[s], g['week'], depth, (injuries.get('reports') or {}).get(g[s]), qb_tracker, season_starts[s], qb_names, lambda pid, t=g[s]: rosters.status_of(rost, t, pid), stamps)
            else:
                qb[s] = {'available': False, 'reason': 'Depth chart unavailable or stale', 'uncertain': True}
            quarterbacks.add_numbers(g[s], qb[s], qb_tracker, qb_evidence, g['season'], starts_by_qb)
        forecast_type, mix = quarterbacks.combine(qb['home'], qb['away'])
        hot = {}
        for s in ('home', 'away'):
            hq = model.hot_qb(starts_by_qb.get(qb[s].get('id'), []) if qb[s].get('available') else [])
            hq['name'] = qb[s].get('projected')
            hot[s] = {'team': model.hot_team(eng, g[s], g['season']), 'qb': hq}
        blocked = g['home'] in pending_teams or g['away'] in pending_teams
        absences = {s: context.key_absences(g[s], injuries, players, team_tot) if inj_current[s] else [] for s in ('home', 'away')} if players else None
        sched = context.schedule_factors(g, games, venues)
        moves_ctx = {s: rosters.moves(rost, g[s], key_reason(g[s])) for s in ('home', 'away')} if rost['available'] else None
        weather = forecasts[g['game_id']]
        flags, quality = uncertainty.build(g, g['kickoff'], now, qb, injuries, inj_current, absences, sched, moves_ctx, weather, depth_usable, blocked)
        for c in starter_conflicts:
            if c['team'] in (g['home'], g['away']) and c['season'] == season and c['game_id'] in qb_tracker.recent_games(c['team']):
                flags.append({'type': 'qb_data_conflict', 'severity': 'medium', 'team': c['team'], 'model_input': True, 'text': f"{c['team']}, week {c['week']}: the schedule lists {c['listed']} as the starter, but he had no dropbacks. {c['used']} had the most ({c['dropbacks']}), so the model uses him."})
        standing = clinched.before(g)
        body = athletics.effects(g, snaps, injuries.get('reports') or {})
        effects = {'clinch': clinched.effect(g), **body['elo']}
        game_news = team_news['by_game'].get(g['game_id'], [])
        qb_news = {}
        for s in ('away', 'home'):
            found = feeds.qb_alert(g[s], game_news, [q['name'] for q in depth.get(g[s], [])], ctx['updated'].get('depth'))
            if found:
                qb_news[g[s]] = found
                n = len(found['reports'])
                flags.append({'type': 'qb_news', 'severity': 'high', 'team': g[s], 'model_input': False, 'text': f"{g[s]}: {n} QB report{'' if n == 1 else 's'} from {', '.join(found['outlets'])} {'is' if n == 1 else 'are'} newer than the depth chart. See Team news. The forecast still uses the data above, and confidence is lower."})
                quality.append(f'{g[s]} has QB news newer than the depth chart')
        flags.sort(key=lambda f: uncertainty.SEVERITY[f['severity']])
        data_as_of = {'results': model.iso(data_cutoff), 'schedule_feed': schedule_updated, 'injury_report': injuries.get('source_updated'), 'depth_chart': ctx['updated'].get('depth'), 'rosters': rost.get('source_updated')}
        qb_in = {s: {'change': q.get('change'), 'name': q.get('projected'), 'elo': q.get('elo')} for s, q in qb.items()}

        def predict(inputs, kind='standard', weighted=None, name=None):
            return model.make_prediction(eng, g, now, data_cutoff, schedule_updated, inputs, hot, quality, data_as_of, kind, weighted, variants.extra(effects, name))
        cand = predict(qb_in, forecast_type, mix)
        for s in ('home', 'away'):
            for o in qb[s].get('options', []):
                if o['basis'] == 'ruled_out':
                    continue
                # The other team keeps its assumed starter.
                alt = predict({**qb_in, s: {'name': o['player'], 'elo': o['elo']}})
                o.update(home_win_probability=alt['home_win_probability'], predicted_winner=alt['predicted_winner'], changes_pick=alt['predicted_winner'] != cand['predicted_winner'])
        # Run every model on the same pregame data. Only the active model makes picks.
        models = {}
        for name in variants.MODELS:
            theirs = {s: quarterbacks.for_model(q, name) for s, q in qb.items()}
            inputs = {s: {'change': q.get('change'), 'name': q.get('projected'), 'elo': q.get('elo')} for s, q in theirs.items()}
            models[name] = predict(inputs, *quarterbacks.combine(theirs['home'], theirs['away']), name)['home_win_probability']
        cand['models'] = models
        run_states[g['game_id']] = {
            'model': cand['model_version'], 'pick': cand['predicted_winner'], 'home_win_probability': cand['home_win_probability'],
            'forecast_type': cand['forecast_type'], 'confidence': cand['confidence'], 'issues': quality, 'models': models,
            'inputs': {'home_rating': cand['home_rating'], 'away_rating': cand['away_rating'], 'drivers': cand['drivers'],
                       'effects': effects, 'playoffs': standing, 'missing_regulars': body['missing'], 'form': {s: hot[s]['team'] for s in hot},
                       'qb': {s: {**{k: q.get(k) for k in ('id', 'projected', 'uncertain_reason', 'change_elo', 'form_elo', 'start_rate')},
                                  'options': [{k: o.get(k) for k in ('id', 'player', 'basis', 'change_elo', 'form_elo')} for o in q.get('options', [])]}
                              for s, q in qb.items()},
                       'injuries': {s: {'week': r.get('week'), 'players': [[p['gsis_id'], p['status'], p['practice']] for p in r.get('players', []) if p['status']]}
                                    for s in ('home', 'away') for r in [(injuries.get('reports') or {}).get(g[s]) or {}]},
                       'qb_news': qb_news, 'results_through': model.iso(data_cutoff)}}
        current = {k: cand.get(k) for k in ('predicted_winner', 'win_probability', 'home_win_probability', 'away_win_probability', 'confidence', 'confidence_detail', 'expected_margin_home', 'projected_score', 'explanation', 'qb_adjustment', 'form_adjustment', 'data_as_of', 'forecast_type', 'uncertain', 'drivers')}
        current.update(as_of=model.iso(now), engine=cand['model_version'])
        pending[g['game_id']] = (g, cand, blocked)
        form = {s: context.team_form(stat_rows, games, season, g[s]) for s in ('home', 'away')} if stat_rows else None
        avail = {s: availability.build(g, s, injuries, rost, qb[s], key_reason(g[s]), body['profile'][s], snaps['born']) for s in ('home', 'away')}
        factor_list = evidence.factors(g, cand, hot, qb, form, pass_defense, sched, weather, stamps, standing, body)
        team_ctx = {s: team_context.build(g[s], games, season, games_rows, avail[s], (moves_ctx or {}).get(s), game_news, season_starts[s], stamps) for s in ('home', 'away')}
        inj = {'available': injuries['available'], 'reason': injuries.get('reason'), 'source_updated': injuries.get('source_updated'), 'home': injuries['by_team'].get(g['home']), 'away': injuries['by_team'].get(g['away']), 'current_week': inj_current['home'] and inj_current['away'], 'stale': bool(injuries.get('stale')), 'fetched_at': injuries.get('fetched_at'), 'official_url': 'https://www.nfl.com/injuries/'}
        game_ctx = {'qb': qb, 'key_absences': absences, 'leaders': {s: context.team_leaders(players, team_tot, g[s]) for s in ('home', 'away')} if players else None, 'form': form, 'injury_current': inj_current, 'playoffs': standing, 'factors': sched, 'hot': hot, 'roster_moves': moves_ctx, 'roster_week': rost.get('week')}
        out_games.append({'game_id': g['game_id'], 'season': g['season'], 'week': g['week'], 'game_type': g['game_type'], 'kickoff': model.iso(g['kickoff']), 'home_team': g['home'], 'away_team': g['away'], 'home_name': model.TEAM_NAMES.get(g['home'], g['home']), 'away_name': model.TEAM_NAMES.get(g['away'], g['away']), 'venue': g['stadium'], 'roof': g['roof'] or 'unknown', 'neutral': g['neutral'], 'forecast_type': forecast_type, 'qb_news': qb_news, 'similar_games': review.similar_games(backtest_rows, season, cand['win_probability']), 'factors': factor_list, 'reasons': evidence.reasons(g, factor_list), 'availability': avail, 'team_context': team_ctx, 'prediction': None, 'prediction_status': 'stored', 'weather': weather, 'injuries': inj, 'flags': flags, 'data_quality': {'issues': quality, 'level': 'limited' if quality else 'good'}, 'current': current, 'final': None, 'final_lock_at': model.iso(g['kickoff'] - timeline.FINAL_LOCK_BEFORE), 'context': game_ctx, 'news': {'items': game_news, 'fetched_at': team_news['checked_at'].get(g['game_id']), 'from_cache': team_news['checked_at'].get(g['game_id'], '') < model.iso(now - timedelta(hours=NEWS_REFETCH_HOURS))}})
    for g_out in out_games:
        t = timeline.update_trail(trail, g_out, now)
        g_out['trail'] = t['points']
        g_out['changes'] = [{'at': e[0], 'kind': e[1], 'text': e[2]} for e in reversed(t['events'])]
        g, cand, blocked = pending[g_out['game_id']]
        pred, final, status = existing.get(g['game_id']), final_picks.get(g['game_id']), 'stored'
        used = {'schedule': stamps['schedule'], 'injury_report': stamps['injuries'], 'injury_report_checked': injuries.get('fetched_at'), 'depth_chart': stamps['depth'], 'rosters': stamps['rosters'], 'player_stats': stamps['player_stats'], 'team_stats': stamps['team_stats'], 'snap_counts': stamps['snaps'], 'weather': g_out['weather'].get('source_updated'), 'news_checked': g_out['news']['fetched_at'], 'read_at': model.iso(now)}
        saved_run = runs.save(store, g['game_id'], g['kickoff'], now, run_states[g['game_id']], stamps)
        if saved_run:
            run_records['saved'] += 1
        elif saved_run is False:
            run_records['failed'].append(g['game_id'])
        can_save = runs.open_for(g['kickoff'], now)
        cand['record'] = evidence.pick_record(g_out, used, t)
        if not final and (not blocked) and can_save and timeline.final_due(g['kickoff'], now):
            f = timeline.make_final(cand, g['kickoff'], now)
            if store.put_if_absent(f):
                final, stats['finals'] = (f, stats['finals'] + 1)
            else:
                final = timeline.split_picks(store.all_predictions())[1].get(g['game_id'])
        if pred:
            stats['kept'] += 1
        elif blocked:
            status, stats['skipped'] = ('waiting for prior results', stats['skipped'] + 1)
        elif not can_save:
            status, stats['skipped'] = ('too close to kickoff', stats['skipped'] + 1)
        elif store.put_if_absent(cand):
            pred, stats['created'] = (cand, stats['created'] + 1)
        else:
            pred = timeline.split_picks(store.all_predictions())[0].get(g['game_id'])
        g_out.update(prediction=public_pick(pred), final=public_pick(final), prediction_status=status)
        g_out['what_changed'] = timeline.what_changed(g_out, g_out['news']['items'], bool(g_out['news'].get('from_cache')), now)
    # Keep update logs for games that have started until their results are saved.
    all_trails = trail
    started = {g['game_id'] for g in games if not g['played'] and g['kickoff'] <= now}
    trail = timeline.prune_trail(trail, {g['game_id'] for g in out_games} | started, now)
    put_meta = getattr(store, 'put_meta', None)
    if put_meta:
        try:
            put_meta(timeline.TRAIL_KEY, trail)
        except Exception as e:
            LOG.warning('trail write failed: %s', e)
    day_ago = model.iso(now - timedelta(hours=24))
    changes_24h = sorted(({'at': c['at'], 'kind': c['kind'], 'text': c['text'], 'game_id': g['game_id'], 'matchup': f"{g['away_team']} @ {g['home_team']}"} for g in out_games for c in g['changes'] if c['at'] >= day_ago), key=lambda c: c['at'], reverse=True)[:40]
    by_id = {g['game_id']: g for g in games}
    graded, by_week, by_model, by_conf, by_season, err_rows = ([], {}, {}, {}, {}, [])
    backup_recs, uncertain_recs = ({True: [], False: [], None: []}, {True: [], False: [], None: []})
    records = {}
    eval_rows = []
    stored = store.all_predictions()
    opening_picks, final_picks = timeline.split_picks(stored)
    opening_recs = []
    for p in opening_picks.values():
        g = by_id.get(p['game_id'])
        if g and g['played'] and (p['created_at'] < p['kickoff']):
            opening_recs.append({'p_home': p['home_win_probability'], 'outcome': model.outcome_of(g)})
    officials = {gid: timeline.official(opening_picks, final_picks, gid) for gid in opening_picks.keys() | final_picks.keys()}
    for p in sorted(officials.values(), key=lambda p: p['kickoff']):
        g = by_id.get(p['game_id'])
        if not g or not g['played'] or p['created_at'] >= p['kickoff']:
            continue
        rec = {'p_home': p['home_win_probability'], 'outcome': model.outcome_of(g)}
        backup = qb_tracker.backup_games.get(g['game_id'])
        # Older picks may have only the data-quality label. Anything else was not recorded.
        quality_label = (p.get('confidence_detail') or {}).get('data_quality')
        uncertain = p['uncertain'] if 'uncertain' in p else quality_label == 'limited' if quality_label else None
        if g['season'] == season:
            backup_recs[backup].append(rec)
            uncertain_recs[uncertain].append(rec)
        records[p['game_id']] = p.get('record')
        # Skip the QB check if the starter data conflicts.
        conflict = any(c['game_id'] == g['game_id'] for c in starter_conflicts)
        facts = review.describe(p, g, games_rows, {} if conflict else {s: (g[f'{s}_qb_id'], g[f'{s}_qb_name']) for s in ('home', 'away') if g[f'{s}_qb_id']})
        by_week.setdefault((g['season'], g['week']), []).append(rec)
        by_model.setdefault(p.get('engine') or p['model_version'], []).append(rec)
        by_conf.setdefault(p.get('confidence') or 'Unknown', []).append(rec)
        by_season.setdefault(g['season'], []).append(rec)
        if p.get('projected_score'):
            err_rows.append({'proj': p['projected_score'], 'game': g})
        winner = g['home'] if rec['outcome'] == 1 else g['away'] if rec['outcome'] == 0 else None
        graded.append({**{k: p[k] for k in ('game_id', 'week', 'season', 'home_team', 'away_team', 'predicted_winner', 'win_probability', 'model_version', 'created_at', 'kickoff')}, 'engine': p.get('engine') or p['model_version'], 'home_win_probability': p['home_win_probability'], 'confidence': p.get('confidence'), 'forecast_type': p.get('forecast_type'), 'uncertain': uncertain, 'backup_qb': backup, 'pick_type': 'final' if p.get('model_version') == 'final' else 'opening', 'home_score': g['home_score'], 'away_score': g['away_score'], 'actual_winner': winner, 'correct': None if winner is None else winner == p['predicted_winner'], **facts})
        saved = p.get('record') or {}
        side = 1 if p['predicted_winner'] == g['home'] else -1
        form_elo = (p.get('drivers') or {}).get('form', p.get('form_adjustment'))
        eval_rows.append({**graded[-1], 'outcome': rec['outcome'], 'neutral': g['neutral'], 'picked_home': side == 1,
                          'form': None if form_elo is None else side * form_elo,
                          'old_injuries': any(a['state'] != 'current' for a in saved['availability'].values()) if saved.get('availability') else None,
                          'qb_news': bool(saved['qb_news']) if 'qb_news' in saved else None,
                          'models': p.get('models') or {} if p.get('model_version') == 'final' else {}})
    reviewed = [r for r in graded if r['season'] == season]
    results = evidence.save_results(store, season, graded, all_trails, model.iso(now))
    history = [{**r, 'record': records[r['game_id']], 'late_updates': (results.get(r['game_id']) or {}).get('late_updates', [])} for r in reversed(graded[-HISTORY_GAMES:])]
    season_recs = by_season.get(season, [])
    season_rows = [r for r in eval_rows if r['season'] == season]
    recent = [{'p_home': r['home_win_probability'], 'outcome': r['outcome']} for r in eval_rows[-evaluate.ROLLING:]]
    evaluation = {'active': variants.ACTIVE, 'active_factors': list(variants.MODELS[variants.ACTIVE]),
                  'models': [{'name': n, 'factors': list(f)} for n, f in variants.MODELS.items()],
                  'live': evaluate.live(eval_rows, variants.ACTIVE, variants.MODELS), 'min_games': evaluate.MIN_LIVE,
                  'rolling': {'window': evaluate.ROLLING, **model.score(recent)},
                  'patterns': evaluate.patterns(season_rows), 'min_pattern_games': evaluate.MIN_PATTERN,
                  'home_baseline': benchmarks.home_baseline(season_rows), 'benchmarks': benchmarks.compare(eval_rows, store)}
    all_live = [r for recs in by_model.values() for r in recs]
    season_games = []
    for g in games:
        if g['season'] != season:
            continue
        if g['played']:
            gstat = 'final'
        elif g['kickoff'] <= now:
            gstat = 'in_progress' if now - g['kickoff'] <= timedelta(hours=4, minutes=30) else 'awaiting_result'
        else:
            gstat = 'upcoming'
        p = officials.get(g['game_id'])
        pick = grade = None
        if p and p['created_at'] < p['kickoff']:
            pick = {k: p.get(k) for k in ('predicted_winner', 'win_probability', 'home_win_probability', 'confidence', 'created_at', 'projected_score', 'expected_margin_home')}
            pick['model_version'] = p.get('engine') or p['model_version']
            pick['pick_type'] = 'final' if p.get('model_version') == 'final' else 'opening'
        if gstat == 'final' and pick:
            oc = model.outcome_of(g)
            winner = g['home'] if oc == 1 else g['away'] if oc == 0 else None
            grade = {'correct': None if winner is None else winner == pick['predicted_winner'], 'actual_winner': winner}
            ps = pick.get('projected_score')
            if ps:
                grade['margin_error'] = round(abs(ps['home'] - ps['away'] - (g['home_score'] - g['away_score'])), 1)
                grade['total_error'] = round(abs(ps['home'] + ps['away'] - g['home_score'] - g['away_score']), 1)
        season_games.append({'game_id': g['game_id'], 'week': g['week'], 'game_type': g['game_type'], 'kickoff': model.iso(g['kickoff']), 'home_team': g['home'], 'away_team': g['away'], 'status': gstat, 'home_score': g['home_score'], 'away_score': g['away_score'], 'venue': g['stadium'], 'neutral': g['neutral'], 'pick': pick, 'grade': grade})
    first_pick: dict[str, str] = {}
    for p in stored:
        v = p.get('engine') or p['model_version']
        if v != 'final' and (v not in first_pick or p['created_at'] < first_pick[v]):
            first_pick[v] = p['created_at']
    model_history = [{**h, 'first_pick_at': first_pick.get(h['version'])} for h in model.MODEL_HISTORY]
    bt_season = [{'p_home': r['p_home'], 'outcome': model.outcome_of(r['game'])} for r in backtest_rows if r['game']['season'] == season]
    bt_recent = [{'p_home': r['p_home'], 'outcome': model.outcome_of(r['game'])} for r in backtest_rows if season - 6 <= r['game']['season'] < season]
    bt_err = model.score_error([r for r in backtest_rows if season - 6 <= r['game']['season'] < season])
    payload = {'schema_version': 2, 'generated_at': model.iso(now), 'model_version': model.MODEL_VERSION, 'status': 'degraded' if notices or (in_season and (not injuries['available'] or ctx['errors'] or (not team_news['available']))) else 'ok', 'notices': notices, 'season': season, 'current_week': min((g['week'] for g in out_games), default=None), 'sources': {'schedule': {'name': 'nflverse schedules (games.csv)', 'url': SCHEDULE_URL, 'license': LICENSE_NOTE, 'source_updated': schedule_updated, 'ingested_at': model.iso(now), 'data_cutoff': model.iso(data_cutoff)}, 'injuries': {'name': 'nflverse injury reports', 'available': injuries['available'], 'source_updated': injuries.get('source_updated'), 'note': 'Official NFL injury report as compiled by nflverse; can lag team announcements.'}, 'weather': {'name': 'U.S. National Weather Service (api.weather.gov)', 'license': 'US government, public domain', 'note': 'Checked once per game, within 3 hours of kickoff. Display only; not a model input in ' + model.MODEL_VERSION}, 'news': {'name': 'ESPN, Yahoo Sports and GDELT (headlines and links)', 'outlets': team_news['status'], 'available': team_news['available'], 'fetched_at': team_news.get('fetched_at'), 'games_checked': len(team_news['checked_at']), 'games_total': len(upcoming), 'attribution': news.GDELT_ATTRIBUTION, 'note': 'Football-relevant headlines from the last 72 hours, linked to the original outlet. Betting, fantasy, gossip, personal-life and unproven legal stories are excluded. News never changes a win probability. QB news newer than the depth chart can lower confidence.'}, 'player_stats': {'name': 'nflverse weekly player stats', 'available': bool(players), 'through_week': stats_through or None, 'season': stats_season, 'prior_season': bool(stats_season and stats_season != season), 'source_updated': ctx['updated'].get('player_week'), 'note': 'Regular-season totals; shown for context.'}, 'snap_counts': {'name': 'nflverse snap counts and player directory', 'available': snaps['available'], 'source_updated': snaps['source_updated'], 'note': 'Used for average age, time played and missing regulars.'}, 'team_stats': {'name': 'nflverse weekly team stats (EPA)', 'available': bool(ctx['team_week']), 'source_updated': ctx['updated'].get('team_week')}, 'rosters': {'name': 'nflverse weekly rosters', 'available': rost['available'], 'week': rost.get('week'), 'compared_with_week': rost.get('prev_week'), 'source_updated': rost.get('source_updated'), 'note': 'Every roster move between the two latest weekly rosters; game-day inactives excluded.'}, 'depth_chart': {'name': 'nflverse depth charts', 'available': bool(ctx['depth']), 'source_updated': ctx['updated'].get('depth'), 'used_for_model': depth_usable, 'note': f"Projected QB1 (used only if under 24 h old); if other QBs started any of the team's last {model.QB_LOOKBACK} games, the projected QB gets the evidence-based adjustment."}}, 'upcoming': out_games, 'standings': model.standings(games, season, eng.ratings), 'teams': team_pages(games, season, out_games, players, team_tot, ctx, eng, rost, key_reason), 'live_record': {'label': 'Live: official picks locked before kickoff', 'overall': model.score(all_live), 'by_week': [{'season': s, 'week': w, **model.score(r)} for (s, w), r in sorted(by_week.items())], 'by_model': {v: model.score(r) for v, r in by_model.items()}, 'recent': list(reversed(graded))[:40], 'opening': model.score(opening_recs), 'by_confidence': {k: model.score(v) for k, v in by_conf.items()}, 'backup_qb': {k: model.score(backup_recs[v]) for k, v in (('yes', True), ('no', False), ('unknown', None))}, 'uncertain': {k: model.score(uncertain_recs[v]) for k, v in (('yes', True), ('no', False), ('not_recorded', None))}, 'by_season': {str(k): model.score(v) for k, v in sorted(by_season.items())}, 'score_error': {**model.score_error(err_rows), 'note': 'Only picks stored with a projected score (elo-1.3 onward) are counted.'}, 'excluded': 'Games without a final score, and any pick not stored before kickoff, are not graded.', 'policy': 'Official record grades the final pick locked 2 hours before kickoff (opening pick where no final exists).'}, 'changes_24h': changes_24h, 'backtest': {'label': 'Backtest: walk-forward simulation, not live predictions', 'note': 'These totals include the clinch penalty when the current model uses it. They leave out missing regulars, hot/cold QBs, age and time played. They also use the older flat 70-Elo QB change. The test below covers only the QB change method. A separate test used 821 games from 2021-2025 with a recent QB change. The new method had a better log loss (0.6310 vs 0.6381), a better Brier score (0.2205 vs 0.2234) and 532 correct picks instead of 519. In the 237 of those games that included a QB with no recent starts, probabilities also improved, but it had 158 correct picks instead of 161.', 'current_season': model.score(bt_season), 'prior_six_seasons': model.score(bt_recent), 'prior_six_seasons_score_error': bt_err}, 'evaluation': evaluation, 'run_records': run_records, 'starter_conflicts': starter_conflicts, 'review': review.summarize(reviewed), 'history': history, 'accuracy': {'season': season, 'overall': model.score(season_recs), 'completed_games': sum(1 for x in season_games if x['status'] == 'final')}, 'season_games': season_games, 'model_history': model_history, 'methodology': {'model': model.MODEL_VERSION, 'features': ['Team Elo rating (all games since 1999, walk-forward)', f'Home-field advantage {model.HOME_FIELD_ELO:.0f} Elo (none at neutral sites)', f'Margin-of-victory weighted updates, K={model.K_FACTOR:.0f}', f'Between-season regression {model.SEASON_REVERSION:.0%} toward average', f"Starting-QB change: if other QBs started any of the team's last {model.QB_LOOKBACK} games, the effect ({model.QB_ELO_MIN:.0f} to +{model.QB_ELO_MAX:.0f} Elo) depends on his share of those starts and how his EPA per dropback this season and last compares with the recent starters. The base penalty is halved for a usual starter. Small samples move toward the league average. If that data is missing, confidence drops and only a QB with no recent starts is adjusted (-{model.QB_CHANGE_ELO:.0f})", f'QB scenarios are weighted only when past start rates for that injury listing have at least {quarterbacks.MIN_RATE_SAMPLE} cases. Otherwise the forecast is conditional', f"Hot/cold team: {model.HOT_TEAM_ELO_PER_POINT:g} Elo per point of recent margin above or below Elo's expectation (last {model.HOT_TEAM_GAMES} games, recent weighted most, capped at ±{model.HOT_TEAM_CAP:.0f} Elo)", f'Expected margin = adjusted Elo difference ÷ {model.POINTS_PER_ELO:.0f}, so it always agrees with the win probability', f"Projected total from each team's points scored and allowed this season, shrunk toward the league average ({model.SCORE_PRIOR_GAMES:.0f} games of prior weight); affects the projected score only, never the pick", *([f'Hot/cold QB: {model.HOT_QB_ELO_PER_ANYA:g} Elo per ANY/A above or below his season average (capped at ±{model.HOT_QB_CAP:.0f})'] if variants.uses('qb_form') else []), *([f'Mathematically clinched playoff place: {model.CLINCHED_ELO:.0f} Elo. Clinched No. 1 seed: another {model.TOP_SEED_ELO:.0f}. These teams did worse than expected. Places won on tiebreakers are not counted'] if variants.uses('clinch') else []), *([f'Missing regulars: {model.MISSING_ELO:.0f} Elo for each full-time non-QB listed Out or Doubtful, scaled by usual snap share. Used only when both teams have a report for this week'] if variants.uses('injuries') else []), *([f'Average age of regulars: {model.AGE_ELO_PER_YEAR:g} Elo per year'] if variants.uses('age') else []), *([f'Time played: {model.WORKLOAD_ELO_PER_SNAP:g} Elo per snap per game'] if variants.uses('workload') else []), 'Confidence label from the win probability (Toss-up <55%, Lean <65%, Solid <75%, Strong 75%+), lowered one step when an input is missing or uncertain (QB status, injury report, depth chart, missing results)'], 'not_used': [*(f'{label}: only tested in comparison models' for key, label in (('qb_form', 'Hot/cold QB'), ('age', 'Average age'), ('workload', 'Time played'), ('clinch', 'Clinched places'), ('injuries', 'Missing regulars')) if not variants.uses(key)), 'Betting odds, point spreads or betting totals of any kind', 'Arrest records: never collected or used', 'Birthplaces, home edge as a stand-in for crowds (there is no attendance data), current playoff position, rest, travel, short weeks, altitude, experience, recent workload, QB age, and Questionable or missed-practice listings: tested, but did not pass', 'Offense/defense EPA and turnovers: shown for context only, because Elo already reflects the results they produced (adding them would double-count)', 'Team context, such as consistency, penalties and lineup changes: shown with low confidence and zero weight. Public data cannot measure unity or morale', 'Weather (shown for context only)', 'Player stats, rest and travel (context only)'], 'pick_policy': "One pick per game, locked when first made. If the model's view later moves 3+ points (for example after a QB change), the page shows the current view beside the locked pick; only the locked pick is graded.", 'fair_odds': "Fair odds on the page are the locked pick's probability converted to odds (American = -100p/(1-p) for favorites, +100(1-p)/p for underdogs; decimal = 1/p). No bookmaker margin; not bookmaker lines; never a model input."}}
    problems = validate(payload)
    if problems:
        raise model.SchemaError('payload failed validation: ' + '; '.join(problems[:5]))
    payload['freshness'] = timeline.freshness(payload['sources'], now, in_season)
    stale = [k for k, v in payload['freshness'].items() if v['stale']]
    if stale:
        payload['notices'].append('Older than allowed: ' + ', '.join((s.replace('_', ' ') for s in stale)) + '. Shown with its age; the page never presents it as current.')
        payload['status'] = 'degraded'
    payload['qa'] = qa.run(payload, games, now, rost, injuries, stored, in_season)
    if payload['qa']['failures']:
        payload['status'] = 'degraded'
    return (payload, stats)

def handler(event, lambda_context):
    ua = os.environ.get('USER_AGENT', 'BeFierceNFLPredictor/2.0')
    store = DynamoStore(os.environ['TABLE_NAME'])
    owner = getattr(lambda_context, 'aws_request_id', 'local')
    if not store.acquire_lock(owner):
        LOG.info('another refresh is running; exiting')
        return {'status': 'skipped', 'reason': 'locked'}
    try:
        body, headers = http_get(SCHEDULE_URL, ua)
        games = model.parse_games(body.decode('utf-8-sig'))
        if len(games) < 5000:
            raise model.SchemaError(f'schedule feed unexpectedly small ({len(games)} games)')
        remaining = getattr(lambda_context, 'get_remaining_time_in_millis', lambda: 300000)() / 1000
        payload, stats = build_payload(games, last_modified_iso(headers), store, now_utc(), ua, int(os.environ.get('LOOKAHEAD_DAYS', '8')), news_opts={'deadline': time.monotonic() + max(0, remaining - 120)})
        S3Publisher(os.environ['SITE_BUCKET'], os.environ['DATA_KEY']).publish(json.dumps(payload, separators=(',', ':')).encode('utf-8'))
        result = {'status': payload['status'], 'games': len(payload['upcoming']), **stats}
        if payload['qa']['failures']:
            failed = [c['name'] for c in payload['qa']['checks'] if c['status'] == 'FAIL']
            LOG.warning('QA_FAILED count=%d checks=%s', len(failed), ' | '.join(failed))
        if payload['status'] == 'degraded':
            down = [k for k, v in payload['sources'].items() if v.get('available') is False]
            LOG.warning('SOURCE_DEGRADED sources=%s notices=%s', ','.join(down) or '-', ' | '.join(payload['notices']))
        LOG.info('refresh complete %s', json.dumps(result))
        return result
    finally:
        store.release_lock(owner)
