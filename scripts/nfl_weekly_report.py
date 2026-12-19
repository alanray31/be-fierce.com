#!/usr/bin/env python3
"""Write the weekly NFL predictor report from a published data.json.

  python3 scripts/nfl_weekly_report.py DATA_JSON [--out reports/nfl/weekly] [--season 2026] [--week 15] [--type REG]

Reads only the published file, so it needs no AWS access. Without --week it reports every week whose
games are all final. Every number comes from game-level records in `season_games`:

- A pick counts only if it was saved before kickoff (data.json already leaves late picks out).
- A final game with no eligible pick is MISSING_PREGAME_PREDICTION. It is counted under coverage and
  never as a wrong pick.
- Ties are neither right nor wrong. They count in Brier score and log loss with an outcome of 0.5.
- Margins are home minus away. Bias is projected margin minus actual margin.

Running it again with the same data changes nothing. If a corrected score changes a finished week's
numbers, the earlier report is kept and a new revision (`-r2`, `-r3`, ...) is written beside it.
"""
from __future__ import annotations
import argparse
import hashlib
import json
import sys
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / 'backend/nfl-predictor'))
import model  # noqa: E402

MISSING = 'MISSING_PREGAME_PREDICTION'
ROLLING_WEEKS = 4
TOP_MISSES = 5


def outcome(g: dict) -> float:
    return 1.0 if g['home_score'] > g['away_score'] else 0.0 if g['home_score'] < g['away_score'] else 0.5


def metrics(games: list[dict]) -> dict:
    """Metrics for a set of season_games entries. Only final games are used."""
    final = [g for g in games if g['status'] == 'final']
    graded = [g for g in final if g.get('pick')]
    missing = [g['game_id'] for g in final if not g.get('pick')]
    recs = [{'p_home': g['pick']['home_win_probability'], 'outcome': outcome(g)} for g in graded]
    s = model.score(recs)
    err = model.score_error([{'proj': g['pick'].get('projected_score'), 'game': g} for g in graded])
    exact = sum(1 for g in graded if (ps := g['pick'].get('projected_score'))
                and round(ps['home']) == g['home_score'] and round(ps['away']) == g['away_score'])
    return {'games_final': len(final), 'graded': len(graded), 'missing_predictions': len(missing), 'missing_ids': missing,
            'coverage': round(len(graded) / len(final), 4) if final else None,
            'correct': s['correct'], 'incorrect': s['incorrect'], 'ties': s['ties'], 'accuracy': s['accuracy'],
            'accuracy_range': s['accuracy_range'], 'brier': s['brier'], 'log_loss': s['log_loss'],
            'calibration_error': s.get('calibration_error'), 'calibration': s['calibration'],
            'margin_mae': err['margin_mae'], 'margin_rmse': err.get('margin_rmse'), 'margin_bias': err.get('margin_bias'),
            'total_mae': err['total_mae'], 'home_mae': err.get('home_mae'), 'away_mae': err.get('away_mae'),
            'score_games': err['games'], 'exact_scores': exact}


def misses(games: list[dict]) -> list[dict]:
    rows = []
    for g in games:
        p = g.get('pick')
        if g['status'] != 'final' or not p or not p.get('projected_score'):
            continue
        ps = p['projected_score']
        pm, am = ps['home'] - ps['away'], g['home_score'] - g['away_score']
        rows.append({'game_id': g['game_id'], 'matchup': f"{g['away_team']} @ {g['home_team']}",
                     'projected': f"{g['away_team']} {ps['away']:.0f} - {g['home_team']} {ps['home']:.0f}",
                     'actual': f"{g['away_team']} {g['away_score']} - {g['home_team']} {g['home_score']}",
                     'margin_error': round(pm - am, 1), 'win_probability': p['win_probability'],
                     'correct': (g.get('grade') or {}).get('correct')})
    return sorted(rows, key=lambda r: -abs(r['margin_error']))[:TOP_MISSES]


def weeks(data: dict, game_type: str) -> dict:
    out: dict[int, list] = {}
    for g in data.get('season_games', []):
        if g.get('game_type', 'REG') == game_type or (game_type == 'POST' and g.get('game_type') != 'REG'):
            out.setdefault(g['week'], []).append(g)
    return dict(sorted(out.items()))


def complete(games: list[dict]) -> bool:
    """A week is complete only when every game in it is final, not when a given day passes."""
    return bool(games) and all(g['status'] == 'final' for g in games)


def recommendation(data: dict) -> str:
    ev = data.get('evaluation') or {}
    live = [m for m in ev.get('live', []) if not m.get('active')]
    if not live:
        return 'No challenger models are being scored. Keep the current model.'
    ready = [m['model'] for m in live if m.get('status') == 'review']
    if ready:
        return (f"Live results favor {', '.join(ready)}. That is not enough on its own: run the full test in "
                'MODEL_LOG.md before any change. The current model stays until a person approves.')
    collecting = [m for m in live if m.get('status') == 'collecting']
    if collecting:
        n = max(m['games'] for m in collecting)
        return f"Keep {ev.get('active')}. Challengers have {n} of {ev.get('min_games', 200)} live games needed for a fair comparison."
    return f"Keep {ev.get('active')}. No challenger beat it on live games."


def fmt(v, pct=False, nd=3):
    if v is None:
        return 'n/a'
    return f'{v:.1%}' if pct else f'{v:.{nd}f}' if isinstance(v, float) else str(v)


def build(data: dict, season: int, week: int, game_type: str) -> dict:
    wk = weeks(data, game_type)
    this = wk.get(week, [])
    done = [w for w, gs in wk.items() if complete(gs) and w <= week]
    prev = max((w for w in done if w < week), default=None)
    rolling = [w for w in done if w < week][-ROLLING_WEEKS:]
    to_date = [g for w, gs in wk.items() if w <= week for g in gs]
    ev = data.get('evaluation') or {}
    report = {
        'title': 'BE-FIERCE NFL INTELLIGENCE REPORT', 'season': season, 'game_type': game_type, 'week': week,
        'official': complete(this), 'production_model': ev.get('active') or data.get('model_version'),
        'data_generated_at': data.get('generated_at'), 'data_status': data.get('status'),
        'week_metrics': metrics(this), 'season_to_date': metrics(to_date),
        'previous_week': {'week': prev, **metrics(wk[prev])} if prev else None,
        'rolling_baseline': {'weeks': rolling, **metrics([g for w in rolling for g in wk[w]])} if rolling else None,
        'largest_misses': misses(this),
        'confidence_buckets': (data.get('live_record') or {}).get('by_confidence'),
        'challengers': ev.get('live', []), 'weak_spots': [p for p in ev.get('patterns', []) if p.get('status') == 'investigate'],
        'data_quality': {'notices': data.get('notices', []), 'run_record_failures': len(((data.get('run_records') or {}).get('failed')) or [])},
        'recommendation': recommendation(data),
    }
    report['metrics_sha256'] = hashlib.sha256(json.dumps(
        {k: report[k] for k in ('week_metrics', 'season_to_date', 'largest_misses')}, sort_keys=True).encode()).hexdigest()
    return report


def markdown(r: dict) -> str:
    w, s = r['week_metrics'], r['season_to_date']
    p = r['previous_week']
    lines = [f"# {r['title']}", '',
             f"**{r['season']} {r['game_type']} week {r['week']}**" + ('' if r['official'] else ' — PROVISIONAL: not every game is final'),
             f"Report written {r['generated_at']} from data generated {r['data_generated_at']} (status: {r['data_status']}).",
             f"Production model: `{r['production_model']}`", '',
             '| Measure | This week | Previous week | Season to date |', '|---|---|---|---|']
    def row(label, key, **k):
        lines.append(f"| {label} | {fmt(w[key], **k)} | {fmt(p[key], **k) if p else 'n/a'} | {fmt(s[key], **k)} |")
    row('Games final', 'games_final'); row('Graded picks', 'graded'); row('Missing pregame picks', 'missing_predictions')
    row('Coverage', 'coverage', pct=True); row('Correct', 'correct'); row('Incorrect', 'incorrect'); row('Ties', 'ties')
    row('Accuracy', 'accuracy', pct=True); row('Brier score (lower is better)', 'brier', nd=4)
    row('Log loss (lower is better)', 'log_loss', nd=4); row('Calibration error', 'calibration_error', nd=4)
    row('Margin MAE (pts)', 'margin_mae', nd=1); row('Margin RMSE (pts)', 'margin_rmse', nd=1)
    row('Margin bias (pts, + = home overrated)', 'margin_bias', nd=1); row('Total points MAE', 'total_mae', nd=1)
    if s['accuracy_range']:
        lines += ['', f"Season accuracy 95% range: {s['accuracy_range'][0]:.1%} to {s['accuracy_range'][1]:.1%} over {s['correct'] + s['incorrect']} decided games."]
    if r['rolling_baseline']:
        b = r['rolling_baseline']
        lines.append(f"Rolling baseline (weeks {', '.join(map(str, b['weeks']))}): accuracy {fmt(b['accuracy'], pct=True)}, Brier {fmt(b['brier'], nd=4)}, margin MAE {fmt(b['margin_mae'], nd=1)}.")
    if w['missing_ids']:
        lines += ['', f"{MISSING}: {', '.join(w['missing_ids'])}. These are not counted as wrong picks."]
    lines += ['', '## Largest misses', '', '| Game | Projected | Actual | Margin error | Pick right? |', '|---|---|---|---|---|']
    lines += [f"| {m['matchup']} | {m['projected']} | {m['actual']} | {m['margin_error']:+.1f} | {'tie' if m['correct'] is None else 'yes' if m['correct'] else 'no'} |" for m in r['largest_misses']] or ['| none | | | | |']
    lines += ['', '## Champion and challengers (live, same games)', '']
    for c in r['challengers']:
        cmp = c.get('comparison') or {}
        lines.append(f"- `{c['model']}`{' (active)' if c.get('active') else ''}: {c['games']} games" +
                     (f", log-loss gain {cmp.get('log_loss_gain')} (95% range {cmp.get('range')}), status {c.get('status')}" if cmp else ''))
    lines += ['', '## Weak spots flagged', '']
    lines += [f"- {p['group']}: {p['misses']} misses vs {p['expected_misses']} expected in {p['games']} games (possible cause: {p['possible_cause']}; not proven)" for p in r['weak_spots']] or ['- None reached the flag threshold.']
    dq = r['data_quality']
    lines += ['', '## Data quality', '', f"- Notices: {len(dq['notices'])}", f"- Run records that failed to save: {dq['run_record_failures']}",
              '', '## Recommendation', '', r['recommendation'], '',
              'Percentages are from game-level records, not averages of weekly figures. No result here changes the model automatically.']
    return '\n'.join(lines) + '\n'


def write(report: dict, out: Path) -> Path | None:
    """Write the report unless an identical one exists. A changed finished week gets a new revision."""
    out.mkdir(parents=True, exist_ok=True)
    stem = f"{report['season']}-{report['game_type'].lower()}-week{report['week']:02d}"
    existing = sorted(out.glob(stem + '*.json'))
    for f in existing:
        if json.loads(f.read_text()).get('metrics_sha256') == report['metrics_sha256']:
            return None
    name = stem if not existing else f'{stem}-r{len(existing) + 1}'
    report['revision'] = len(existing) + 1
    (out / f'{name}.json').write_text(json.dumps(report, indent=2) + '\n')
    (out / f'{name}.md').write_text(markdown(report))
    return out / f'{name}.json'


def main(argv=None) -> int:
    ap = argparse.ArgumentParser(description=__doc__.split('\n')[0])
    ap.add_argument('data'); ap.add_argument('--out', default=str(ROOT / 'reports/nfl/weekly'))
    ap.add_argument('--season', type=int); ap.add_argument('--week', type=int); ap.add_argument('--type', default='REG', choices=['REG', 'POST'])
    a = ap.parse_args(argv)
    data = json.loads(Path(a.data).read_text())
    season = a.season or data['season']
    wk = weeks(data, a.type)
    targets = [a.week] if a.week else [w for w, gs in wk.items() if complete(gs)]
    if not targets:
        print('No completed weeks found; nothing written.')
        return 0
    now = datetime.now(timezone.utc).strftime('%Y-%m-%dT%H:%M:%SZ')
    for w in targets:
        r = build(data, season, w, a.type)
        r['generated_at'] = now
        path = write(r, Path(a.out))
        print(f'week {w}: ' + (f'wrote {path}' if path else 'unchanged'))
    return 0


if __name__ == '__main__':
    sys.exit(main())
