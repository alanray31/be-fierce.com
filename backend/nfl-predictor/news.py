from __future__ import annotations
import json
import logging
import re
import time
import urllib.parse
from datetime import datetime, timedelta, timezone
import model
LOG = logging.getLogger()
GDELT_URL = 'https://api.gdeltproject.org/api/v2/doc/doc'
GDELT_ATTRIBUTION = {'name': 'The GDELT Project', 'url': 'https://www.gdeltproject.org/'}
MIN_INTERVAL_S = 15.0
MAX_LIMITED = 2
TIMESPAN = '72h'
PER_GAME = 8
NICKNAMES = {'ARI': ['Cardinals'], 'ATL': ['Falcons'], 'BAL': ['Ravens'], 'BUF': ['Bills'], 'CAR': ['Panthers'], 'CHI': ['Bears'], 'CIN': ['Bengals'], 'CLE': ['Browns'], 'DAL': ['Cowboys'], 'DEN': ['Broncos'], 'DET': ['Lions'], 'GB': ['Packers'], 'HOU': ['Texans'], 'IND': ['Colts'], 'JAX': ['Jaguars', 'Jags'], 'KC': ['Chiefs'], 'LA': ['Rams'], 'LAC': ['Chargers'], 'LV': ['Raiders'], 'MIA': ['Dolphins'], 'MIN': ['Vikings'], 'NE': ['Patriots', 'Pats'], 'NO': ['Saints'], 'NYG': ['Giants'], 'NYJ': ['Jets'], 'PHI': ['Eagles'], 'PIT': ['Steelers'], 'SEA': ['Seahawks'], 'SF': ['49ers', 'Niners'], 'TB': ['Buccaneers', 'Bucs'], 'TEN': ['Titans'], 'WAS': ['Commanders']}
LOCAL_OUTLETS = {'azcentral.com': ['ARI'], 'ajc.com': ['ATL'], 'baltimoresun.com': ['BAL'], 'buffalonews.com': ['BUF'], 'charlotteobserver.com': ['CAR'], 'chicagotribune.com': ['CHI'], 'suntimes.com': ['CHI'], 'cincinnati.com': ['CIN'], 'cleveland.com': ['CLE'], 'dallasnews.com': ['DAL'], 'denverpost.com': ['DEN'], 'freep.com': ['DET'], 'detroitnews.com': ['DET'], 'jsonline.com': ['GB'], 'packersnews.com': ['GB'], 'houstonchronicle.com': ['HOU'], 'indystar.com': ['IND'], 'jacksonville.com': ['JAX'], 'kansascity.com': ['KC'], 'reviewjournal.com': ['LV'], 'latimes.com': ['LA', 'LAC'], 'ocregister.com': ['LA', 'LAC'], 'miamiherald.com': ['MIA'], 'sun-sentinel.com': ['MIA'], 'startribune.com': ['MIN'], 'bostonglobe.com': ['NE'], 'bostonherald.com': ['NE'], 'nola.com': ['NO'], 'nj.com': ['NYG', 'NYJ'], 'newsday.com': ['NYG', 'NYJ'], 'inquirer.com': ['PHI'], 'post-gazette.com': ['PIT'], 'triblive.com': ['PIT'], 'sfchronicle.com': ['SF'], 'mercurynews.com': ['SF'], 'seattletimes.com': ['SEA'], 'tampabay.com': ['TB'], 'tennessean.com': ['TEN'], 'washingtonpost.com': ['WAS']}
BLOCKED_DOMAINS = ('tmz.com', 'pagesix.com', 'dailymail.co.uk', 'thesun.co.uk', 'the-sun.com', 'mirror.co.uk', 'express.co.uk', 'radaronline.com', 'usmagazine.com', 'people.com', 'eonline.com', 'hollywoodlife.com', 'okmagazine.com', 'nickiswift.com', 'thenetline.com', 'sportskeeda.com', 'essentiallysports.com')
CATEGORIES = (('suspension', 'Suspension', '\\bsuspen|\\breinstat|commissioner exempt|\\bbanned\\b'), ('injury', 'Injury', '\\binjur|\\bconcussion|\\bhamstring|\\bankle\\b|\\bknee\\b|\\bACL\\b|\\bIR\\b|injured reserve|\\bout for\\b|\\bruled out\\b|\\bquestionable\\b|\\bdoubtful\\b|\\bactivated\\b|\\bsurgery\\b'), ('roster', 'Roster move', '\\bsign(s|ed|ing)?\\b|\\brelease[sd]?\\b|\\bwaive[sd]?\\b|\\btrade[sd]?\\b|\\bacquire|\\bclaim(s|ed)?\\b|practice squad|\\belevate|\\bcut(s)?\\b|\\bextension\\b|\\bholdout\\b'), ('coaching', 'Coaching', '\\bcoach|\\bcoordinator\\b|\\bfired\\b|\\bhire[sd]?\\b|\\binterim\\b|play-?call'), ('lineup', 'Lineup', '\\bstart(s|er|ing)?\\b|\\bbenched\\b|\\bdepth chart\\b|\\bQB1\\b|\\bdebut\\b|\\breturn(s|ing)?\\b'), ('local', 'Local impact', '\\bstadium\\b|\\bweather\\b|\\bsnow\\b|\\bstorm\\b|\\bblizzard\\b|\\bhurricane\\b|\\bflight\\b|\\btravel\\b|\\bpower outage\\b|\\bfield conditions?\\b|\\bevacuat|\\bwildfire\\b'))
EXCLUDE = re.compile('\\bodds\\b|\\bbet(s|ting|tor)?\\b|sportsbook|\\bparlay|\\bprops?\\b|\\bspread\\b|moneyline|against the spread|\\b(expert|staff|our|best|final|week \\d+) picks\\b|\\bpredictions?\\b|\\bfantasy\\b|\\bDFS\\b|\\bwaiver wire\\b|\\bstart[- ]?sit\\b|\\bsleepers?\\b|girlfriend|boyfriend|\\bwife\\b|\\bhusband\\b|\\bdating\\b|\\bdivorce|\\bwedding|\\bengaged\\b|\\bpregnan|\\bbaby\\b|\\bnet worth\\b|\\bmansion\\b|\\bcelebrit|\\binstagram\\b|\\btiktok\\b|\\bgossip\\b|\\bshirtless\\b|\\barrest|\\bcharged\\b|\\blawsuit\\b|\\bsued\\b|\\bpolice\\b|\\balleg|\\bmugshot\\b|\\bjail\\b', re.IGNORECASE)
COMPILED = [(c, label, re.compile(p, re.IGNORECASE)) for c, label, p in CATEGORIES]
OFFICIAL_DOMAINS = ('nfl.com', 'azcardinals.com', 'atlantafalcons.com', 'baltimoreravens.com', 'buffalobills.com', 'panthers.com', 'chicagobears.com', 'bengals.com', 'clevelandbrowns.com', 'dallascowboys.com', 'denverbroncos.com', 'detroitlions.com', 'packers.com', 'houstontexans.com', 'colts.com', 'jaguars.com', 'chiefs.com', 'therams.com', 'chargers.com', 'raiders.com', 'miamidolphins.com', 'vikings.com', 'patriots.com', 'neworleanssaints.com', 'giants.com', 'newyorkjets.com', 'philadelphiaeagles.com', 'steelers.com', 'seahawks.com', '49ers.com', 'buccaneers.com', 'tennesseetitans.com', 'commanders.com')
UNCONFIRMED = re.compile('^\\s*(sources?|report|reports)\\s*:|\\bper (a )?sources?\\b|\\breportedly\\b|\\brumou?r|\\bspeculat|\\bcould\\b|\\bmight\\b|\\bmay\\b|\\bpossibl|\\bpotential|\\bconsidering\\b|\\bweighing\\b|\\bexpected to\\b|\\blikely\\b|\\bhopeful\\b|\\bopen to\\b|\\bmulling\\b|\\?', re.IGNORECASE)
FACTOR = {'injury': ('Injuries', False), 'suspension': ('Player availability', False), 'roster': ('Roster', False), 'lineup': ('Lineup', False), 'coaching': ('Coaching', False), 'local': ('Weather / travel', False)}
QB_WORDS = re.compile('\\bQB[1-3]?s?\\b|quarterback', re.IGNORECASE)

def _norm_title(t: str) -> str:
    return re.sub('[^a-z0-9 ]', '', t.lower())[:80]

def has_word(title: str, word: str) -> bool:
    return re.search(rf'\b{re.escape(word)}\b', title) is not None

def classify(title: str) -> tuple[str, str] | None:
    if EXCLUDE.search(title):
        return None
    for cat, label, rx in COMPILED:
        if rx.search(title):
            return (cat, label)
    return None

def teams_in_title(title: str, candidates: list[str]) -> list[str]:
    out = []
    for t in candidates:
        if any((re.search(f'\\b{re.escape(n)}\\b', title) for n in NICKNAMES.get(t, []))):
            out.append(t)
    return out

def _domain_blocked(domain: str) -> bool:
    d = domain.lower()
    return any((d == b or d.endswith('.' + b) for b in BLOCKED_DOMAINS))

def _local_for(domain: str) -> list[str]:
    d = domain.lower()
    for k, teams in LOCAL_OUTLETS.items():
        if d == k or d.endswith('.' + k):
            return teams
    return []

def _seen_iso(v: str) -> str | None:
    try:
        return model.iso(datetime.strptime(v, '%Y%m%dT%H%M%SZ').replace(tzinfo=timezone.utc))
    except (TypeError, ValueError):
        return None

def verification(domain: str, title: str) -> str:
    d = domain.lower()
    if any((d == o or d.endswith('.' + o) for o in OFFICIAL_DOMAINS)):
        return 'official'
    if UNCONFIRMED.search(title):
        return 'unconfirmed'
    return 'reported'

def factor_for(category: str, title: str) -> tuple[str, bool]:
    if category in ('injury', 'suspension', 'lineup', 'roster') and QB_WORDS.search(title):
        # News never changes a forecast, so it is never a model input.
        return ('Starting QB', False)
    return FACTOR.get(category, ('Context', False))

def build_query(teams: list[str]) -> str:
    phrases = [f'"{model.TEAM_NAMES[t]}"' for t in teams if t in model.TEAM_NAMES]
    body = phrases[0] if len(phrases) == 1 else '(' + ' OR '.join(phrases) + ')'
    return f'{body} sourcelang:english'

def _rate_limited(e: Exception) -> bool:
    return getattr(e.__cause__, 'code', None) == 429 or 'limit requests' in str(e).lower()

def fetch_group(teams: list[str], ua: str, fetch) -> list[dict]:
    params = {'query': build_query(teams), 'mode': 'artlist', 'format': 'json', 'maxrecords': '100', 'timespan': TIMESPAN, 'sort': 'datedesc'}
    url = GDELT_URL + '?' + urllib.parse.urlencode(params)
    body, _ = fetch(url, ua, 'application/json', attempts=1, timeout=30)
    text = body.decode('utf-8', 'replace').strip()
    if text.startswith('{'):
        return json.loads(text, strict=False).get('articles') or []
    if not text:
        return []
    raise ValueError('unexpected GDELT response: ' + text[:80])

def collect(games: list[dict], ua: str, fetch, now: datetime, deadline: float | None=None, sleep=time.sleep, clock=time.monotonic) -> dict:
    teams_by_game = {g['game_id']: [g['away'], g['home']] for g in games}
    groups, cur = ([], [])
    for g in games:
        cur.extend([g['away'], g['home']])
        if len(cur) >= 4:
            groups.append(cur)
            cur = []
    if cur:
        groups.append(cur)
    raw, failed, limited, last, checked = ([], 0, 0, None, set())
    for grp in groups:
        if limited >= MAX_LIMITED or (deadline is not None and clock() > deadline):
            failed += 1
            continue
        if last is not None:
            wait = MIN_INTERVAL_S - (clock() - last)
            if wait > 0:
                sleep(wait)
        last = clock()
        try:
            raw.extend((grp, a) for a in fetch_group(grp, ua, fetch))
            checked.update(grp)
            limited = 0
        except Exception as e:
            failed += 1
            limited = limited + 1 if _rate_limited(e) else 0
            LOG.warning('news query failed for %s: %s', ','.join(grp), e)
    by_team: dict[str, list] = {}
    seen_urls, seen_titles = (set(), set())
    cutoff = now - timedelta(hours=72)
    for grp, a in raw:
        url, title, domain = (a.get('url') or '', (a.get('title') or '').strip(), (a.get('domain') or '').strip())
        if not url.startswith(('http://', 'https://')) or not title or _domain_blocked(domain):
            continue
        key = _norm_title(title)
        if url in seen_urls or key in seen_titles:
            continue
        cls = classify(title)
        teams = teams_in_title(title, grp)
        seen = _seen_iso(a.get('seendate'))
        if not cls or not teams or (not seen) or (seen < model.iso(cutoff)):
            continue
        seen_urls.add(url)
        seen_titles.add(key)
        local = [t for t in _local_for(domain) if t in teams]
        factor, model_input = factor_for(cls[0], title)
        item = {'title': title[:200], 'url': url, 'outlet': domain, 'seen_at': seen, 'category': cls[0], 'label': cls[1], 'local_outlet': bool(local), 'verification': verification(domain, title), 'factor': factor, 'factor_is_model_input': model_input}
        for t in teams:
            by_team.setdefault(t, []).append(item)
    order = {c: i for i, (c, _, _) in enumerate(CATEGORIES)}
    by_game = {}
    for gid, teams in teams_by_game.items():
        if not checked.issuperset(teams):
            continue
        items, urls = ([], set())
        for t in teams:
            for it in by_team.get(t, []):
                if it['url'] not in urls:
                    urls.add(it['url'])
                    items.append({**it, 'teams': teams_in_title(it['title'], teams)})
        items.sort(key=lambda x: x['seen_at'], reverse=True)
        items.sort(key=lambda x: order[x['category']])
        by_game[gid] = items[:PER_GAME]
    return {'available': bool(groups) and failed < len(groups), 'by_game': by_game, 'fetched_at': model.iso(now), 'queries': len(groups), 'failed': failed}
