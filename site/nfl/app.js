'use strict';
(() => {
  const DATA_URL = '/nfl/data.json';
  const STALE_HOURS = 3;   // refresh runs hourly
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  // Fair odds: the model's probability restated as odds, with no bookmaker margin. Computed here only;
  // the data file and the model never contain or use betting odds.
  const american = (p) => (p >= 0.5 ? `−${Math.round((100 * p) / (1 - p))}` : `+${Math.round((100 * (1 - p)) / p)}`);
  const fairOdds = (team, p) => `${team} ${american(p)} (${(1 / p).toFixed(2)})`;
  const pct = (p, d = 0) => (p == null ? '—' : `${(p * 100).toFixed(d)}%`);
  const num = (v, d = 3) => (v == null ? '—' : Number(v).toFixed(d));
  const when = (iso, opts) => (iso ? new Date(iso).toLocaleString(undefined, opts || { dateStyle: 'medium', timeStyle: 'short' }) : 'unknown');
  const ago = (iso) => {
    const h = (Date.now() - new Date(iso).getTime()) / 36e5;
    if (h < 1) return `${Math.max(1, Math.round(h * 60))} min ago`;
    if (h < 48) return `${Math.round(h)} h ago`;
    return `${Math.round(h / 24)} days ago`;
  };

  function freshness(d) {
    const box = $('freshness');
    const hours = (Date.now() - new Date(d.generated_at).getTime()) / 36e5;
    const stale = hours > STALE_HOURS;
    box.className = `freshness ${stale ? 'stale' : d.status === 'ok' ? 'ok' : 'stale'}`;
    $('freshness-text').textContent = stale
      ? `Last updated ${ago(d.generated_at)}: the hourly refresh may be failing. Showing the last verified data.`
      : `Updated ${ago(d.generated_at)} (hourly) · results through ${when(d.sources.schedule.data_cutoff, { dateStyle: 'medium' })}`;
    if (d.qa) {
      const q = d.qa;
      $('freshness-text').textContent += ` · data checks ${q.passed}/${q.passed + q.warnings + q.failures} passed`;
    }
    const notes = [...(d.notices || [])];
    $('notices').hidden = true;
    if (d.qa && d.qa.failures) notes.push(`${d.qa.failures} data check(s) failed this refresh; see "Data checks" below.`);
    if (!d.sources.injuries.available) notes.push('Injury reports are unavailable this refresh.');
    if (d.sources.news && !d.sources.news.available && d.upcoming.length) notes.push('Team news is unavailable this refresh.');
    if (d.sources.player_stats && !d.sources.player_stats.available) notes.push('Player stats are unavailable this refresh.');
    if (notes.length) {
      $('notices').innerHTML = notes.map((n) => `<li>${esc(n)}</li>`).join('');
      $('notices').hidden = false;
    }
  }

  function weatherHtml(w) {
    if (!w.applicable) return `<span class="badge na">Indoors</span>`;
    if (!w.available) return `<span class="badge na">Weather: ${esc(w.reason)}</span>`;
    const parts = [`${esc(w.temperature_f)}°F`, esc(w.summary), w.wind ? `wind ${esc(w.wind)} ${esc(w.wind_direction || '')}` : '', w.precip_chance != null ? `${esc(w.precip_chance)}% precip` : ''].filter(Boolean);
    return `<div><b>Forecast:</b> ${parts.join(' · ')}${w.note ? ` <span class="stamp">(${esc(w.note)})</span>` : ''}<div class="stamp">NWS, issued ${esc(when(w.source_updated))}</div></div>`;
  }

  const DATA_LABEL = { results: 'Results', schedule_feed: 'Schedule feed', injury_report: 'Injury report', depth_chart: 'Depth chart', rosters: 'Rosters' };
  function dataAsOf(p) {
    const a = p.data_as_of;
    if (!a || !Object.keys(a).length) return '';
    const parts = Object.entries(a).filter(([, v]) => v).map(([k, v]) => `${esc(DATA_LABEL[k] || k)} ${esc(when(v, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}`);
    return parts.length ? `<p class="stamp">Data used: ${parts.join(' · ')}</p>` : '';
  }

  function injuryList(team, rep) {
    if (!rep) return `<li>${esc(team)}: none listed</li>`;
    const ps = rep.players.slice(0, 8).map((p) => `${esc(p.name)} (${esc(p.position)}) <b>${esc(p.status)}</b>${p.injury ? ` – ${esc(p.injury)}` : ''}${p.practice ? ` <span class="stamp">· practice: ${esc(p.practice)}</span>` : ''}`);
    const more = rep.players.length > 8 ? ` +${rep.players.length - 8} more` : '';
    return `<li>${esc(team)} (week ${esc(rep.week)} report): ${ps.join('; ')}${more}</li>`;
  }

  const signed = (v, d = 2) => (v == null ? '—' : `${v > 0 ? '+' : ''}${Number(v).toFixed(d)}`);

  function factorChips(g) {
    const c = g.context || {};
    const chips = [];
    for (const s of ['away', 'home']) {
      const q = (c.qb || {})[s];
      if (q && q.change) chips.push(`<span class="chip alert">QB change: ${esc(q.projected)} (${esc(g[s + '_team'])})</span>`);
      else if (q && q.note) chips.push(`<span class="chip warn">${esc(q.note)}</span>`);
      for (const a of ((c.key_absences || {})[s] || []).filter((x) => x.status !== 'Questionable')) {
        chips.push(`<span class="chip alert">${esc(g[s + '_team'])} ${esc(a.status)}: ${esc(a.name)}</span>`);
      }
    }
    for (const s of ['away', 'home']) {
      const ht = ((c.hot || {})[s] || {}).team || {};
      const hq = ((c.hot || {})[s] || {}).qb || {};
      const t = g[s + '_team'];
      if (ht.tag) {
        chips.push(`<span class="chip ${ht.tag}" title="Last ${ht.games} games: ${ht.points > 0 ? '+' : ''}${ht.points} points per game vs. what Elo expected. Adjustment capped at ±25 Elo.">${ht.tag === 'hot' ? '🔥' : '🧊'} ${esc(t)} ${ht.tag} · ${ht.elo > 0 ? '+' : ''}${Math.round(ht.elo)} Elo</span>`);
      }
      if (hq.tag) {
        chips.push(`<span class="chip ${hq.tag}" title="ANY/A in the last 3 starts vs. his season average. ${activeFactors.includes('qb_form') ? 'Counts in this QB\'s effect.' : 'Context only. The current model does not use it.'}">${hq.tag === 'hot' ? '🔥' : '🧊'} ${esc(t)} QB ${esc(hq.name)} ${hq.tag} · ANY/A ${hq.recent} vs ${hq.season}</span>`);
      }
    }
    for (const s of ['away', 'home']) {
      const ms = ((c.roster_moves || {})[s] || []).filter((m) => m.key && ['reserve', 'released', 'left', 'exempt', 'traded'].includes(m.type));
      for (const m of ms.slice(0, 2)) chips.push(`<span class="chip alert">${esc(g[s + '_team'])} ${esc(m.position)} ${esc(m.name)}: ${esc(m.label.charAt(0).toLowerCase() + m.label.slice(1))}</span>`);
    }
    for (const f of c.factors || []) chips.push(`<span class="chip">${esc(f.text)}</span>`);
    return chips.length ? `<div class="chips">${chips.join('')}</div>` : '';
  }

  function teamCol(g, s) {
    const c = g.context || {};
    const team = g[s + '_team'];
    const q = (c.qb || {})[s] || {};
    const f = (c.form || {})[s];
    const L = (c.leaders || {})[s];
    const abs = ((c.key_absences || {})[s] || []);
    const rows = [];
    rows.push(`<h4>${esc(team)}</h4>`);
    if (q.available) {
      rows.push(`<p><b>QB:</b> ${esc(q.projected)}${q.change ? ` <span class="flag">new starter${q.last_start ? `; last start ${esc(q.last_start)}` : ''}</span>` : ''}</p>`);
    }
    const ht = ((c.hot || {})[s] || {}).team;
    if (ht && ht.points != null) {
      rows.push(`<p><b>Vs. expectation:</b> ${ht.points > 0 ? '+' : ''}${ht.points} pts/game, last ${ht.games} → ${ht.elo > 0 ? '+' : ''}${ht.elo} Elo</p>`);
    }
    if (f) {
      rows.push(`<p><b>Last ${f.games}:</b> <span class="form">${[...f.results].map((r) => `<span class="${esc(r)}">${esc(r)}</span>`).join('')}</span> · ${f.points_for_avg}–${f.points_against_avg} avg</p>`);
      rows.push(`<p class="stamp">EPA/play: off ${signed(f.off_epa_per_play)} · def ${signed(f.def_epa_per_play)} allowed · TO margin ${signed(f.turnover_margin_season, 0)}</p>`);
    }
    if (L) {
      const lines = [];
      if (L.passer) lines.push(`${esc(L.passer.name)}: ${esc(L.passer.line)}`);
      for (const r of L.rushers || []) lines.push(`${esc(r.name)}: ${esc(r.line)}`);
      for (const r of L.receivers || []) lines.push(`${esc(r.name)}: ${esc(r.line)}${r.target_share != null ? ` (${pct(r.target_share)} tgt)` : ''}`);
      for (const r of L.pass_rusher || []) lines.push(`${esc(r.name)}: ${esc(r.line)}`);
      rows.push(`<ul class="leaders">${lines.map((x) => `<li>${x}</li>`).join('')}</ul>`);
    }
    const moves = (c.roster_moves || {})[s];
    if (moves && moves.length) {
      const key = moves.filter((m) => m.key);
      const rest = moves.length - key.length;
      const counts = {};
      for (const m of moves.filter((x) => !x.key)) counts[m.label] = (counts[m.label] || 0) + 1;
      const summary = Object.entries(counts).map(([k, v]) => `${v} ${esc(k.charAt(0).toLowerCase() + k.slice(1))}`).join(' · ');
      rows.push(`<p><b>Roster moves (week ${esc(c.roster_week)}):</b></p>` +
        (key.length ? `<ul class="leaders">${key.slice(0, 6).map((m) => `<li><b>${esc(m.label)}</b>: ${esc(m.name)} (${esc(m.position)})${m.impact ? ` – ${esc(m.impact)}` : ''}</li>`).join('')}</ul>` : '') +
        (rest ? `<p class="stamp">Other moves: ${summary}</p>` : ''));
    }
    if (abs.length) {
      rows.push(`<p><b>Key players on injury report:</b></p><ul class="leaders">${abs.map((a) => `<li><b>${esc(a.status)}</b> ${esc(a.name)} (${esc(a.position)}${a.injury ? `, ${esc(a.injury)}` : ''}) – ${esc(a.impact)}</li>`).join('')}</ul>`);
    }
    return `<div class="tcol">${rows.join('')}</div>`;
  }

  function matchupDetails(g, d) {
    if (!g.context || (!g.context.leaders && !g.context.form)) return '';
    const ps = d.sources.player_stats;
    return `<details><summary>Matchup details</summary><div class="tcols">${teamCol(g, 'away')}${teamCol(g, 'home')}</div>
      <p class="stamp">${ps.prior_season ? `Last season's (${esc(ps.season)}) stats: this season's are not published yet.` : `Season stats through week ${esc(ps.through_week || '?')}`} (nflverse). EPA = expected points added; higher offense and lower defense are better. Of these, only a QB change and the team's form vs. expectation affect the pick; QB hot/cold is shown, not weighted.</p></details>`;
  }

  function newsPanel(g, d) {
    const n = g.news;
    if (!n) return '';
    const src = d.sources.news || {};
    if (!n.items.length) {
      return `<span class="badge na">${n.fetched_at ? `No team news found (checked ${esc(ago(n.fetched_at))})` : 'News not checked in the last 24 h'}</span>`;
    }
    const safeUrl = (u) => (/^https?:\/\//i.test(u) ? u : '#');
    const rows = n.items.map((it) => `<li><span class="ncat ${esc(it.category)}">${esc(it.label)}</span>
      <a href="${esc(safeUrl(it.url))}" target="_blank" rel="noopener noreferrer nofollow">${esc(it.title)}</a>
      <span class="stamp">${it.verification === 'unconfirmed' ? '<b>Unconfirmed</b> · ' : ''}${esc(it.outlet)}${it.local_outlet ? ' · local' : ''} · ${esc(ago(it.seen_at))}</span></li>`).join('');
    const via = (src.outlets || [{ name: 'The GDELT Project', url: 'https://www.gdeltproject.org/' }]).map((o) => `<a href="${esc(safeUrl(o.url))}" target="_blank" rel="noopener">${esc(o.name)}</a>`).join(', ');
    return `<details><summary>Team news (${n.items.length})</summary><ul class="news">${rows}</ul>
      <p class="stamp">Headlines from ${via}, last 72 h, exactly as published, linked to each outlet; checked ${esc(ago(n.fetched_at))}. Football-relevant only; context, not a model input.</p></details>`;
  }

  // ---- pick lifecycle: opening (locked early) -> current view (hourly) -> final (locked 2 h before kickoff)
  function headline(g) {
    if (g.final) return { kind: 'final', p: g.final };
    if (g.current) return { kind: 'current', p: g.current };
    if (g.prediction) return { kind: 'opening', p: g.prediction };
    return null;
  }
  const until = (iso) => {
    const m = Math.round((new Date(iso).getTime() - Date.now()) / 60000);
    if (m <= 0) return 'now';
    if (m < 60) return `${m} min`;
    const h = Math.floor(m / 60);
    return h < 48 ? `${h} h ${m % 60} min` : `${Math.floor(h / 24)} days`;
  };

  function sparkline(g) {
    const pts = (g.trail || []).map(([t, p]) => [new Date(t).getTime(), p]);
    if (pts.length < 2) return '';
    const W = 260, H = 46, P = 4;
    const t0 = pts[0][0], t1 = pts[pts.length - 1][0] || t0 + 1;
    const ys = pts.map((x) => x[1]);
    const lo = Math.min(0.4, ...ys) - 0.02, hi = Math.max(0.6, ...ys) + 0.02;
    const X = (t) => P + ((t - t0) / Math.max(1, t1 - t0)) * (W - 2 * P);
    const Y = (p) => H - P - ((p - lo) / (hi - lo)) * (H - 2 * P);
    const path = pts.map(([t, p], i) => `${i ? 'L' : 'M'}${X(t).toFixed(1)},${Y(p).toFixed(1)}`).join('');
    const last = pts[pts.length - 1], first = pts[0];
    const delta = Math.round((last[1] - first[1]) * 1000) / 10;
    if (Math.abs(delta) < 0.5 && ys.every((y) => Math.abs(y - first[1]) < 0.005)) {
      return `<p class="stamp spark-flat">Steady since ${esc(when(new Date(first[0]).toISOString(), { month: 'short', day: 'numeric' }))}: no change in the model's view.</p>`;
    }
    return `<div class="spark"><svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(g.home_team)} win probability moved from ${pct(first[1])} to ${pct(last[1])}">
      <line x1="${P}" x2="${W - P}" y1="${Y(0.5)}" y2="${Y(0.5)}" class="mid"/>
      <path d="${path}" class="ln"/><circle cx="${X(last[0])}" cy="${Y(last[1])}" r="3" class="pt"/></svg>
      <span class="stamp">${esc(g.home_team)} win chance since ${esc(when(new Date(first[0]).toISOString(), { month: 'short', day: 'numeric' }))}: ${pct(first[1])} → ${pct(last[1])} (${delta > 0 ? '+' : ''}${delta} pts)</span></div>`;
  }

  const safeUrl = (u) => (/^https?:\/\//i.test(u || '') ? u : null);
  const VERIFY = { official: 'Official', reported: 'Reported', unconfirmed: 'Unconfirmed', calculated: 'Calculated' };

  // Structured "What changed": source, official/reported/unconfirmed, team/player, model factor, time, link.
  function whatChangedPanel(g) {
    const items = g.what_changed;
    if (!Array.isArray(items)) return changesPanel(g);
    if (!items.length) return '<p class="stamp">What changed this week? No supported changes recorded.</p>';
    const recent = items.some((c) => Date.now() - new Date(c.at).getTime() < 864e5);
    const rows = items.slice(0, 8).map((c) => {
      const url = safeUrl(c.url);
      const head = url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(c.text)}</a>` : esc(c.text);
      const who = [c.team, c.player].filter(Boolean).map(esc).join(' · ');
      const sym = c.kind === 'cleared' ? '<span class="sym" aria-label="cleared">−</span>' : c.kind === 'new' ? '<span class="sym" aria-label="new">+</span>' : c.kind === 'forecast' ? '<span class="sym" aria-label="forecast changed">↔</span>' : '';
      return `<li class="wc ${esc(c.kind)}">
        <div class="wc-top"><span class="vf ${esc(c.verification)}">${esc(VERIFY[c.verification] || c.verification)}</span>
          <span class="fx${c.model_input ? ' in' : ''}">${esc(c.factor)}${c.model_input ? ' · model input' : ' · context'}</span>
          ${c.stale ? '<span class="vf stale">From an earlier refresh</span>' : ''}</div>
        <div>${sym}${head}</div>
        <div class="stamp">${who ? `${who} · ` : ''}${esc(c.source)} · <time datetime="${esc(c.at)}">${esc(when(c.at, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}</time> (${esc(ago(c.at))})</div>
        ${c.summary ? `<div class="stamp">${esc(c.summary)}</div>` : ''}</li>`;
    }).join('');
    return `<details class="changes"${recent ? ' open' : ''}><summary>What changed this week? (${items.length})</summary><ul class="wc-list">${rows}</ul>
      <p class="stamp">Official = league injury report, team rosters, team sites or NWS. Reported = news outlet. Unconfirmed = the headline itself hedges. A news item never changes a pick by itself; a QB change counts once the depth chart, injury report or roster shows it.</p></details>`;
  }

  function flagsPanel(g) {
    const fl = (g.flags || []).filter((f) => f.severity !== 'info' || f.type === 'report_pending');
    const wi = g.qb_what_if || [];
    if (!fl.length && !wi.length) return '';
    const sev = { high: 'High', medium: 'Medium', low: 'Low', info: 'Note' };
    return `<div class="flags" role="group" aria-label="Uncertainty flags">
      ${wi.map((w) => `<p class="whatif${w.pick_flips ? ' flips' : ''}"><b>${w.pick_flips ? 'Pick may change:' : 'QB status uncertain:'}</b> ${esc(w.text)}</p>`).join('')}
      <ul>${fl.slice(0, 6).map((f) => `<li class="sev-${esc(f.severity)}"><span class="sev">${esc(sev[f.severity] || f.severity)}</span> ${esc(f.text)}${f.model_input ? ' <span class="stamp">(model input)</span>' : ''}</li>`).join('')}</ul>
      ${fl.length > 6 ? `<p class="stamp">+${fl.length - 6} more in the details below.</p>` : ''}</div>`;
  }

  const stamp = (iso) => (iso ? esc(when(iso, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })) : 'time not available');
  const sourceLine = (source, updated) => `<span class="stamp">${source ? `${esc(source)}, updated ${stamp(updated)}` : 'No source available'}</span>`;
  // Set from the data file, so labels stay correct after a model change or rollback.
  let activeFactors = [];
  const FORECAST = {
    weighted: ['Weighted forecast', 'Combines the QB scenarios using how often past quarterbacks with the same injury listing started.'],
    conditional: ['Conditional forecast', 'A starting QB is not settled, and there is no reliable way to weigh the scenarios. This forecast uses the projected QBs, where known.'],
  };
  const BASIS = { ruled_out: 'Ruled out', projected: 'Projected', assumption: 'Assumption' };

  function forecastNote(g, p) {
    const f = FORECAST[p.forecast_type];
    return f ? `<p class="whatif"><b>${f[0]}.</b> ${f[1]}</p>` : '';
  }

  function qbEvidence(o) {
    const e = o.evidence || {};
    if (!e.available) return `Performance data unavailable: ${esc(e.reason || 'no data')}.`;
    const bits = [`${esc(e.dropbacks)} dropbacks in ${esc(e.seasons.join('–'))}`];
    if (e.epa_per_dropback != null) bits.push(`${signed(e.epa_per_dropback)} EPA per dropback`);
    bits.push(`${esc(e.starts_for_team)} starts and ${esc(e.team_dropbacks)} of these dropbacks with this team`);
    if (e.last_played) bits.push(`last played ${esc(e.last_played.season)} week ${esc(e.last_played.week)}`);
    return `${bits.join(' · ')}.${e.small_sample ? ' <b>Small sample: low confidence.</b>' : ''}`;
  }

  function scenarioPanel(g, d) {
    const qb = (g.context || {}).qb || {};
    const teams = ['away', 'home'].filter((s) => ((qb[s] || {}).options || []).length);
    if (!teams.length) return '';
    const body = teams.map((s) => {
      const q = qb[s], team = g[`${s}_team`];
      const rate = q.start_rate;
      const rows = q.options.map((o) => {
        const p = o.home_win_probability == null ? null : s === 'home' ? o.home_win_probability : 1 - o.home_win_probability;
        const ev = o.evidence || {};
        const effect = `Effect on ${esc(team)}: ${o.elo ? `${signed(o.elo, 0)} Elo${o.form_elo && activeFactors.includes('qb_form') ? `, including ${signed(o.form_elo, 1)} for recent form` : ''}` : 'none'}. He started ${esc(ev.recent_starts)} of the team's last ${esc(ev.recent_games)} games.`;
        return `<li><div class="scn-top"><b>${o.role === 'starter' ? 'Starter plays' : 'Backup starts'}: ${esc(o.player)}</b><span class="vf">${esc(BASIS[o.basis] || o.basis)}</span>
            <span class="scn-p">${p == null ? 'Not projected' : `${esc(team)} ${pct(p)}`}</span></div>
          <p>${esc(o.assumption)}${o.changes_pick ? ` <b>The pick would be ${esc(o.predicted_winner)}.</b>` : ''}</p>
          <p class="stamp">${qbEvidence(o)}${o.basis === 'ruled_out' ? '' : ` ${effect}`}</p>
          <p class="stamp">Game status: ${esc(o.game_status || 'none listed for this week')} · Practice: ${esc(o.practice || 'none listed for this week')}</p>
          ${sourceLine(o.source, o.source_updated)} <span class="stamp">· checked ${stamp(d.generated_at)}</span></li>`;
      }).join('');
      const odds = !rate ? (q.uncertain ? 'No reliable likelihood is available for these scenarios.' : '')
        : `${esc(rate.started)} of ${esc(rate.listed)} QBs with this listing started (2016–2025; they had also started the previous game). ${rate.usable ? 'Used to weigh the scenarios.' : 'Too few cases to weigh the scenarios.'}`;
      return `<h4>${esc(team)}</h4><ul>${rows}</ul>${odds ? `<p class="stamp">${odds}</p>` : ''}`;
    }).join('');
    return `<details class="scn" aria-label="Quarterback scenarios"><summary><h3>QB scenarios</h3><span class="scn-hint">Starter not settled · tap to compare</span></summary>${body}
      <p class="stamp">Each row changes only that team's QB. Fit with the opponent's defense is not estimated.</p></details>`;
  }

  function reasonsPanel(g) {
    if (!Array.isArray(g.reasons)) return '';
    return g.reasons.length ? `<div class="why"><b>Main reasons${g.final ? ' (current view)' : ''}</b><ul>${g.reasons.map((r) => `<li>${esc(r)}</li>`).join('')}</ul></div>` : '';
  }

  function similarPanel(g) {
    const s = g.similar_games;
    if (!s) return '';
    const range = `${pct(s.range[0], 1)}–${pct(s.range[1], 1)}`;
    return `<p class="stamp"><b>Similar past games:</b> ${s.rate == null ? `only ${esc(s.games)} games had a favorite at ${range}, too few to compare.`
      : `favorites at ${range} won ${esc(s.won)} of ${esc(s.games)} (${pct(s.rate)}) in ${esc(s.seasons.join('–'))}.`} This compares win chances, not teams, and uses the older QB penalty.</p>`;
  }

  function factorsPanel(g) {
    if (!Array.isArray(g.factors)) return '';
    const row = (f) => `<li><div><b>${esc(f.name)}</b> <span class="fx${f.model_input ? ' in' : ''}">${f.model_input ? `Model input${f.effect_elo ? `: ${Math.abs(f.effect_elo).toFixed(0)} Elo to ${esc(f.favors)}` : ': no effect'}` : 'Context only'}</span>${f.available ? '' : ' <span class="vf">Unavailable</span>'}</div>
      <div>${esc(f.text)}</div>${sourceLine(f.source, f.source_updated)}</li>`;
    return `<details><summary>Prediction factors (${g.factors.length})</summary><ul class="rows">${g.factors.map(row).join('')}</ul></details>`;
  }

  const REPORT = {
    current: (a) => `Week ${a.report_week} report.`,
    stale: (a) => `Saved copy of the week ${a.report_week} report. The latest check failed.`,
    not_recent: (a) => `Not verified this week. This is the week ${a.report_week} report, so it does not give this week's status.`,
    unknown: () => 'Status unknown: no report found.',
    unavailable: () => 'Injury report unavailable.',
  };
  function availabilityPanel(g) {
    if (!g.availability) return '';
    const team = (s) => {
      const a = g.availability[s];
      const old = a.state === 'not_recent' ? `Week ${a.report_week} ` : '';
      const rows = a.players.map((p) => `<li><b>${esc(p.name)}</b> (${esc(p.position)}${p.age ? `, age ${esc(p.age)}` : ''}${p.snap_share != null ? `, plays ${pct(p.snap_share)} of snaps` : ''}; ${esc(p.impact)})${p.injury ? `: ${esc(p.injury)}` : ''}
        <dl><div><dt>${esc(old)}practice</dt><dd>${esc(p.practice || 'Not listed')}</dd></div>
        <div><dt>${esc(old)}game status</dt><dd>${esc(p.game_status || 'Not listed')}</dd></div>
        <div><dt>Game-day inactive</dt><dd>${p.inactive.value ? `${esc(p.inactive.value)} (confirmed)<br>${sourceLine(p.inactive.source, p.inactive.source_updated)}` : 'Not available'}</dd></div></dl></li>`).join('');
      return `<h4>${esc(g[`${s}_team`])}</h4><p class="stamp">${esc((REPORT[a.state] || REPORT.unknown)(a))}</p>
        ${rows ? `<ul class="rows">${rows}</ul>` : '<p class="stamp">No key players found in this data. This does not mean everyone is healthy.</p>'}
        ${sourceLine(a.source, a.source_updated)} <span class="stamp">· feed retrieved ${stamp(a.checked_at)}</span>`;
    };
    return `<details><summary>Player availability</summary>${team('away')}${team('home')}
      <p class="stamp">Times are for the whole feed, not each player. There is no reliable pregame source for inactives.</p></details>`;
  }

  function teamContextPanel(g) {
    if (!g.team_context) return '';
    const team = (s) => {
      const c = g.team_context[s];
      const facts = c.facts.map((f) => `<li>${esc(f.text)}${f.sample_games ? ` <span class="stamp">(${esc(f.sample_games)} games)</span>` : ''}<br>${sourceLine(f.source, f.source_updated)}</li>`).join('');
      const news = c.reports.map((r) => { const url = safeUrl(r.url); return `<li>${url ? `<a href="${esc(url)}" target="_blank" rel="noopener noreferrer nofollow">${esc(r.text)}</a>` : esc(r.text)}<br><span class="stamp">${esc(r.source)}, found ${stamp(r.date)} · headline only</span></li>`; }).join('');
      return `<h4>${esc(g[`${s}_team`])}</h4>${c.available ? '' : '<p>Team context is unavailable. No adjustment was made.</p>'}
        ${facts ? `<p><b>Facts</b></p><ul class="rows">${facts}</ul>` : ''}${news ? `<p><b>Reported coaching news</b></p><ul class="rows">${news}</ul>` : ''}
        ${c.interpretation.length ? `<p><b>Interpretation (low confidence)</b></p><ul class="rows">${c.interpretation.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : ''}`;
    };
    return `<details><summary>Team context (low confidence)</summary><p class="stamp">Effect on this forecast: none. These measures have not been tested as predictors.</p>${team('away')}${team('home')}
      <p><b>Not available</b></p><ul class="rows">${g.team_context.home.not_available.map((x) => `<li>${esc(x)}</li>`).join('')}</ul></details>`;
  }

  function sinceLock(g) {
    if (!g.final || !g.current) return '';
    const a = g.final.home_win_probability, b = g.current.home_win_probability;
    return Math.abs(a - b) >= 0.005 ? `<p class="whatif"><b>Changed since the final pick locked:</b> ${esc(g.home_team)} win chance is now ${pct(b)} (was ${pct(a)}). The locked pick still counts.</p>` : '';
  }

  const range = (r) => (r ? `${pct(r[0])}–${pct(r[1])}` : '—');
  const FACTOR = { clinch: 'clinched places', injuries: 'missing regulars', qb_form: 'hot/cold QB', age: 'average age', workload: 'time played' };
  const LIVE = { collecting: 'Too few games', review: 'Worth a full test', keep_current: 'Keep current model' };
  const PATTERN = { too_few: 'Too few games', normal: 'Normal range', investigate: 'Investigate' };
  function evaluationPanel(d) {
    const e = d.evaluation;
    $('evaluation').hidden = !e;
    if (!e) return;
    const r = e.rolling, b = e.home_baseline, bm = e.benchmarks;
    const names = (f) => f.map((x) => FACTOR[x] || x).join(', ') || 'no added factors';
    const drop = (part, title, body) => `<details class="drop" data-part="${part}"><summary>${title}</summary><div class="drop-body">${body}</div></details>`;
    const open = new Set([...$('evaluation-body').querySelectorAll('details[open]')].map((x) => x.dataset.part));
    const models = mini(['Model', 'Games', 'Log loss gain (95% range)', 'Status'], e.live.map((m) => {
      const c = m.comparison;
      return `<tr><td><b>${esc(m.model)}</b><div class="stamp">${esc(names(e.models.find((x) => x.name === m.model).factors))}</div></td><td class="num">${esc(m.games)}</td>
        <td class="num">${m.active ? '—' : c.log_loss_gain == null ? 'Not enough games' : `${signed(c.log_loss_gain, 4)} (${signed(c.range[0], 4)} to ${signed(c.range[1], 4)})`}</td><td>${m.active ? 'Makes the picks' : esc(LIVE[m.status])}</td></tr>`;
    }));
    const patterns = mini(['Type of pick', 'Games', 'Missed', 'Expected', 'Result'], e.patterns.map((p) =>
      `<tr><td>${esc(p.group)}<div class="stamp">Possible cause: ${esc(p.possible_cause)}</div></td><td class="num">${esc(p.games)}</td><td class="num">${esc(p.misses)}<div class="stamp">${range(p.miss_rate_range)}</div></td><td class="num">${esc(p.expected_misses)}</td><td>${esc(PATTERN[p.status])}</td></tr>`));
    const versions = Object.entries(d.live_record.by_model || {});
    const others = bm.sources.length ? mini(['Source', 'Games', 'Source correct', 'Our correct', 'Probability comparison'], bm.sources.map((s) =>
      `<tr><td>${esc(s.name)}</td><td class="num">${esc(s.games)}</td><td class="num">${esc(s.source_correct)}<div class="stamp">${range(s.source_accuracy_range)}</div></td><td class="num">${esc(s.our_correct)}</td><td class="num">${s.probabilities.log_loss_gain == null ? 'Not enough data' : `${signed(s.probabilities.log_loss_gain, 4)} (${signed(s.probabilities.range[0], 4)} to ${signed(s.probabilities.range[1], 4)})`}</td></tr>`))
      + '<p class="stamp">A positive number favors the other source. Only forecasts saved before kickoff count.</p>'
      : '<p><b>No comparison is available.</b> None of the sources checked clearly met all the rules: published terms that allow this use, no betting odds in the model, forecasts that can be saved before kickoff, and an active track record.</p>';
    $('evaluation-body').innerHTML = `<p><b>${esc(e.active)}</b> makes the picks, using ${esc(names(e.active_factors))}.</p>
      <div class="stats">${stat(`Last ${esc(r.games)} graded`, r.games ? `${r.correct}-${r.incorrect}` : '—')}${stat('Accuracy', pct(r.accuracy, 1))}${stat('95% range', range(r.accuracy_range))}${stat('Log loss', num(r.log_loss))}</div>
      <p class="stamp">This rolling sample includes up to ${esc(r.window)} games. One week, good or bad, does not prove the model changed. No model can promise 100% accuracy.</p>
      ${drop('models', 'Compare models on upcoming games', `<div class="table-fit">${models}</div><p class="stamp">Final picks from elo-1.6 onward also save every model's forecast before kickoff. A positive gain is better than the current model. At ${esc(e.min_games)} games, a model can be marked for a full test, but it never replaces the current model automatically.</p>`)}
      ${drop('patterns', 'Repeated misses this season', `<div class="table-fit">${patterns}</div><p class="stamp">A group needs at least ${esc(e.min_pattern_games)} games and far more misses than expected to be flagged. Groups overlap. The causes are ideas to test, not proof. Details not saved with older picks are left out.</p>`)}
      ${drop('versions', 'Record by model version', versions.length ? `<div class="table-fit">${mini(['Version', 'Graded', 'Record', 'Accuracy range', 'Brier', 'Log loss'], versions.map(([k, v]) => `<tr><td>${esc(k)}</td><td class="num">${v.games}</td><td class="num">${v.correct}-${v.incorrect}</td><td class="num">${range(v.accuracy_range)}</td><td class="num">${num(v.brier)}</td><td class="num">${num(v.log_loss)}</td></tr>`))}</div><p class="stamp">Each version made picks for different games, so this table cannot show which is better.</p>` : '<p>No graded picks yet.</p>')}
      ${drop('others', 'Compare with other predictors', `${others}<p><b>Checked ${esc(bm.checked.date)}</b></p><ul class="rows">${bm.checked.results.map((x) => `<li><b>${esc(x.name)}:</b> ${esc(x.reason)}</li>`).join('')}</ul>
        <p><b>Our own simple baseline:</b> always picking the home team would have been right in ${esc(b.correct)} of ${esc(b.games)} games (95% range ${range(b.range)}). Our picks were right in ${esc(b.our_correct)}. Neutral-site games are left out. This is not another predictor.</p>`)}
      <p class="stamp">This update saved inputs for ${esc((d.run_records || {}).saved ?? 0)} upcoming games.${((d.run_records || {}).failed || []).length ? ` <b>It could not save: ${esc(d.run_records.failed.join(', '))}.</b>` : ''}</p>`;
    $('evaluation-body').querySelectorAll('details').forEach((x) => { x.open = open.has(x.dataset.part); });
  }

  const VERDICT = {
    too_few: 'There are too few graded games to compare with the expected number.', expected: 'That is within the normal range.',
    more: 'That is more than the normal range, so the model needs a closer look.', fewer: 'That is fewer than the normal range.',
  };
  function reviewPanel(d) {
    const r = d.review;
    $('review').hidden = !r || !r.games;
    if (!r || !r.games) return;
    const share = (v) => (v.known ? `${v.count}/${v.known}` : 'No data');
    const row = (label, f) => `<tr><td>${label}</td><td class="num">${f(r.misses)}</td><td class="num">${f(r.correct)}</td></tr>`;
    $('review-body').innerHTML = `<p><b>${esc(r.misses.games)} misses in ${esc(r.games)} graded games.</b> The forecasts expected about ${esc(r.expected_misses)}; the normal range is ${esc(r.typical_range.join('–'))}. ${esc(VERDICT[r.verdict])}</p>
      <div class="table-fit">${mini(['What happened', 'Missed picks', 'Correct picks'], [row('Decided by 8 points or fewer', (x) => `${x.close}/${x.games}`),
        row('Picked team had more giveaways', (x) => share(x.lost_turnovers)), row('A backup or changed QB started', (x) => share(x.backup_qb)),
        row('The pick assumed the wrong QB', (x) => share(x.wrong_qb))])}</div>
      <p class="stamp">These patterns do not prove why a pick missed. Giveaways are interceptions and lost fumbles on offense. The QB check needs a saved player ID, so picks from before this update are not checked. This review never changes the model. Changes are tested on many past games first; the latest test of 77 settings found none good enough to use.</p>`;
  }

  function historyPanel(d) {
    const games = d.history || [];
    $('history-empty').hidden = games.length > 0;
    $('history').innerHTML = games.map((h) => {
      const r = h.record;
      const result = h.correct == null ? 'Tie' : h.correct ? '✓ Correct' : '✗ Missed';
      const updates = [...((r || {}).updates || []), ...h.late_updates];
      const part = (title, rows) => `<p><b>${title}</b></p>${rows.length ? `<ul class="rows">${rows.map((x) => `<li>${x}</li>`).join('')}</ul>` : '<p class="stamp">None recorded.</p>'}`;
      const facts = h.close == null ? '' : `<p class="stamp">${h.close ? 'Decided by 8 points or fewer' : 'Decided by more than 8 points'}${h.turnover_margin == null ? '' : ` · picked team's turnover margin ${signed(h.turnover_margin, 0)}`}${(h.wrong_qb || []).length ? ` · ${esc(h.wrong_qb.join('; '))}` : ''}</p>`;
      let body = '<p>This pick was saved before detailed records began. Its missing details were not recreated.</p>';
      if (r) {
        const qb = Object.values(r.qb).flatMap((q) => [`${esc(q.team)}: assumed ${esc(q.assumed || 'unknown')}${q.reason ? ` (${esc(q.reason)})` : ''}`,
          ...q.options.map((o) => `${esc(q.team)}, ${o.role === 'starter' ? 'starter plays' : 'backup starts'}: ${esc(o.assumption)}`)]);
        const players = Object.entries(r.availability).flatMap(([s, a]) => a.players.map((p) => `${esc(h[`${s}_team`])}: ${esc(p.name)} (${esc(p.position)}). Practice: ${esc(p.practice || 'not listed')}; game status: ${esc(p.game_status || 'not listed')}; inactive: ${esc(p.inactive || 'not available')}. ${a.report_week ? `Week ${esc(a.report_week)} report${a.state === 'not_recent' ? ', not verified for that game' : a.state === 'stale' ? ', saved copy' : ''}` : 'No report'}`));
        const qbNews = Object.entries(r.qb_news || {}).flatMap(([team, a]) => a.reports.map((x) => { const u = safeUrl(x.url); return `${esc(team)}: ${u ? `<a href="${esc(u)}" target="_blank" rel="noopener noreferrer nofollow">${esc(x.outlet)} report</a>` : esc(x.outlet)}, ${stamp(x.seen_at)}`; }));
        body = part('Main reasons', r.reasons.map(esc)) + part('QB news newer than the depth chart', qbNews) + part('QB assumptions', qb) + part('Player status', players)
          + part('Factors', r.factors.map((f) => `${esc(f.name)}: ${esc(f.text)}`))
          + part('Source times', Object.entries(r.sources).map(([k, v]) => `${esc(k.replace(/_/g, ' '))}: ${v ? stamp(v) : 'not available'}`));
      }
      return `<details class="drop" data-game="${esc(h.game_id)}"><summary><span>Week ${esc(h.week)}: ${esc(h.away_team)} ${esc(h.away_score)}, ${esc(h.home_team)} ${esc(h.home_score)}</span><span>${result}</span></summary><div class="drop-body">
        <p>Pick: <b>${esc(h.predicted_winner)} ${pct(h.win_probability)}</b> · ${esc(h.pick_type)} pick saved ${stamp(h.created_at)} · model ${esc(h.engine)}</p>
        ${facts}${body}${r || updates.length ? part('Forecast updates', updates.map((u) => `${stamp(u.at)}${u.at > h.created_at ? ' (after the pick locked)' : ''}: ${esc(u.text)}`)) : ''}</div></details>`;
    }).join('');
  }

  function projectedLine(g, p) {
    const ps = p.projected_score;
    if (!ps) return '';
    const m = p.expected_margin_home;
    const lead = m >= 0 ? g.home_team : g.away_team;
    return `<p class="proj"><b>Projected score:</b> ${esc(g.away_team)} ${Math.round(ps.away)} – ${esc(g.home_team)} ${Math.round(ps.home)}
      <span class="stamp">· expected margin ${Math.abs(m) < 0.5 ? 'even' : `${esc(lead)} by ${Math.abs(m).toFixed(1)}`}</span></p>`;
  }

  function confidenceBadge(p) {
    const c = p.confidence_detail;
    if (!c || c.data_quality === 'good') return `<span class="badge conf">${esc(p.confidence)}</span>`;
    return `<span class="badge conf" title="${esc(`Lowered from ${c.from_probability}: ${c.issues.join('; ')}`)}">${esc(p.confidence)} · limited data</span>`;
  }

  function changesPanel(g) {
    const cs = g.changes || [];
    if (!cs.length) return '';
    const recent = cs.some((c) => Date.now() - new Date(c.at).getTime() < 864e5);
    return `<details class="changes"${recent ? ' open' : ''}><summary>What changed (${cs.length})</summary><ul>${cs.slice(0, 6).map((c) =>
      `<li class="${esc(c.kind)}"><span>${c.kind === 'new' ? '+' : '−'}</span> ${esc(c.text)} <span class="stamp">${esc(ago(c.at))}</span></li>`).join('')}</ul></details>`;
  }

  function pickStatus(g, h) {
    const o = g.prediction;
    const openLine = o ? `Opening pick ${esc(o.predicted_winner)} ${pct(o.win_probability)} (${esc(when(o.created_at, { month: 'short', day: 'numeric' }))})` : '';
    if (h.kind === 'final') {
      const moved = o && o.predicted_winner !== h.p.predicted_winner ? ' · <b>pick changed since opening</b>' : '';
      const lead = Math.round((new Date(g.kickoff) - new Date(h.p.created_at)) / 60000);
      const leadTxt = lead >= 60 ? `${Math.floor(lead / 60)} h ${lead % 60} min` : `${lead} min`;
      return `<div class="status final"><span class="tag final">Final pick</span> locked ${esc(when(h.p.created_at, { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}, ${esc(leadTxt)} before kickoff${h.p.late ? ' (late)' : ''} · this is the graded pick
        <div class="stamp">${openLine}${moved}</div></div>`;
    }
    return `<div class="status live"><span class="tag cur">Current view</span> updated ${esc(ago(h.p.as_of || g.current?.as_of || ''))} · final pick locks in <b class="countdown" data-at="${esc(g.final_lock_at)}">${esc(until(g.final_lock_at))}</b>
      <div class="stamp">${openLine}</div></div>`;
  }

  function gameCard(g, d) {
    const h = headline(g);
    const kick = when(g.kickoff, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
    const venue = `${esc(g.venue || 'Venue TBA')}${g.neutral ? ' · neutral site' : ''}`;
    let body, more = '';
    if (h) {
      const p = h.p;
      const ph = p.home_win_probability;
      const favHome = p.predicted_winner === g.home_team;
      body = `
        <div class="teams">
          <div class="team ${favHome ? '' : 'fav'}">${esc(g.away_team)}<small>${esc(g.away_name)}</small></div><div class="pct ${favHome ? '' : 'fav'}">${pct(1 - ph)}</div>
          <div class="team ${favHome ? 'fav' : ''}">@ ${esc(g.home_team)}<small>${esc(g.home_name)}</small></div><div class="pct ${favHome ? 'fav' : ''}">${pct(ph)}</div>
        </div>
        <div class="bar" role="img" aria-label="${esc(g.away_team)} ${pct(1 - ph)}, ${esc(g.home_team)} ${pct(ph)}"><span class="a" style="width:${(1 - ph) * 100}%"></span><span class="h" style="width:${ph * 100}%"></span></div>
        <div class="badges">${confidenceBadge(p)}<span class="badge">Pick: ${esc(p.predicted_winner)}</span></div>
        ${projectedLine(g, p)}
        ${forecastNote(g, p)}${sinceLock(g)}
        ${scenarioPanel(g, d)}
        ${reasonsPanel(g)}
        ${similarPanel(g)}
        ${flagsPanel(g)}
        ${pickStatus(g, h)}`;
      more = `
        <div class="odds"><span class="odds-label">Fair odds</span> ${esc(fairOdds(g.away_team, 1 - ph))} · ${esc(fairOdds(g.home_team, ph))}
          <span class="stamp">Model probability converted to American (decimal) odds. No bookmaker margin; not sportsbook lines; not betting advice.</span></div>
        ${sparkline(g)}
        ${factorChips(g)}
        ${whatChangedPanel(g)}
        <details><summary>Why this pick</summary><p>${esc(p.explanation)}</p>
          ${dataAsOf(p)}
          <p class="stamp">${h.kind === 'current' ? `Recomputed ${esc(when(p.as_of))}` : `Locked ${esc(when(p.created_at))} · results through ${esc(when(p.data_cutoff, { dateStyle: 'medium' }))}`} · model ${esc(p.engine || (g.prediction || {}).model_version || p.model_version)}</p></details>`;
    } else {
      body = `<div class="teams"><div class="team">${esc(g.away_team)}<small>${esc(g.away_name)}</small></div><div></div>
        <div class="team">@ ${esc(g.home_team)}<small>${esc(g.home_name)}</small></div><div></div></div>
        <div class="badges"><span class="badge na">No prediction yet: ${esc(g.prediction_status)}</span></div>${factorChips(g)}`;
    }
    const stale = g.injuries.available && !g.injuries.current_week;
    const inj = g.injuries.available
      ? `<details><summary>Injury report${stale ? ' (last week)' : ''}</summary>
         ${stale ? `<p class="stamp">This week's official report is not out yet (teams file from Wednesday). Showing each team's most recent report.</p>` : ''}
         <ul>${injuryList(g.away_team, g.injuries.away)}${injuryList(g.home_team, g.injuries.home)}</ul>
         ${g.injuries.stale ? `<p class="stamp warn-text">The injury feed failed this refresh. Showing the report fetched ${esc(when(g.injuries.fetched_at))}; it may be out of date.</p>` : ''}
         <p class="stamp">Official game designations and practice participation as filed by teams, compiled by nflverse${g.injuries.source_updated ? `, updated ${esc(when(g.injuries.source_updated))}` : ''}. A practice absence alone is not treated as a game status. <a href="${esc(g.injuries.official_url || 'https://www.nfl.com/injuries/')}" target="_blank" rel="noopener">NFL.com injury reports</a></p></details>`
      : `<span class="badge na">Injury report unavailable</span>`;
    const ph = h ? h.p.home_win_probability : 0.5;
    const first = (g.trail || [])[0];
    const move = first ? Math.abs(ph - first[1]) : 0;
    const day = dayOf(g);
    return `<article class="card" id="game-${esc(g.game_id)}" data-day="${esc(day)}" data-teams="${esc(g.away_team)} ${esc(g.home_team)}"
        data-conf="${esc(h ? h.p.confidence : '')}" data-kick="${esc(g.kickoff)}" data-close="${Math.abs(ph - 0.5).toFixed(4)}" data-move="${move.toFixed(4)}" aria-label="${esc(g.away_name)} at ${esc(g.home_name)}">
      <div class="card-meta"><span>${esc(kick)}</span><span>${venue}</span></div>
      ${body}<div class="ctx">${weatherHtml(g.weather)}</div>
      <details class="more"><summary>Full breakdown</summary><div class="more-body">${more}${factorsPanel(g)}${availabilityPanel(g)}${teamContextPanel(g)}${newsPanel(g, d)}${matchupDetails(g, d)}${inj}</div></details></article>`;
  }

  // ---- toolbar: day tabs, team filter, sort (remembered per viewer)
  const prefs = (() => { try { return JSON.parse(localStorage.getItem('bf-nfl-prefs') || '{}'); } catch (e) { return {}; } })();
  const savePrefs = () => { try { localStorage.setItem('bf-nfl-prefs', JSON.stringify(prefs)); } catch (e) { /* private mode */ } };

  const dayOf = (g) => new Date(g.kickoff).toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
  const option = (v, label, selected) => `<option value="${esc(v)}"${selected ? ' selected' : ''}>${esc(label)}</option>`;
  const FILTERS = { 'day-filter': 'day', 'team-filter': 'team', 'conf-filter': 'conf', sort: 'sort' };

  function toolbar(d) {
    const days = [...new Set(d.upcoming.slice().sort((a, b) => (a.kickoff < b.kickoff ? -1 : 1)).map(dayOf))];
    const teams = [...new Set(d.upcoming.flatMap((g) => [g.away_team, g.home_team]))].sort();
    if (!days.includes(prefs.day)) prefs.day = '';
    if (!teams.includes(prefs.team)) prefs.team = '';
    $('day-filter').innerHTML = option('', `All days (${d.upcoming.length})`) + days.map((x) =>
      option(x, `${x} (${d.upcoming.filter((g) => dayOf(g) === x).length})`, x === prefs.day)).join('');
    $('team-filter').innerHTML = option('', 'All teams') + teams.map((x) => option(x, x, x === prefs.team)).join('');
    $('conf-filter').value = prefs.conf || '';
    $('sort').value = prefs.sort || 'kick';
  }

  function applyView() {
    const { day, team, conf } = prefs;
    const box = $('games');
    const cards = [...box.querySelectorAll('.card')];
    const key = { kick: (c) => c.dataset.kick, close: (c) => Number(c.dataset.close), fav: (c) => -Number(c.dataset.close), move: (c) => -Number(c.dataset.move) }[prefs.sort || 'kick'];
    cards.sort((a, b) => (key(a) < key(b) ? -1 : key(a) > key(b) ? 1 : 0)).forEach((c) => box.appendChild(c));
    let shown = 0;
    for (const c of cards) {
      const ok = (!day || c.dataset.day === day) && (!team || c.dataset.teams.split(' ').includes(team)) && (!conf || c.dataset.conf === conf);
      c.hidden = !ok; if (ok) shown++;
    }
    $('shown').textContent = cards.length ? `${shown} of ${cards.length} games` : '';
    $('filter-empty').hidden = shown > 0 || !cards.length;
    expandLabel();
  }

  const breakdowns = () => [...document.querySelectorAll('.card:not([hidden]) > details.more')];
  function expandLabel() {
    const all = breakdowns();
    const open = all.length > 0 && all.every((x) => x.open);
    $('expand').textContent = open ? 'Collapse all' : 'Expand all';
    $('expand').setAttribute('aria-pressed', String(open));
  }

  function resetFilters() {
    for (const [id, name] of Object.entries(FILTERS)) { prefs[name] = ''; $(id).value = id === 'sort' ? 'kick' : ''; }
    savePrefs(); applyView();
  }

  function bindToolbar() {
    for (const [id, name] of Object.entries(FILTERS)) {
      $(id).addEventListener('change', (e) => { prefs[name] = e.target.value; savePrefs(); applyView(); });
    }
    $('reset').addEventListener('click', resetFilters);
    $('expand').addEventListener('click', () => {
      const all = breakdowns();
      const open = !all.every((x) => x.open);
      all.forEach((x) => { x.open = open; });
      expandLabel();
    });
    $('games').addEventListener('toggle', (e) => { if (e.target.matches('details.more')) expandLabel(); }, true);
    // A link to a game always works, even when a filter hides that game.
    const reveal = () => {
      const card = document.getElementById(decodeURIComponent(location.hash.slice(1)));
      if (!card || !card.classList.contains('card')) return;
      if (card.hidden) resetFilters();
      card.querySelector('details.more').open = true;
      card.scrollIntoView();
    };
    window.addEventListener('hashchange', reveal);
    document.addEventListener('click', (e) => {
      const a = e.target.closest('a[href^="#game-"]');
      if (a && a.hash === location.hash) reveal();
    });
    return reveal;
  }

  // ---- headline numbers, and one team's season chosen from a drop-down
  function glance(d) {
    const live = d.live_record.overall;
    const next = d.upcoming.slice().sort((a, b) => (a.kickoff < b.kickoff ? -1 : 1))[0];
    $('glance').innerHTML = stat('Upcoming games', d.upcoming.length)
      + stat('Next game', next ? `${esc(next.away_team)} @ ${esc(next.home_team)}` : '—')
      + stat('Pick record', live.games ? `${live.correct}-${live.incorrect}${live.ties ? `-${live.ties}` : ''}` : '—')
      + stat('Accuracy', live.games ? pct(live.accuracy, 1) : '—');
  }

  let teamData = null;
  function teamInit(d) {
    const codes = Object.keys(d.teams || {}).sort((a, b) => d.teams[a].name.localeCompare(d.teams[b].name));
    $('team-guide').hidden = !codes.length;
    if (!codes.length) return;
    teamData = d;
    const cur = codes.includes(prefs.guide) ? prefs.guide : d.standings[0].team;
    $('team-pick').innerHTML = codes.map((c) => option(c, d.teams[c].name, c === cur)).join('');
    teamRender();
  }

  function teamRender() {
    const d = teamData, code = $('team-pick').value, t = d.teams[code];
    const s = d.standings.find((x) => x.team === code);
    const f = t.form, n = t.next_game, L = t.leaders || {};
    const people = [L.passer, ...(L.rushers || []), ...(L.receivers || []), ...(L.pass_rusher || [])].filter(Boolean);
    const moves = t.roster_moves || [];
    const open = new Set([...$('team-panel').querySelectorAll('details[open]')].map((x) => x.dataset.part));
    const drop = (part, title, body) => `<details class="drop" data-part="${part}"${open.has(part) ? ' open' : ''}><summary>${title}</summary>${body}</details>`;
    const list = (rows) => `<ul class="leaders">${rows.join('')}</ul>`;
    const nextLink = n ? `<a href="#game-${esc(n.game_id)}">${n.home ? 'vs' : '@'} ${esc(n.opponent)}</a>, ${esc(when(n.kickoff, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }))}` : 'No game in the next 8 days';
    $('team-panel').innerHTML = `<h3>${esc(t.name)}</h3>
      <div class="stats">${stat('Power rank', s ? d.standings.indexOf(s) + 1 : '—')}${stat('Record', s ? `${s.w}-${s.l}${s.t ? `-${s.t}` : ''}` : '—')}${stat('Elo', Math.round(t.elo))}${stat('Point diff', s ? signed(s.diff, 0) : '—')}</div>
      <p><b>Next:</b> ${nextLink}</p>
      ${f ? `<p class="stamp">Last ${f.games}: ${esc(f.results)} · ${f.points_for_avg}–${f.points_against_avg} average score · EPA/play: offense ${signed(f.off_epa_per_play)}, defense ${signed(f.def_epa_per_play)} allowed</p>` : ''}
      ${people.length ? drop('leaders', 'Season leaders', list(people.map((p) => `<li><b>${esc(p.name)}</b>: ${esc(p.line)}</li>`))) : ''}
      ${t.results.length ? drop('results', `Results (${t.results.length})`, list(t.results.slice().reverse().map((r) => `<li>${r.game_type === 'REG' ? `Week ${esc(r.week)}` : esc(POST[r.game_type] || r.game_type)}: <b>${esc(r.result)}</b> ${esc(r.points_for)}–${esc(r.points_against)} ${r.neutral ? 'vs' : r.home ? 'vs' : '@'} ${esc(r.opponent)}${r.neutral ? ' (neutral)' : ''}</li>`))) : ''}
      ${moves.length ? drop('moves', `Roster moves, week ${esc(t.roster_week)} (${moves.length})`, list(moves.map((m) => `<li><b>${esc(m.name)}</b> (${esc(m.position)}): ${esc(m.label)}</li>`))) : ''}`;
  }

  function powerSort() {
    const by = $('power-sort').value, body = $('standings-table').querySelector('tbody');
    const val = (r) => (by === 'name' ? r.dataset.name : by === 'rank' ? Number(r.dataset.rank) : -Number(r.dataset[by]));
    [...body.rows].sort((a, b) => (val(a) < val(b) ? -1 : val(a) > val(b) ? 1 : a.dataset.rank - b.dataset.rank)).forEach((r) => body.appendChild(r));
  }

  // ---- league-wide "since yesterday" feed and per-source freshness
  function changesFeed(d) {
    const cs = d.changes_24h || [];
    $('changes-count').textContent = `${cs.length} update${cs.length === 1 ? '' : 's'} in 24 h`;
    $('changes-list').innerHTML = cs.length ? cs.slice(0, 12).map((c) => `<li class="${esc(c.kind)}"><a href="#game-${esc(c.game_id)}">
        <span class="sym">${c.kind === 'new' ? '+' : c.kind === 'forecast' ? '↔' : '−'}</span><span class="m">${esc(c.matchup)}</span> ${esc(c.text)}<span class="stamp">${esc(ago(c.at))}</span></a></li>`).join('')
      : '<li class="quiet">No team news changes in the last 24 hours. Checked every hour.</li>';
  }

  const SRC_LABEL = { schedule: 'Schedule & scores', injuries: 'Injury reports', depth_chart: 'Depth charts', news: 'News', rosters: 'Rosters (weekly)', player_stats: 'Player stats (weekly)' };
  function sourceStrip(d) {
    const f = d.freshness || {};
    const stale = Object.values(f).filter((v) => v.stale).length;
    const nw = (d.sources || {}).news || {};
    const gap = (nw.games_total || 0) - (nw.games_checked ?? (nw.games_total || 0));
    $('sources-count').textContent = [stale ? `${stale} out of date` : 'All sources within limits', gap ? `news missing for ${gap} game${gap === 1 ? '' : 's'}` : ''].filter(Boolean).join(' · ');
    $('sources-strip').innerHTML = Object.entries(f).map(([k, v]) => {
      const age = v.age_hours == null ? (v.state === 'unavailable' ? 'down' : '—') : v.age_hours < 1 ? '<1 h' : v.age_hours < 48 ? `${Math.round(v.age_hours)} h` : `${Math.round(v.age_hours / 24)} d`;
      return `<span class="src ${v.stale ? 'stale' : 'fresh'}" title="Limit ${v.limit_hours} h"><i></i>${esc(SRC_LABEL[k] || k)} <b>${esc(age)}${k === 'news' && nw.games_total ? ` · ${esc(nw.games_checked)}/${esc(nw.games_total)} games` : ''}</b></span>`;
    }).join('') + (nw.outlets || []).map((o) => `<span class="src ${o.failed ? 'stale' : 'fresh'}"><i></i>${esc(o.name)} <b>${o.available ? esc(ago(o.checked_at)) : 'unavailable'}${o.games_total != null ? ` · ${esc(o.games_checked)}/${esc(o.games_total)} games` : o.failed && o.available ? ' · latest check failed' : ''}</b></span>`).join('');
  }

  // ---- whole-season schedule with week, team and status filters
  const POST = { WC: 'Wild Card', DIV: 'Divisional', CON: 'Conference', SB: 'Super Bowl' };
  const weekKey = (g) => `${g.game_type === 'REG' ? 'REG' : 'POST'}|${String(g.game_type === 'REG' ? g.week : 100 + g.week).padStart(3, '0')}|${g.game_type}`;
  const weekLabel = (k) => { const [, , t] = k.split('|'); const w = Number(k.split('|')[1]); return t === 'REG' ? `Week ${w}` : (POST[t] || t); };
  const STATUS = { final: 'Final', in_progress: 'In progress', awaiting_result: 'Awaiting final score', upcoming: 'Upcoming' };
  let schedData = null;

  function scheduleInit(d) {
    const sec = $('schedule');
    if (!Array.isArray(d.season_games) || !d.season_games.length) { sec.hidden = true; return; }
    sec.hidden = false;
    schedData = d;
    const keys = [...new Set(d.season_games.map(weekKey))].sort();
    const cur = d.season_games.find((g) => g.game_type === 'REG' && g.week === d.current_week);
    const def = prefs.week && keys.includes(prefs.week) ? prefs.week : cur ? weekKey(cur) : keys[keys.length - 1];
    $('week-filter').innerHTML = keys.map((k) => `<option value="${esc(k)}"${k === def ? ' selected' : ''}>${esc(weekLabel(k))}</option>`).join('');
    const teams = [...new Set(d.season_games.flatMap((g) => [g.away_team, g.home_team]))].sort();
    $('sched-team').innerHTML = `<option value="">All teams</option>${teams.map((t) => `<option value="${esc(t)}"${prefs.schedTeam === t ? ' selected' : ''}>${esc(t)}</option>`).join('')}`;
    $('status-filter').value = prefs.status || '';
    scheduleRender();
  }

  function scheduleRender() {
    const d = schedData;
    if (!d) return;
    const wk = $('week-filter').value, team = $('sched-team').value, st = $('status-filter').value;
    const cards = new Set(d.upcoming.map((g) => g.game_id));
    const rows = d.season_games.filter((g) => weekKey(g) === wk && (!team || g.home_team === team || g.away_team === team)
      && (!st || g.status === st || (st === 'in_progress' && g.status === 'awaiting_result')))
      .sort((a, b) => (a.kickoff < b.kickoff ? -1 : 1));
    $('sched-table').querySelector('tbody').innerHTML = rows.map((g) => {
      const p = g.pick, gr = g.grade;
      const game = `${esc(g.away_team)} @ ${esc(g.home_team)}${g.neutral ? ' <span class="stamp">(neutral)</span>' : ''}`;
      const score = g.status === 'final' ? `${esc(g.away_score)}–${esc(g.home_score)}` : '—';
      const pick = p ? `${esc(p.predicted_winner)} ${pct(p.win_probability)} <span class="stamp">${esc(p.confidence)}${p.projected_score ? ` · proj ${Math.round(p.projected_score.away)}–${Math.round(p.projected_score.home)}` : ''} · ${p.pick_type === 'final' ? 'final pick' : 'opening pick'}</span>` : '<span class="stamp">No pick stored</span>';
      let res = '<span class="stamp">—</span>';
      if (gr) {
        res = gr.correct == null ? 'Tie' : gr.correct ? '<span class="ok-text">✓ Correct</span>' : '<span class="bad-text">✗ Missed</span>';
        if (gr.margin_error != null) res += ` <span class="stamp">margin off ${gr.margin_error} · total off ${gr.total_error}</span>`;
      } else if (g.status === 'final') res = '<span class="stamp">Not graded (no pregame pick)</span>';
      const link = cards.has(g.game_id) ? ` <a href="#game-${esc(g.game_id)}" class="stamp">details</a>` : '';
      const cell = (label, html, cls) => `<td data-label="${label}"${cls ? ` class="${cls}"` : ''}><span class="cv">${html}</span></td>`;
      return `<tr>${cell('Kickoff', esc(when(g.kickoff, { weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' })))}
        ${cell('Game', game + link)}${cell('Status', `<span class="gs ${esc(g.status)}">${esc(STATUS[g.status] || g.status)}</span>`)}
        ${cell('Score', score, 'num')}${cell('Pregame pick', pick)}${cell('Result', res)}</tr>`;
    }).join('');
    $('sched-empty').hidden = rows.length > 0;
    const fin = rows.filter((g) => g.grade && g.grade.correct != null);
    const right = fin.filter((g) => g.grade.correct).length;
    $('sched-count').textContent = fin.length ? `${weekLabel(wk)}: ${right}-${fin.length - right} on ${fin.length} graded` : weekLabel(wk);
  }

  function bindSchedule() {
    $('week-filter').addEventListener('change', (e) => { prefs.week = e.target.value; savePrefs(); scheduleRender(); });
    $('sched-team').addEventListener('change', (e) => { prefs.schedTeam = e.target.value; savePrefs(); scheduleRender(); });
    $('status-filter').addEventListener('change', (e) => { prefs.status = e.target.value; savePrefs(); scheduleRender(); });
  }

  function stat(label, v) { return `<div class="stat"><small>${label}</small><b>${v}</b></div>`; }
  const mini = (head, rows) => `<table class="mini"><thead><tr>${head.map((h, i) => `<th${i ? ' class="num"' : ''}>${h}</th>`).join('')}</tr></thead><tbody>${rows.join('')}</tbody></table>`;

  function record(d) {
    const live = d.live_record.overall;
    if (!live.games) {
      $('live-empty').hidden = false;
      $('live-stats').innerHTML = stat('Graded', 0) + stat('Accuracy', '—') + stat('Brier', '—') + stat('Correct', '—');
    } else {
      $('live-stats').innerHTML = stat('Record', `${live.correct}-${live.incorrect}${live.ties ? `-${live.ties}` : ''}`) + stat('Accuracy', pct(live.accuracy, 1)) + stat('Brier', num(live.brier)) + stat('Graded', live.games);
      const weeks = d.live_record.by_week.slice().reverse();
      $('live-weeks').innerHTML = `<table class="mini"><thead><tr><th>Week</th><th class="num">Record</th><th class="num">Acc. (95% range)</th><th class="num">Brier</th></tr></thead><tbody>${weeks.map((w) => `<tr><td>${esc(w.season)} Wk ${esc(w.week)}</td><td class="num">${w.correct}-${w.incorrect}</td><td class="num">${pct(w.accuracy)}${w.accuracy_range ? `<div class="stamp">${pct(w.accuracy_range[0])}–${pct(w.accuracy_range[1])}</div>` : ''}</td><td class="num">${num(w.brier)}</td></tr>`).join('')}</tbody></table>`;
      $('live-weeks-wrap').hidden = false;
      $('live-recent').innerHTML = `<table class="mini"><tbody>${d.live_record.recent.map((r) => `<tr><td>Wk ${esc(r.week)} ${esc(r.away_team)} @ ${esc(r.home_team)}</td><td>${esc(r.away_score)}-${esc(r.home_score)}</td><td>${esc(r.predicted_winner)} ${pct(r.win_probability)} <span class="stamp">${r.pick_type === 'final' ? 'final' : 'opening'}</span></td><td>${r.correct == null ? 'Tie' : r.correct ? '✓' : '✗'}</td></tr>`).join('')}</tbody></table>`;
      $('live-recent-wrap').hidden = false;
    }
    const lr = d.live_record;
    const season = (d.accuracy || {}).overall;
    if (season) {
      const a = d.accuracy, decided = season.correct + season.incorrect;
      $('season-acc').innerHTML = `<h4>${esc(a.season)} season</h4><div class="stats">${stat('Correct', season.games ? `${season.correct}/${season.games}` : '—')}${stat('Win-pick accuracy', pct(season.accuracy, 1))}${stat('Brier', num(season.brier))}${stat('Log loss', num(season.log_loss))}</div>
        <p class="stamp">${season.games} of ${a.completed_games} completed games had a saved pregame pick and were graded. The other ${a.completed_games - season.games} were not graded. Accuracy covers ${decided} game${decided === 1 ? '' : 's'} with a winner${season.ties ? ` and leaves out ${season.ties} tie${season.ties === 1 ? '' : 's'}` : ''}. Postponed and unplayed games are not counted.</p>`;
      const group = (label, v) => `<tr><td>${label}</td><td class="num">${v.games}</td><td class="num">${v.games ? `${v.correct}-${v.incorrect}${v.ties ? `-${v.ties}` : ''}` : '—'}</td><td class="num">${pct(v.accuracy)}</td><td class="num">${num(v.brier)}</td></tr>`;
      const b = lr.backup_qb, u = lr.uncertain;
      $('live-groups').innerHTML = mini(['Picks', 'Graded', 'Record', 'Acc.', 'Brier'], [group('Backup or changed QB started', b.yes), group('Usual QBs started', b.no), ...(b.unknown.games ? [group('Starter not known', b.unknown)] : []),
        group('Marked uncertain', u.yes), group('Not marked uncertain', u.no), ...(u.not_recorded.games ? [group('Uncertainty not recorded', u.not_recorded)] : [])])
        + '<p class="stamp">The QB rows use the actual starters. They count games where either team changed starters since its last game or did not start its most-used QB. Games where the listed starter had no dropbacks are counted as not known. Small groups can swing widely.</p>';
      $('live-cal').innerHTML = season.calibration.length ? mini(['Win chance', 'Games', 'Average forecast', 'Actual'], season.calibration.map((c) => `<tr><td>${esc(c.bin)}</td><td class="num">${c.games}</td><td class="num">${pct(c.avg_predicted)}</td><td class="num">${pct(c.actual_win_rate)}</td></tr>`))
        + '<p class="stamp">Close forecast and actual values mean good calibration. Small groups are not conclusive.</p>' : '<p class="stamp">No graded picks this season.</p>';
      $('live-groups-wrap').hidden = $('live-cal-wrap').hidden = false;
    }
    const order = ['Strong', 'Solid', 'Lean', 'Toss-up'];
    if (lr.by_confidence && Object.keys(lr.by_confidence).length) {
      const ks = Object.keys(lr.by_confidence).sort((a, b) => (order.indexOf(a) + 9 * (order.indexOf(a) < 0)) - (order.indexOf(b) + 9 * (order.indexOf(b) < 0)));
      $('live-conf').innerHTML = mini(['Confidence', 'Graded', 'Record', 'Acc.', 'Brier'], ks.map((k) => { const v = lr.by_confidence[k];
        return `<tr><td>${esc(k)}</td><td class="num">${v.games}</td><td class="num">${v.correct}-${v.incorrect}</td><td class="num">${pct(v.accuracy)}</td><td class="num">${num(v.brier)}</td></tr>`; }));
      $('live-conf-wrap').hidden = false;
    }
    if (lr.by_season && Object.keys(lr.by_season).length) {
      $('live-seasons').innerHTML = mini(['Season', 'Graded', 'Record', 'Acc.', 'Brier'], Object.entries(lr.by_season).map(([k, v]) =>
        `<tr><td>${esc(k)}</td><td class="num">${v.games}</td><td class="num">${v.correct}-${v.incorrect}</td><td class="num">${pct(v.accuracy)}</td><td class="num">${num(v.brier)}</td></tr>`));
      $('live-seasons-wrap').hidden = false;
    }
    const se = lr.score_error;
    if (se) {
      $('score-err').textContent = se.games
        ? `Projected-score error over ${se.games} graded game${se.games === 1 ? '' : 's'}: margin off by ${se.margin_mae} pts on average, total by ${se.total_mae}, each team's points by ${se.team_points_mae}.`
        : 'Projected-score error: no graded games with a stored projection yet (projections started with model elo-1.3).';
    }
    const op = d.live_record.opening;
    if (op && op.games) {
      $('live-opening').textContent = `Opening picks (locked up to 8 days early): ${op.correct}-${op.incorrect} · ${pct(op.accuracy, 1)} · Brier ${num(op.brier)}`;
    }
    const bt = d.backtest;
    const row = (label, s) => `<div class="bt-row"><span>${label}</span><span>${s.correct}-${s.incorrect} · ${pct(s.accuracy, 1)} · Brier ${num(s.brier)}</span></div>`;
    const be = bt.prior_six_seasons_score_error;
    $('bt-stats').innerHTML = row(`${d.season} season to date`, bt.current_season) + row('Prior six seasons', bt.prior_six_seasons)
      + (be && be.games ? `<div class="bt-row"><span>Projected score, prior six seasons</span><span>margin ±${be.margin_mae} · total ±${be.total_mae} (${be.games} games)</span></div>` : '')
      + (bt.note ? `<p class="stamp">${esc(bt.note)}</p>` : '')
      + '<p class="stamp">Brier: lower is better; 0.250 is a coin flip. Accuracy counts decided games; sample sizes are shown.</p>';
  }

  function standings(d) {
    $('season-label').textContent = `${d.season} season`;
    $('standings-table').querySelector('tbody').innerHTML = d.standings.map((t, i) => `<tr data-rank="${i + 1}" data-name="${esc(t.name)}" data-pct="${t.pct}" data-diff="${t.diff}"><td>${i + 1}</td><td data-team="${esc(t.team)}">${esc(t.name)}</td><td class="num">${Math.round(t.elo)}</td><td class="num">${t.w}-${t.l}${t.t ? `-${t.t}` : ''}</td><td class="num">${t.diff > 0 ? '+' : ''}${t.diff}</td><td class="form">${[...t.last5].map((c) => `<span class="${esc(c)}">${esc(c)}</span>`).join('')}</td></tr>`).join('');
  }

  function method(d) {
    $('features').innerHTML = d.methodology.features.map((f) => `<li>${esc(f)}</li>`).join('');
    if (d.methodology.pick_policy) $('features').insertAdjacentHTML('beforeend', `<li><i>${esc(d.methodology.pick_policy)}</i></li>`);
    $('not-used').innerHTML = d.methodology.not_used.map((f) => `<li>${esc(f)}</li>`).join('');
    const s = d.sources;
    $('sources').innerHTML = [
      `<li>${esc(s.schedule.name)} — feed updated ${esc(when(s.schedule.source_updated))}. ${esc(s.schedule.license)}.</li>`,
      `<li>${esc(s.injuries.name)} — ${s.injuries.available ? 'available' : 'unavailable this refresh'}.</li>`,
      s.rosters ? `<li>${esc(s.rosters.name)} — ${s.rosters.available ? `week ${esc(s.rosters.week)} compared with week ${esc(s.rosters.compared_with_week)}` : 'unavailable this refresh'}.</li>` : '',
      `<li>${esc(s.weather.name)} — ${esc(s.weather.note)}.</li>`,
      `<li>${esc(s.player_stats.name || 'Player statistics')} — ${s.player_stats.available ? `through week ${esc(s.player_stats.through_week)}` : 'unavailable this refresh'}.</li>`,
      s.news ? `<li>${esc(s.news.name)} — ${s.news.available ? `updated ${esc(when(s.news.fetched_at))}` : 'unavailable this refresh'}. Data courtesy of <a href="${esc(s.news.attribution.url)}" target="_blank" rel="noopener">${esc(s.news.attribution.name)}</a>; headlines link to their publishers.</li>` : '',
      s.depth_chart ? `<li>${esc(s.depth_chart.name)} — ${s.depth_chart.available ? `updated ${esc(when(s.depth_chart.source_updated))}` : 'unavailable this refresh'}.</li>` : '',
    ].join('');
    $('model-version').textContent = d.model_version;
    if (Array.isArray(d.model_history) && d.model_history.length) {
      $('model-history').innerHTML = d.model_history.slice().reverse().map((h) => `<li><b>${esc(h.version)}</b>${h.version === d.model_version ? ' (current)' : ''} — ${h.first_pick_at ? `first pick ${esc(when(h.first_pick_at, { dateStyle: 'medium' }))}` : 'no stored picks'}. ${esc(h.summary)}</li>`).join('');
      $('history-wrap').hidden = false;
    }
    if (d.qa) {
      const icon = { PASS: '✓', WARN: '!', FAIL: '✗' };
      document.getElementById('method').insertAdjacentHTML('beforeend',
        `<details class="qa"><summary>Data checks: ${d.qa.passed} passed, ${d.qa.warnings} warnings, ${d.qa.failures} failed (${esc(when(d.qa.checked_at))})</summary>
         <ul>${d.qa.checks.map((c) => `<li class="${esc(c.status.toLowerCase())}"><span>${icon[c.status] || ''}</span> ${esc(c.name)} <span class="stamp">${esc(c.detail)}</span></li>`).join('')}</ul></details>`);
    }
  }

  function fail(msg) {
    $('freshness').className = 'freshness error';
    $('freshness-text').textContent = msg;
    const g = $('games');
    g.setAttribute('aria-busy', 'false');
    g.innerHTML = `<div class="empty">Predictions are unavailable right now. Nothing is shown rather than guessed. Please check back later.</div>`;
  }

  let lastGenerated = null;
  async function load(quiet) {
    let d;
    try {
      const r = await fetch(DATA_URL, { cache: 'no-cache' });
      if (!r.ok) throw new Error(`HTTP ${r.status}`);
      d = await r.json();
      if (d.schema_version !== 2 || !Array.isArray(d.upcoming)) throw new Error('unexpected data format');
    } catch (e) {
      if (!quiet) fail('Data unavailable — the latest verified feed could not be loaded.');
      console.error('NFL data load failed:', e.message);
      return;
    }
    if (quiet && d.generated_at === lastGenerated) return;   // nothing new
    lastGenerated = d.generated_at;
    const open = new Set([...document.querySelectorAll('.card details[open] > summary')].map((s) => `${s.closest('.card').id}|${s.textContent}`));
    activeFactors = (d.evaluation || {}).active_factors || [];
    freshness(d);
    sourceStrip(d);
    changesFeed(d);
    const games = $('games');
    games.setAttribute('aria-busy', 'false');
    $('week-label').textContent = d.current_week ? `${d.season} · Week ${d.current_week}` : `${d.season}`;
    games.innerHTML = d.upcoming.length ? d.upcoming.map((g) => gameCard(g, d)).join('') : '<div class="empty">No games in the next 8 days.</div>';
    games.querySelectorAll('.card details > summary').forEach((s) => { if (open.has(`${s.closest('.card').id}|${s.textContent}`)) s.parentElement.open = true; });
    glance(d);
    toolbar(d);
    applyView();
    if (!quiet) reveal();
    teamInit(d);
    scheduleInit(d);
    const openHistory = new Set([...document.querySelectorAll('#history details[open]')].map((x) => x.dataset.game));
    record(d);
    reviewPanel(d);
    evaluationPanel(d);
    historyPanel(d);
    document.querySelectorAll('#history details').forEach((x) => { x.open = openHistory.has(x.dataset.game); });
    standings(d);
    powerSort();
    if (!quiet) method(d);
  }
  function tick() {
    document.querySelectorAll('.countdown').forEach((el) => { el.textContent = until(el.dataset.at); });
  }
  const reveal = bindToolbar();
  bindSchedule();
  $('team-pick').addEventListener('change', (e) => { prefs.guide = e.target.value; savePrefs(); teamRender(); });
  $('power-sort').addEventListener('change', powerSort);
  try {
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone;
    if (tz) $('tz-note').textContent = `All times are shown in your time zone (${tz}).`;
  } catch (e) { /* older browsers: times still use the device's zone */ }
  setInterval(tick, 30000);
  setInterval(() => { if (!document.hidden) load(true); }, 10 * 60000);   // pick up the hourly refresh without a reload

  // Link to the PHP team-stats pages only once /stats/ is actually live (no dead links before it ships).
  async function enableStatsLinks() {
    try {
      const r = await fetch('/stats/health', { method: 'HEAD', cache: 'no-cache' });
      if (!r.ok) return;
    } catch (e) { return; }
    const home = document.querySelector('.top nav .home-link');
    if (home && !document.querySelector('.top nav a[href="/stats/"]')) {
      home.insertAdjacentHTML('beforebegin', '<a href="/stats/">Team stats</a>');
    }
    document.querySelectorAll('#standings-table td[data-team]').forEach((td) => {
      const code = td.getAttribute('data-team');
      if (/^[A-Z]{2,3}$/.test(code)) td.innerHTML = `<a href="/stats/team/${code}">${esc(td.textContent)}</a>`;
    });
  }

  load(false).then(enableStatsLinks);
})();
