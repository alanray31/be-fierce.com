'use strict';
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const when = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown');
  const pct = (p) => (p == null ? '—' : `${(p * 100).toFixed(1)}%`);
  const USE = {
    schedule: 'Schedule, final scores, rest days (the model is built on results)',
    injuries: 'Official game designations and practice participation; QB availability',
    weather: 'Pregame forecast, checked once per game (shown, not weighted)',
    news: 'Headlines for the "What changed" panel (context only)',
    player_stats: 'Season stats and key-player usage (context)',
    team_stats: 'EPA per play and turnovers (context)',
    rosters: 'Roster moves between weeks',
    depth_chart: 'Projected starting QB (model input when under 24 h old)',
  };
  function render(d) {
    const box = $('freshness');
    const h = (Date.now() - new Date(d.generated_at).getTime()) / 36e5;
    box.className = `freshness ${h > 3 ? 'stale' : d.status === 'ok' ? 'ok' : 'stale'}`;
    $('freshness-text').textContent = h > 3 ? `Data file is ${Math.round(h)} h old. The refresh may be failing.` : `Data file updated ${when(d.generated_at)}`;
    $('mv').textContent = d.model_version; $('model-version').textContent = d.model_version;
    const m = d.methodology || {};
    $('features').innerHTML = (m.features || []).map((f) => `<li>${esc(f)}</li>`).join('');
    $('not-used').innerHTML = (m.not_used || []).map((f) => `<li>${esc(f)}</li>`).join('');
    $('policy').innerHTML = [m.pick_policy, m.fair_odds].filter(Boolean).map((f) => `<li>${esc(f)}</li>`).join('');
    if (Array.isArray(d.model_history)) {
      $('model-history').innerHTML = d.model_history.slice().reverse().map((x) => `<li><b>${esc(x.version)}</b>${x.version === d.model_version ? ' (current)' : ''}: ${x.first_pick_at ? `first stored pick ${esc(when(x.first_pick_at))}` : 'no stored picks'}. ${esc(x.summary)}</li>`).join('');
      $('history-wrap').hidden = false;
    }
    const f = d.freshness || {};
    $('src-table').innerHTML = Object.entries(d.sources || {}).map(([k, s]) => {
      const fr = f[k];
      const upd = s.source_updated || s.fetched_at || s.ingested_at;
      const state = s.available === false ? '<span class="bad-text">Unavailable this refresh</span>'
        : fr && fr.stale ? `<span class="warn-text">Stale</span> · ${esc(when(upd))}` : esc(upd ? when(upd) : (s.note ? 'see note' : '—'));
      return `<tr><td>${esc(s.name || k)}${s.note ? `<div class="stamp">${esc(s.note)}</div>` : ''}</td><td>${esc(USE[k] || '')}</td><td>${state}</td></tr>`;
    }).join('');
    const o = (d.live_record || {}).overall;
    if (o) $('record-summary').textContent = o.games ? `Live record right now: ${o.correct}-${o.incorrect}${o.ties ? `-${o.ties}` : ''} on ${o.games} graded picks (${pct(o.accuracy)}), Brier ${o.brier}.` : 'No graded picks yet.';
  }
  fetch('/nfl/data.json', { cache: 'no-cache' }).then((r) => { if (!r.ok) throw new Error(`HTTP ${r.status}`); return r.json(); })
    .then(render).catch(() => {
      $('freshness').className = 'freshness error';
      $('freshness-text').textContent = 'The data file could not be loaded, so live source times are unavailable.';
    });
})();
