"""Tamper evidence for saved picks.

Each new pick gets an `integrity` field: the SHA-256 of the pick's canonical JSON, without that field.
DynamoDB's conditional write already stops a pick from being replaced; the checksum lets anyone check
later that a stored pick was not edited by hand. Picks saved before this field existed have no checksum
and are reported as `unsealed`, never as failures.
"""
from __future__ import annotations
import hashlib
import json

FIELD = 'integrity'
ALGORITHM = 'sha256-canonical-json-v1'


def _norm(value):
    # DynamoDB stores numbers as Decimal, so 22.0 comes back as 22. Treat both as the same number.
    if isinstance(value, float) and value.is_integer():
        return int(value)
    if isinstance(value, dict):
        return {k: _norm(v) for k, v in value.items()}
    if isinstance(value, list):
        return [_norm(v) for v in value]
    return value


def digest(item: dict) -> str:
    body = {k: v for k, v in item.items() if k != FIELD}
    text = json.dumps(_norm(json.loads(json.dumps(body))), sort_keys=True, separators=(',', ':'), ensure_ascii=True)
    return hashlib.sha256(text.encode()).hexdigest()


def seal(item: dict) -> dict:
    """Return a copy of the pick with its checksum."""
    return {**item, FIELD: {'algorithm': ALGORITHM, 'sha256': digest(item)}}


def verify(item: dict) -> str:
    """'ok', 'unsealed' (saved before checksums existed) or 'mismatch'."""
    seal_ = item.get(FIELD)
    if not seal_:
        return 'unsealed'
    if seal_.get('algorithm') != ALGORITHM:
        return 'mismatch'
    return 'ok' if seal_.get('sha256') == digest(item) else 'mismatch'


def summary(items: list[dict]) -> dict:
    out = {'ok': 0, 'unsealed': 0, 'mismatch': 0, 'mismatched_ids': []}
    for it in items:
        r = verify(it)
        out[r] += 1
        if r == 'mismatch':
            out['mismatched_ids'].append(f"{it.get('game_id')}/{it.get('model_version')}")
    return out
