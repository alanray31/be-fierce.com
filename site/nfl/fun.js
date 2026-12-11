'use strict';
// The fun parts of the NFL Predictor page: a next-kickoff countdown, "Beat the model" pick'em
// (saved on this device only) and Fierce Baller loaded on demand. Reads the same data.json as app.js.
(() => {
  const $ = (id) => document.getElementById(id);
  const esc = (s) => String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const KEY = 'bf.nfl.pickem.v1';
  const load = () => { try { return JSON.parse(localStorage.getItem(KEY) || '{}'); } catch { return {}; } };
  const save = (p) => { try { localStorage.setItem(KEY, JSON.stringify(p)); } catch { /* private mode */ } };
  const reduced = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
  let data = null;

  // ---------- countdown ----------
  function countdown() {
    const next = (data.upcoming || []).filter((g) => Date.parse(g.kickoff) > Date.now()).sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff))[0];
    const box = $('kickoff');
    if (!next) { box.hidden = true; return; }
    box.hidden = false;
    $('kickoff-game').textContent = `${next.away_team} @ ${next.home_team}`;
    const ms = Date.parse(next.kickoff) - Date.now();
    const d = Math.floor(ms / 86400000), h = Math.floor(ms / 3600000) % 24, m = Math.floor(ms / 60000) % 60;
    $('kickoff-clock').textContent = ms < 60000 ? 'Kicking off now' : d ? `${d}d ${h}h ${m}m` : h ? `${h}h ${m}m` : `${m} min`;
  }

  // ---------- Beat the model ----------
  const pickOf = (g) => g.final || g.current || g.prediction || null;
  function score(picks) {
    let you = 0, youN = 0, model = 0;
    for (const g of data.season_games || []) {
      const mine = picks[g.game_id];
      if (!mine || g.status !== 'final' || g.home_score == null) continue;
      const winner = g.home_score > g.away_score ? g.home_team : g.away_score > g.home_score ? g.away_team : 'TIE';
      youN++;
      if (mine === winner) you++;
      if (g.pick && g.pick.predicted_winner === winner) model++;
    }
    return { you, youN, model };
  }

  function renderPickem() {
    const picks = load();
    const list = $('pickem-list');
    const games = (data.upcoming || []).slice().sort((a, b) => Date.parse(a.kickoff) - Date.parse(b.kickoff));
    if (!games.length) { list.innerHTML = '<p class="stamp">No upcoming games right now. Check back when next week\'s schedule posts.</p>'; return; }
    list.innerHTML = games.map((g) => {
      const locked = Date.parse(g.kickoff) <= Date.now();
      const mine = picks[g.game_id];
      const p = pickOf(g);
      const ph = p && typeof p.home_win_probability === 'number' ? p.home_win_probability : null;
      const modelLine = mine && p && p.predicted_winner
        ? `<span class="pk-model ${p.predicted_winner === mine ? 'agree' : 'disagree'}">Model: ${esc(p.predicted_winner)} ${ph === null ? '' : Math.round((p.predicted_winner === g.home_team ? ph : 1 - ph) * 100) + '%'} · ${p.predicted_winner === mine ? 'you agree' : 'you\'re going against it'}</span>`
        : `<span class="pk-model">${locked ? 'Locked at kickoff' : 'Pick to see the model\'s call'}</span>`;
      const when = new Date(g.kickoff).toLocaleString(undefined, { weekday: 'short', hour: 'numeric', minute: '2-digit' });
      const btn = (team, name) => `<button type="button" class="pk-team${mine === team ? ' on' : ''}" data-game="${esc(g.game_id)}" data-team="${esc(team)}" aria-pressed="${mine === team}" ${locked ? 'disabled' : ''}>
        <b>${esc(team)}</b><small>${esc(name || '')}</small></button>`;
      return `<div class="pk-row${locked ? ' locked' : ''}"><span class="pk-when">${esc(when)}</span>
        <div class="pk-pair">${btn(g.away_team, g.away_name)}<span class="pk-at">@</span>${btn(g.home_team, g.home_name)}</div>${modelLine}</div>`;
    }).join('');
    const s = score(picks);
    const made = Object.keys(picks).length;
    $('pickem-score').textContent = s.youN ? `You ${s.you}-${s.youN - s.you} · Model ${s.model}-${s.youN - s.model}` : made ? `${made} pick${made === 1 ? '' : 's'} in` : 'Make your picks';
  }

  function burst(el) {
    if (reduced) return;
    const r = el.getBoundingClientRect();
    for (let i = 0; i < 14; i++) {
      const s = document.createElement('i');
      s.className = 'confetti';
      s.style.left = `${r.left + r.width / 2}px`;
      s.style.top = `${r.top + r.height / 2}px`;
      s.style.setProperty('--dx', `${(Math.random() - 0.5) * 220}px`);
      s.style.setProperty('--dy', `${-60 - Math.random() * 140}px`);
      s.style.setProperty('--rot', `${Math.random() * 720 - 360}deg`);
      s.style.background = ['#ff6a1a', '#d32f3a', '#facc15', '#ffffff'][i % 4];
      document.body.appendChild(s);
      s.addEventListener('animationend', () => s.remove());
    }
  }

  document.addEventListener('click', (e) => {
    const b = e.target.closest('.pk-team');
    if (!b || b.disabled) return;
    const picks = load();
    const id = b.dataset.game;
    picks[id] = picks[id] === b.dataset.team ? undefined : b.dataset.team;
    if (!picks[id]) delete picks[id]; else burst(b);
    save(picks);
    renderPickem();
    document.querySelector(`.pk-team[data-game="${CSS.escape(id)}"][data-team="${CSS.escape(b.dataset.team)}"]`)?.focus();
  });

  // ---------- Fierce Baller ----------
  const start = $('play-start');
  if (start) start.addEventListener('click', () => {
    const f = document.createElement('iframe');
    f.src = '/app/#play';
    f.title = 'Fierce Baller football game';
    f.className = 'play-iframe';
    f.allow = 'fullscreen; autoplay';
    start.replaceWith(f);
    f.addEventListener('load', () => f.focus(), { once: true });
  });

  fetch('/nfl/data.json').then((r) => (r.ok ? r.json() : Promise.reject(r.status))).then((d) => {
    data = d;
    countdown(); renderPickem();
    setInterval(() => { countdown(); }, 30000);
    setInterval(renderPickem, 60000);
  }).catch(() => {
    const l = $('pickem-list');
    if (l) l.innerHTML = '<p class="stamp">Picks could not be loaded right now.</p>';
  });
})();
