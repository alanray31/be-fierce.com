"""Compare forecasts fairly. These results never change or replace a model automatically."""
from __future__ import annotations
import math

Z95 = 1.96
ROLLING = 100
MIN_LIVE = 200
MIN_PATTERN = 20
PATTERN_Z = 3.0
MIN_TRAIN_GAIN = 0.001
MAX_ACCURACY_DROP = 0.01


def wilson(correct: int, n: int) -> list[float] | None:
    """95% range for an accuracy. It is wide when there are few games."""
    if not n:
        return None
    p, z2 = correct / n, Z95 ** 2
    mid = (p + z2 / (2 * n)) / (1 + z2 / n)
    half = Z95 * math.sqrt(p * (1 - p) / n + z2 / (4 * n * n)) / (1 + z2 / n)
    return [round(max(0.0, mid - half), 4), round(min(1.0, mid + half), 4)]


def _losses(p: float, o: float) -> tuple[float, float]:
    q = min(1 - 1e-6, max(1e-6, p))
    return (-(o * math.log(q) + (1 - o) * math.log(1 - q)), (p - o) ** 2)


def paired(rows: list[tuple[float, float, float]]) -> dict:
    """Compare (current, candidate, outcome) on the same games. A positive gain favors the candidate."""
    n = len(rows)
    if n < 2:
        return {'games': n, 'log_loss_gain': None, 'range': None, 'brier_gain': None, 'accuracy_change': None}
    pairs = [(_losses(a, o), _losses(b, o)) for a, b, o in rows]
    gains = [a[0] - b[0] for a, b in pairs]
    mean = sum(gains) / n
    se = math.sqrt(sum((g - mean) ** 2 for g in gains) / (n - 1) / n)
    decided = [(a, b, o) for a, b, o in rows if o != 0.5]
    hits = lambda i: sum((r[i] >= 0.5) == (r[2] == 1.0) for r in decided)
    return {'games': n, 'log_loss_gain': round(mean, 5), 'range': [round(mean - Z95 * se, 5), round(mean + Z95 * se, 5)],
            'brier_gain': round(sum(a[1] - b[1] for a, b in pairs) / n, 5),
            'accuracy_change': round((hits(1) - hits(0)) / len(decided), 4) if decided else None}


def gate(train: dict, validation: dict, recent: dict) -> dict:
    """Decide whether a candidate may replace the current model. A person still makes the change."""
    ready = all(x['log_loss_gain'] is not None for x in (train, validation, recent))
    checks = {
        'Training log loss improves by at least 0.001': ready and train['log_loss_gain'] >= MIN_TRAIN_GAIN,
        f'Validation has at least {MIN_LIVE} games': validation['games'] >= MIN_LIVE,
        'The whole 95% range for the validation gain is above zero': ready and validation['range'][0] > 0,
        'Validation Brier score does not get worse': ready and validation['brier_gain'] >= 0,
        'Validation accuracy falls by no more than 1 point': ready and validation['accuracy_change'] is not None
        and validation['accuracy_change'] >= -MAX_ACCURACY_DROP,
        'Recent log loss does not get worse': ready and recent['log_loss_gain'] >= 0,
    }
    return {'passed': all(checks.values()), 'checks': checks}


def live(rows: list[dict], active: str, names) -> list[dict]:
    """Compare models on final picks that saved every model's forecast before kickoff."""
    out = []
    for name in names:
        use = [r for r in rows if active in r['models'] and name in r['models']]
        result = {'model': name, 'active': name == active, 'games': len(use)}
        if name != active:
            result['comparison'] = c = paired([(r['models'][active], r['models'][name], r['outcome']) for r in use])
            # One live sample cannot replace a separate training and validation test.
            better = c['range'] and c['range'][0] > 0 and c['brier_gain'] >= 0 and (c['accuracy_change'] or 0) >= -MAX_ACCURACY_DROP
            result['status'] = 'collecting' if len(use) < MIN_LIVE else 'review' if better else 'keep_current'
        out.append(result)
    return out


def patterns(rows: list[dict]) -> list[dict]:
    """Compare actual and expected misses in each group. Only a large gap in enough games is flagged."""
    groups = (
        ('Backup or changed QB started', lambda r: r['backup_qb'] is True, 'QB changes'),
        ('Wrong QB assumed', lambda r: bool(r['wrong_qb']), 'QB information'),
        ('Pick marked uncertain', lambda r: r['uncertain'] is True, 'Missing or unclear information'),
        ('An injury report was missing or out of date', lambda r: r['old_injuries'] is True, 'Stale injury information'),
        ('QB news was newer than the depth chart', lambda r: r['qb_news'] is True, 'Late QB news'),
        ('Form favored the pick by 10+ Elo', lambda r: (r['form'] or 0) >= 10, 'Too much weight on recent results'),
        ('Picked the home team', lambda r: r['picked_home'], 'Home-field weight'),
        ('Picked the away team', lambda r: not r['picked_home'], 'Home-field weight'),
        ('Win chance of 70% or more', lambda r: r['win_probability'] >= 0.7, 'Overconfidence'),
        ('Win chance under 60%', lambda r: r['win_probability'] < 0.6, 'Close matchups'),
    )
    decided = [r for r in rows if r['correct'] is not None]
    out = []
    for label, match, cause in groups:
        use = [r for r in decided if match(r)]
        n, misses = len(use), sum(not r['correct'] for r in use)
        expected = sum(1 - r['win_probability'] for r in use)
        spread = math.sqrt(sum(r['win_probability'] * (1 - r['win_probability']) for r in use))
        z = (misses - expected) / spread if spread else 0.0
        status = 'too_few' if n < MIN_PATTERN else 'investigate' if z >= PATTERN_Z else 'normal'
        out.append({'group': label, 'possible_cause': cause, 'games': n, 'misses': misses, 'expected_misses': round(expected, 1),
                    'miss_rate_range': wilson(misses, n), 'status': status})
    return out
