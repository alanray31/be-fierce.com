"""Save the inputs and forecast from every run before kickoff. Existing entries never change."""
from __future__ import annotations
import base64
import json
import logging
import zlib
from datetime import timedelta
import model

LOG = logging.getLogger()
# The Lambda stops after 5 minutes, so anything saved this early is saved before kickoff.
MARGIN = timedelta(minutes=6)


def key(game_id: str) -> str:
    return f'__runs__#{game_id}'


def pack(value: dict) -> dict:
    return {'z': base64.b64encode(zlib.compress(json.dumps(value, separators=(',', ':')).encode(), 9)).decode()}


def unpack(value: dict | None) -> dict:
    return json.loads(zlib.decompress(base64.b64decode(value['z']))) if value else {'states': [], 'sources': [], 'runs': []}


def open_for(kickoff, now) -> bool:
    return kickoff - now >= MARGIN


def _index(items: list, value) -> int:
    if value not in items:
        items.append(value)
    return items.index(value)


def save(store, game_id: str, kickoff, now, state: dict, sources: dict) -> bool | None:
    """Add one run. Return None if it is too close to kickoff, or False if the run could not be saved."""
    if not open_for(kickoff, now):
        return None
    get_meta, put_meta = (getattr(store, 'get_meta', None), getattr(store, 'put_meta', None))
    if not (get_meta and put_meta):
        return False
    try:
        # A failed read stops the save, so a partial log never replaces the full one.
        log = unpack(get_meta(key(game_id)))
        stamp = model.iso(now)
        if any(r[0] >= stamp for r in log['runs']):
            return True
        # Each run has its own entry. Repeated inputs are stored once.
        state, sources = json.loads(json.dumps(state)), json.loads(json.dumps(sources))
        log['runs'].append([stamp, _index(log['states'], state), _index(log['sources'], sources)])
        put_meta(key(game_id), pack(log))
        return True
    except Exception as e:
        LOG.warning('run record failed for %s: %s', game_id, e)
        return False
