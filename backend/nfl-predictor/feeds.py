"""Publisher RSS feeds, used under each publisher's RSS terms.

Both allow display if the text is unchanged, the publisher is named, each item links to the
full story, and there are no ads in the feed content. Check a publisher's terms before adding it.
  ESPN:  https://www.espn.com/espn/news/story?page=rssinfo
  Yahoo: https://legal.yahoo.com/us/en/yahoo/terms/otos/index.html (section 2.15)
"""
from __future__ import annotations
import html
import logging
import xml.etree.ElementTree as ET
from datetime import datetime, timedelta, timezone
from email.utils import parsedate_to_datetime
from urllib.parse import urlsplit
import model
import news

LOG = logging.getLogger()
CACHE_KEY = '__feeds__'
KEEP_HOURS = 72
STALE_HOURS = 24
MAX_BYTES = 3000000
PER_GAME = 10
PER_OUTLET = 3
FEEDS = (
    {'name': 'ESPN', 'url': 'https://www.espn.com/espn/rss/nfl/news', 'host': 'espn.com', 'home': 'https://www.espn.com/nfl/'},
    {'name': 'Yahoo Sports', 'url': 'https://sports.yahoo.com/nfl/rss.xml', 'host': 'yahoo.com', 'home': 'https://sports.yahoo.com/nfl/'},
)


def _allowed(url: str, host: str) -> bool:
    try:
        parts = urlsplit(url)
        name = parts.hostname or ''
    except ValueError:
        return False
    return parts.scheme == 'https' and (name == host or name.endswith('.' + host))


def parse(body: bytes, feed: dict, now: datetime) -> list[dict]:
    """Return football headlines with their text unchanged. Raise an error if the feed is not usable RSS."""
    if b'<!DOCTYPE' in body or b'<!ENTITY' in body:
        raise ValueError('the feed contains a document type or entity')
    entries = ET.fromstring(body).findall('./channel/item')
    if not entries:
        raise ValueError('the feed has no items')
    out, oldest = [], now - timedelta(hours=KEEP_HOURS)
    for e in entries:
        # Some feeds escape characters twice. Unescaping shows the publisher's own text.
        title = html.unescape((e.findtext('title') or '').strip())
        url = (e.findtext('link') or '').strip()
        try:
            seen = parsedate_to_datetime((e.findtext('pubDate') or '').strip())
            seen = seen.replace(tzinfo=seen.tzinfo or timezone.utc).astimezone(timezone.utc)
        except (TypeError, ValueError):
            continue
        kind = news.classify(title)
        teams = news.teams_in_title(title, list(model.TEAM_NAMES))
        if not (kind and teams and _allowed(url, feed['host']) and oldest <= seen <= now + timedelta(minutes=10)):
            continue
        source = (e.findtext('source') or '').strip()
        outlet = f"{source} via {feed['name']}" if source and source != feed['name'] else feed['name']
        factor, model_input = news.factor_for(kind[0], title)
        out.append({'title': title, 'url': url, 'outlet': outlet, 'seen_at': model.iso(min(seen, now)), 'category': kind[0],
                    'label': kind[1], 'local_outlet': False, 'verification': news.verification(feed['host'], title),
                    'factor': factor, 'factor_is_model_input': model_input, 'teams': teams})
    return out


def load(ua: str, fetch, now: datetime, store) -> dict:
    """Read each feed separately, so one failure does not affect the others."""
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    saved = {}
    if get_meta:
        try:
            saved = get_meta(CACHE_KEY) or {}
        except Exception as e:
            LOG.warning('feed cache read failed: %s', e)
    stamp, oldest = model.iso(now), model.iso(now - timedelta(hours=KEEP_HOURS))
    usable = model.iso(now - timedelta(hours=STALE_HOURS))
    keep, status = {}, []
    for feed in FEEDS:
        old, failed = saved.get(feed['name']) or {}, False
        items = {i['url']: i for i in old.get('items', []) if i['seen_at'] >= oldest}
        at = old.get('at')
        try:
            body, _ = fetch(feed['url'], ua, 'application/rss+xml', attempts=2, timeout=15, max_bytes=MAX_BYTES)
            items.update({i['url']: i for i in parse(body, feed, now)})
            at = stamp
        except Exception as e:
            failed = True
            LOG.warning('feed unavailable: %s: %s', feed['name'], e)
        available = bool(at) and at >= usable
        if available:
            keep[feed['name']] = {'at': at, 'items': list(items.values())}
        status.append({'name': feed['name'], 'url': feed['home'], 'available': available, 'failed': failed,
                       'checked_at': at if available else None})
    if put_meta and keep != saved:
        try:
            put_meta(CACHE_KEY, keep)
        except Exception as e:
            LOG.warning('feed cache write failed: %s', e)
    return {'status': status, 'items': [i for f in keep.values() for i in f['items']],
            'checked_at': max((f['at'] for f in keep.values()), default=None)}


def add_to_games(result: dict, upcoming: list[dict], feed: dict) -> dict:
    """Combine feed and GDELT headlines. Report each source's coverage separately."""
    order = {c: i for i, (c, _, _) in enumerate(news.CATEGORIES)}
    gdelt = result['checked_at']
    by_game, checked = {}, {}
    for g in upcoming:
        gid, teams = g['game_id'], {g['away'], g['home']}
        pool = [{**i, 'teams': [t for t in i['teams'] if t in teams]} for i in feed['items'] if teams & set(i['teams'])]
        pool += result['by_game'].get(gid, [])
        pool.sort(key=lambda i: i['seen_at'], reverse=True)
        pool.sort(key=lambda i: order[i['category']])
        picked, titles, outlets = [], set(), {}
        for i in pool:
            title = news._norm_title(i['title'])
            if title in titles or outlets.get(i['outlet'], 0) >= PER_OUTLET:
                continue
            titles.add(title)
            outlets[i['outlet']] = outlets.get(i['outlet'], 0) + 1
            picked.append(i)
        by_game[gid] = picked[:PER_GAME]
        times = [t for t in (gdelt.get(gid), feed['checked_at']) if t]
        if times:
            checked[gid] = max(times)
    gdelt_games = sum(g['game_id'] in gdelt for g in upcoming)
    status = feed['status'] + [{'name': 'GDELT', 'url': news.GDELT_ATTRIBUTION['url'], 'available': bool(gdelt_games) or not upcoming,
                                'failed': gdelt_games < len(upcoming), 'checked_at': min(gdelt.values(), default=None),
                                'games_checked': gdelt_games, 'games_total': len(upcoming)}]
    return {'available': bool(checked) or not upcoming, 'by_game': by_game, 'checked_at': checked,
            'fetched_at': min(checked.values(), default=None), 'status': status}


def qb_alert(team: str, items: list[dict], names: list[str], depth_updated: str | None) -> dict | None:
    """Find QB news newer than the depth chart. It can lower confidence, but never changes a probability."""
    last_names = {n.split()[-1] for n in names if n and len(n.split()[-1]) > 2}
    found = []
    for i in items:
        about_qb = news.QB_WORDS.search(i['title']) or any(news.has_word(i['title'], n) for n in last_names)
        if (i['category'] in ('lineup', 'injury', 'suspension') and i['verification'] in ('official', 'reported')
                and i['teams'] == [team] and about_qb and (not depth_updated or i['seen_at'] > depth_updated)):
            found.append({k: i[k] for k in ('outlet', 'url', 'seen_at')})
    if not found:
        return None
    return {'reports': found, 'outlets': sorted({i['outlet'] for i in found})}
