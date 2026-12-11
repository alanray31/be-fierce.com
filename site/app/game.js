// Fierce Baller: an original retro-style football game for phones and computers. No libraries.
// Offense (you, red) drives up the field; on defense you control the gold-ringed linebacker.
// Touch: drag anywhere to move, tap to throw (offense) or tackle (defense).
// Keyboard: arrow keys or WASD to move, Space to throw / tackle / break free, Shift for a speed burst.
(() => {
  'use strict';
  const W = 180, H = 320;                 // internal pixels (9:16), scaled up crisp
  const S = W / 53.3;                     // pixels per yard
  const GOAL = 110, OWN_GOAL = 10, MID = 26.65;
  const QUARTER = 180;                    // seconds of game clock per quarter
  const LEVELS = {
    rookie: { name: 'Rookie', def: 6.4, mash: 4, cpuRun: 6.9, mates: 6.3, mateTackle: 0.42, dive: 0.85, juke: 0.2 },
    pro: { name: 'Pro', def: 6.8, mash: 6, cpuRun: 7.4, mates: 6.2, mateTackle: 0.3, dive: 0.7, juke: 0.32 },
    fierce: { name: 'Fierce', def: 7.3, mash: 7, cpuRun: 7.8, mates: 6.0, mateTackle: 0.22, dive: 0.55, juke: 0.42 },
  };
  const C = {
    grassA: '#2f8f3a', grassB: '#2a8034', line: '#e9f5e9', red: '#d0202f', redDark: '#7d0f19',
    blue: '#1f3b8f', blueDark: '#0e1c45', ball: '#8b4a1c', gold: '#facc15', ink: '#0b0f1a',
  };

  const $ = (s) => document.querySelector(s);
  const canvas = $('#field'), ctx = canvas.getContext('2d');
  canvas.width = W; canvas.height = H;
  const ui = $('#overlay'), hud = $('#hud'), hint = $('#hint');
  const stick = $('#stick'), knob = $('#stick i');
  const btnAct = $('#btn-burst');

  // ---------- sound (Web Audio, generated; nothing to download) ----------
  let ac = null, muted = localStorage.getItem('fb.muted') === '1';
  function audio() {
    if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { ac = null; } }
    if (ac && ac.state === 'suspended') ac.resume();
    return ac;
  }
  function tone(f, d = 0.1, type = 'square', vol = 0.05, slide = 0, at = 0) {
    const a = !muted && audio(); if (!a) return;
    const t = a.currentTime + at, o = a.createOscillator(), g = a.createGain();
    o.type = type; o.frequency.setValueAtTime(f, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(slide, t + d);
    g.gain.setValueAtTime(vol, t); g.gain.exponentialRampToValueAtTime(0.0001, t + d);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + d + 0.02);
  }
  function noise(d = 0.2, vol = 0.08, freq = 900) {
    const a = !muted && audio(); if (!a) return;
    const n = a.sampleRate * d, buf = a.createBuffer(1, n, a.sampleRate), ch = buf.getChannelData(0);
    for (let i = 0; i < n; i++) ch[i] = (Math.random() * 2 - 1) * (1 - i / n);
    const src = a.createBufferSource(), f = a.createBiquadFilter(), g = a.createGain();
    f.type = 'lowpass'; f.frequency.value = freq; g.gain.value = vol;
    src.buffer = buf; src.connect(f).connect(g).connect(a.destination); src.start();
  }
  const sfx = {
    hut: () => { tone(160, 0.08, 'square', 0.06); tone(150, 0.08, 'square', 0.06, 0, 0.14); },
    whistle: () => { tone(2900, 0.25, 'square', 0.025); tone(3100, 0.25, 'square', 0.02, 0, 0.03); },
    hit: () => { noise(0.18, 0.14, 500); tone(90, 0.12, 'triangle', 0.09, 45); },
    mash: () => tone(520 + Math.random() * 200, 0.04, 'square', 0.03),
    burst: () => tone(300, 0.15, 'sawtooth', 0.03, 900),
    dive: () => tone(420, 0.12, 'sawtooth', 0.035, 160),
    throw: () => tone(700, 0.2, 'triangle', 0.04, 1200),
    catch: () => tone(880, 0.06, 'square', 0.04),
    bad: () => tone(220, 0.3, 'square', 0.04, 110),
    td: () => { [523, 659, 784, 1047, 784, 1047].forEach((f, i) => tone(f, 0.16, 'square', 0.05, 0, i * 0.13)); noise(1.2, 0.05, 1600); },
    crowd: () => noise(0.9, 0.04, 1400),
    first: () => { tone(660, 0.08, 'square', 0.04); tone(990, 0.1, 'square', 0.04, 0, 0.09); },
  };
  const buzz = (ms) => {
    const first = Array.isArray(ms) ? ms[0] : ms;
    try {
      if (window.FBNative) window.webkit.messageHandlers.fb.postMessage({ type: 'haptic', ms: first });
      else if (navigator.vibrate) navigator.vibrate(ms);
    } catch { /* not supported */ }
  };

  // ---------- input: drag anywhere to move, tap to act; arrows/WASD + Space on a keyboard ----------
  const input = { x: 0, y: 0, keys: new Set(), id: null, sx: 0, sy: 0, t0: 0, moved: 0, mode: 'touch' };
  const stage = $('#stage');
  stage.addEventListener('pointerdown', (e) => {
    audio();
    if (e.target.closest('button, a, .overlay')) return;
    input.mode = e.pointerType === 'mouse' ? 'mouse' : 'touch';
    if (game.state === 'struggle') { mash(); return; }
    if (input.id !== null) { tapAt(e); return; } // a second finger taps while the first one steers
    const r = stage.getBoundingClientRect();
    input.id = e.pointerId; input.sx = e.clientX; input.sy = e.clientY; input.t0 = performance.now(); input.moved = 0;
    stick.style.left = `${e.clientX - r.left}px`; stick.style.top = `${e.clientY - r.top}px`;
    stage.setPointerCapture(e.pointerId);
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerId !== input.id) return;
    let dx = e.clientX - input.sx, dy = e.clientY - input.sy;
    const m = Math.hypot(dx, dy), max = 44;
    input.moved = Math.max(input.moved, m);
    if (input.moved > 10) stick.classList.add('on');
    if (m > max) { dx *= max / m; dy *= max / m; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    input.x = Math.abs(dx) < 6 ? 0 : dx / max; input.y = Math.abs(dy) < 6 ? 0 : dy / max;
  });
  const release = (e) => {
    if (e.pointerId !== input.id) return;
    const quick = performance.now() - input.t0 < 280 && input.moved < 12;
    input.id = null; input.x = input.y = 0; knob.style.transform = ''; stick.classList.remove('on');
    if (quick && e.type === 'pointerup') tapAt(e);
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  btnAct.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); audio(); action(); });

  addEventListener('keydown', (e) => {
    if (!window.FB || !FB.visible || (e.target && e.target.closest && e.target.closest('input, textarea, select'))) return;
    if (!game.active && game.state !== 'over' && game.state !== 'title' && game.state !== 'howto') return;
    const k = e.key.toLowerCase();
    if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
    if (e.repeat && k !== ' ') return;
    input.keys.add(k); input.mode = 'keys'; audio();
    if (!ui.hidden) {
      const pick = ui.querySelector(`[data-key="${k}"]`); if (pick) { pick.click(); return; }
      if ((k === 'enter' || k === ' ') && !e.repeat) { const b = ui.querySelector('[data-default]'); if (b) { b.click(); return; } }
    }
    if (k === ' ') { if (game.state === 'struggle') mash(); else if (!e.repeat) action(); }
    if (k === 'shift' || k === 'b') burst();
    if (k === 'z') throwTo(0);
    if (k === 'x') throwTo(1);
  });
  addEventListener('keyup', (e) => input.keys.delete(e.key.toLowerCase()));
  function moveVector() {
    let x = input.x, y = input.y;
    const k = input.keys;
    if (k.has('arrowleft') || k.has('a')) x = -1;
    if (k.has('arrowright') || k.has('d')) x = 1;
    if (k.has('arrowup') || k.has('w')) y = -1;
    if (k.has('arrowdown') || k.has('s')) y = 1;
    const m = Math.hypot(x, y); return m > 1 ? [x / m, y / m] : [x, y];
  }

  // ---------- game state ----------
  const game = {
    active: false, state: 'idle', side: 'off', level: LEVELS.pro, levelKey: 'pro', practice: false, possessions: 0,
    you: 0, cpu: 0, quarter: 1, clock: QUARTER, los: 25, down: 1, toGo: 10, players: [],
    carrier: null, me: null, ball: null, passable: false, receivers: [], camY: 25, anchor: 0.66, shake: 0, particles: [],
    struggle: null, banner: null, stats: { yards: 0, tds: 0, broken: 0, tackles: 0, sacks: 0 }, t: 0,
  };

  function newGame(levelKey, practice) {
    Object.assign(game, {
      active: true, level: LEVELS[levelKey], levelKey, practice, you: 0, cpu: 0, quarter: 1, clock: QUARTER, possessions: 0,
      stats: { yards: 0, tds: 0, broken: 0, tackles: 0, sacks: 0 }, particles: [],
    });
    startOffense(25);
  }

  const yardText = (y) => (y === 60 ? 'MIDFIELD' : y < 60 ? `YOUR ${y - 10}` : `CPU ${110 - y}`);
  const clockText = (s) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
  const ordinal = (n) => ['1st', '2nd', '3rd', '4th'][n - 1];
  const goalToGo = () => (game.side === 'off' ? game.los + game.toGo >= GOAL : game.los - game.toGo <= OWN_GOAL);
  function drawHud() {
    const dd = `${ordinal(game.down)} &amp; ${goalToGo() ? 'Goal' : game.toGo} · ${yardText(Math.round(game.los))}`;
    hud.innerHTML = `<div class="sb"><b class="you">YOU ${game.you}</b><span>Q${Math.min(game.quarter, 4)} ${clockText(game.clock)}</span><b class="cpu">CPU ${game.cpu}</b></div>`
      + `<div class="dd"><em class="${game.side}">${game.side === 'off' ? 'OFFENSE' : 'DEFENSE'}</em>${game.practice ? ' PRACTICE ·' : ''} ${dd}</div>`;
  }

  function overlay(html) { ui.innerHTML = html; ui.hidden = !html; }

  // ---------- hints and the action button: always say what to do next ----------
  const keyName = () => input.mode === 'keys';
  function refreshControls() {
    const live = game.state === 'live' || game.state === 'struggle';
    let label = '', tip = '';
    if (game.state === 'struggle') { label = 'MASH!'; tip = keyName() ? 'Wrapped up! Tap SPACE fast to break free' : 'Wrapped up! Tap fast to break free'; }
    else if (game.state === 'live' && game.side === 'off') {
      if (game.passable) { label = 'THROW'; tip = keyName() ? 'Arrows to move · SPACE throws to the open receiver' : 'Tap a receiver to throw · drag to move'; }
      else if (game.carrier) { label = 'BURST'; tip = keyName() ? 'Arrows to run · SPACE or SHIFT for a speed burst' : 'Drag to run · BURST for speed'; }
      else tip = 'Ball in the air…';
    } else if (game.state === 'live' && game.side === 'def') {
      label = 'TACKLE'; tip = keyName() ? 'Arrows to chase · SPACE to dive and tackle' : 'Drag to chase · tap to dive and tackle';
    }
    btnAct.hidden = !live || !label; btnAct.textContent = label;
    btnAct.className = `burst${label === 'MASH!' ? ' mash' : ''}${label === 'TACKLE' ? ' tackle' : ''}${label === 'THROW' ? ' throw' : ''}`;
    if (hint) { hint.textContent = tip; hint.hidden = !live || !tip; }
  }

  function action() {
    if (game.state === 'struggle') return mash();
    if (game.state !== 'live') return;
    if (game.side === 'def') return dive();
    if (game.passable) return throwTo(openReceiver());
    burst();
  }

  function tapAt(e) {
    if (game.state === 'struggle') return mash();
    if (game.state !== 'live') return;
    if (game.side === 'def') return dive(e);
    if (game.passable) {
      const r = stage.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width * W, py = (e.clientY - r.top) / r.height * H;
      let best = -1, bd = 34;
      game.receivers.forEach((w, i) => { const [sx, sy] = toScreen(w.x, w.y); const d = Math.hypot(sx - px, sy - py); if (d < bd) { bd = d; best = i; } });
      return throwTo(best >= 0 ? best : openReceiver());
    }
    burst();
  }

  // ---------- offense ----------
  function startOffense(los) {
    game.side = 'off'; game.los = Math.max(OWN_GOAL + 1, Math.min(GOAL - 1, Math.round(los))); game.down = 1; game.toGo = Math.min(10, GOAL - game.los);
    game.possessions++; playSelect();
  }

  function playSelect() {
    game.state = 'select'; game.passable = false; refreshControls();
    formation('off', 'run'); drawHud();
    const fourth = game.down === 4, fgDist = GOAL - game.los + 17, canFg = fgDist <= 52;
    const kickBtn = fourth ? `<button data-key="3" class="pick kick" data-play="kick">3 · ${canFg ? `FIELD GOAL<small>${fgDist} yards</small>` : 'PUNT<small>flip the field</small>'}</button>` : '';
    overlay(`<div class="menu"><p class="side off">YOUR BALL</p><h2>${ordinal(game.down)} &amp; ${goalToGo() ? 'Goal' : game.toGo}</h2><p>Pick a play</p>
      <div class="plays"><button data-key="1" class="pick" data-play="run" data-default>1 · RUN<small>drag to run</small></button>
      <button data-key="2" class="pick" data-play="pass">2 · PASS<small>tap a receiver or press SPACE</small></button>${kickBtn}</div></div>`);
    ui.querySelectorAll('[data-play]').forEach((b) => b.addEventListener('click', () => {
      const p = b.dataset.play; overlay('');
      if (p === 'kick') kick(canFg, fgDist); else snap(p);
    }));
  }

  function person(team, role, x, y, speed) {
    return { team, role, x, y, vx: 0, vy: 0, speed, engaged: 0, down: 0, n: (Math.random() * 89 + 10) | 0 };
  }

  // side 'off': you (team o) attack upward. side 'def': CPU (team o) attacks downward; you control one defender.
  function formation(side, play) {
    const L = game.los, lv = game.level, P = [], dir = side === 'off' ? 1 : -1;
    for (let i = -2; i <= 2; i++) P.push(person('o', 'ol', MID + i * 2.2, L - dir, 5.5));
    const pass = play === 'pass';
    const back = person('o', pass ? 'qb' : 'rb', MID, L - dir * (pass ? 4 : 6), side === 'off' ? (pass ? 6.4 : 7.1) : lv.cpuRun);
    const wr1 = person('o', 'wr', 7, L - dir, 7.0), wr2 = person('o', 'wr', 46.3, L - dir, 7.0);
    wr1.route = 'go'; wr2.route = 'slant'; P.push(back, wr1, wr2);
    const ds = side === 'off' ? lv.def : lv.mates;
    for (let i = 0; i < 4; i++) P.push(person('d', 'dl', MID - 4.5 + i * 3, L + dir * 1.2, ds * 0.86));
    const lb1 = person('d', 'lb', MID - 6, L + dir * 5, ds), lb2 = person('d', 'lb', MID + 6, L + dir * 5, ds);
    const cb1 = person('d', 'cb', 7, L + dir * 7, ds * 1.02), cb2 = person('d', 'cb', 46.3, L + dir * 7, ds * 1.02);
    cb1.cover = wr1; cb2.cover = wr2; P.push(lb1, lb2, cb1, cb2, person('d', 'fs', MID, L + dir * 15, ds * 1.05));
    game.players = P; game.receivers = [wr1, wr2]; game.ball = null; game.struggle = null;
    game.burstT = 0; game.burstCd = 0; game.invuln = 0; game.diveT = 0; game.diveCd = 0;
    if (side === 'off') { game.carrier = back; game.me = null; game.anchor = 0.66; game.camY = L + 2; }
    else { game.carrier = pass ? null : back; game.qb = back; game.me = lb1; lb1.speed = 6.8; lb1.x = MID - 3; game.anchor = 0.42; game.camY = L - 4; }
    game.play = play;
  }

  function snap(play) {
    formation(game.side, play);
    game.state = 'presnap'; game.t = 0; game.banner = { text: 'READY', t: 0.6 }; refreshControls();
    setTimeout(() => {
      if (game.state !== 'presnap') return;
      sfx.hut(); game.banner = { text: 'HUT!', t: 0.4 }; game.state = 'live'; game.t = 0;
      game.passable = game.side === 'off' && play === 'pass';
      if (game.side === 'def' && play === 'pass') game.carrier = game.qb;
      refreshControls();
    }, 650);
  }

  function burst() {
    if (game.state !== 'live' || game.side !== 'off' || !game.carrier || game.passable || game.burstCd > 0) return;
    game.burstT = 0.6; game.burstCd = 3; sfx.burst(); buzz(15);
  }

  function openReceiver() {
    const defs = game.players.filter((q) => q.team === 'd');
    const room = (w) => Math.min(...defs.map((d) => dist(d, w)));
    return room(game.receivers[0]) >= room(game.receivers[1]) ? 0 : 1;
  }

  function throwTo(i) {
    if (game.state !== 'live' || !game.passable || game.side !== 'off') return;
    launch(game.carrier, game.receivers[i]);
    game.passable = false; game.carrier = null; refreshControls();
  }
  function launch(from, w) {
    const lead = 0.55, tx = w.x + w.vx * lead, ty = w.y + w.vy * lead;
    const time = Math.max(0.35, Math.hypot(tx - from.x, ty - from.y) / 26);
    game.ball = { x0: from.x, y0: from.y, x: from.x, y: from.y, tx, ty, t: 0, time, to: w, h: 0 }; sfx.throw();
  }

  function mash() {
    const s = game.struggle; if (!s) return;
    s.taps++; sfx.mash(); buzz(8);
    if (s.taps >= s.need) {
      s.by.down = 1.4; s.by.engaged = 0; game.invuln = 0.6; game.struggle = null; game.state = 'live';
      game.stats.broken++; game.banner = { text: 'BROKE FREE!', t: 0.8 }; game.shake = 4; sfx.crowd(); refreshControls();
    }
  }

  // ---------- defense ----------
  function startDefense(cpuLos) {
    game.side = 'def'; game.los = Math.max(OWN_GOAL + 3, Math.min(GOAL - 3, Math.round(cpuLos)));
    game.down = 1; game.toGo = Math.min(10, game.los - OWN_GOAL); game.possessions++; defReady();
  }

  function defReady() {
    game.state = 'ready'; refreshControls(); formation('def', 'run'); drawHud();
    if (game.down === 4) { // the CPU decides on 4th down
      const fgDist = game.los - OWN_GOAL + 17;
      if (fgDist <= 48) return cpuKick(true, fgDist);
      if (game.toGo > 2) return cpuKick(false);
    }
    overlay(`<div class="menu"><p class="side def">CPU BALL · YOU'RE ON DEFENSE</p><h2>${ordinal(game.down)} &amp; ${goalToGo() ? 'Goal' : game.toGo}</h2>
      <p>You are the <b class="gold">gold-ringed</b> linebacker. Stop the ball carrier.</p>
      <button class="go" data-default>READY</button></div>`);
    ui.querySelector('.go').addEventListener('click', () => { overlay(''); snap(Math.random() < 0.38 ? 'pass' : 'run'); });
  }

  function dive(e) {
    const me = game.me;
    if (!me || game.diveCd > 0 || me.down > 0) return;
    const [mx, my] = moveVector(); let fx = mx, fy = -my;
    const target = game.carrier || (game.ball && game.ball.to);
    if (e && !mx && !my) { // tap: dive toward where you tapped
      const r = stage.getBoundingClientRect();
      const px = (e.clientX - r.left) / r.width * W, py = (e.clientY - r.top) / r.height * H;
      const [sx, sy] = toScreen(me.x, me.y); fx = px - sx; fy = -(py - sy);
    } else if (!mx && !my && target) { fx = target.x - me.x; fy = target.y - me.y; }
    const m = Math.hypot(fx, fy) || 1;
    me.dvx = fx / m * me.speed * 1.75; me.dvy = fy / m * me.speed * 1.75;
    game.diveT = 0.35; game.diveCd = 1.1; game.diveRoll = Math.random(); sfx.dive(); buzz(15);
    const c = game.carrier; // runners sometimes juke a diving tackler
    if (c && c.role !== 'qb' && dist(c, me) < 4 && Math.random() < game.level.juke) { c.jukeT = 0.35; c.jukeX = c.x < me.x ? -1 : 1; }
  }

  function cpuThinkThrow() {
    const qb = game.qb;
    if (game.ball || game.carrier !== qb || game.t < 1.4 + (qb.n % 6) / 10) return;
    const defs = game.players.filter((q) => q.team === 'd' && q.down <= 0);
    const room = (w) => Math.min(...defs.map((d) => dist(d, w)));
    const w = room(game.receivers[0]) >= room(game.receivers[1]) ? game.receivers[0] : game.receivers[1];
    launch(qb, w); game.carrier = null;
  }

  // ---------- simulation ----------
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function nearest(list, p) {
    let best = null, bd = Infinity;
    for (const q of list) { const d = dist(p, q); if (d < bd) { bd = d; best = q; } }
    return best;
  }

  function step(dt) {
    game.t += dt;
    if (game.banner && (game.banner.t -= dt) <= 0) game.banner = null;
    game.shake = Math.max(0, game.shake - dt * 20);
    game.particles = game.particles.filter((p) => (p.t -= dt) > 0);
    game.particles.forEach((p) => { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 30 * dt; });
    if (game.state === 'struggle') { if ((game.struggle.t -= dt) <= 0) tackled(); return; }
    if (game.state !== 'live') return;
    if (game.side === 'off') stepOffense(dt); else stepDefense(dt);
    const focus = game.carrier || (game.ball && { y: game.ball.y }) || game.me;
    if (focus) game.camY += (focus.y - game.camY) * Math.min(1, dt * 5);
  }

  function moveToward(p, tx, ty, sp, dt) {
    const dx = tx - p.x, dy = ty - p.y, m = Math.hypot(dx, dy) || 1, v = Math.min(sp, m / dt);
    p.vx = dx / m * v; p.vy = dy / m * v; p.x += p.vx * dt; p.y += p.vy * dt;
  }
  function flyBall(dt) {
    const b = game.ball; if (!b) return null;
    b.t += dt; const k = Math.min(1, b.t / b.time);
    b.x = b.x0 + (b.tx - b.x0) * k; b.y = b.y0 + (b.ty - b.y0) * k; b.h = Math.sin(k * Math.PI) * 4;
    return k >= 1 ? b : null;
  }

  function stepOffense(dt) {
    game.burstT = Math.max(0, game.burstT - dt); game.burstCd = Math.max(0, game.burstCd - dt); game.invuln = Math.max(0, game.invuln - dt);
    const car = game.carrier, P = game.players;
    if (car) {
      const [mx, my] = moveVector(), sp = car.speed * (game.burstT > 0 ? 1.4 : 1);
      car.vx = mx * sp; car.vy = -my * sp;
      if (!mx && !my && car.role === 'rb') car.vy = sp * 0.35; // backs keep drifting forward
      car.x += car.vx * dt; car.y += car.vy * dt;
      if (game.passable && car.y > game.los) { game.passable = false; refreshControls(); }
    }
    const landed = flyBall(dt); if (landed) return catchOffense(landed);
    for (const p of P) {
      if (p === car) continue;
      if (p.down > 0) { p.down -= dt; p.vx = p.vy = 0; continue; }
      if (p.engaged > 0) { p.engaged -= dt; continue; }
      const free = P.filter((q) => q.team === 'd' && q.engaged <= 0 && q.down <= 0);
      if (p.team === 'o') {
        if (p.role === 'ol') {
          const t = nearest(free.filter((q) => q.y - p.y < 6), p);
          if (t && dist(p, t) < 1.2) { p.engaged = t.engaged = 0.7 + Math.random() * 0.8; continue; }
          moveToward(p, t ? t.x : p.x, t ? t.y : p.y + 1, 5.2, dt);
        } else if (p.role === 'wr') {
          let tx = p.x, ty = p.y + 6;
          if (p.route === 'slant' && p.y - game.los > 4) { tx = p.x - 5; ty = p.y + 4; }
          if (!game.ball && !game.passable) {
            const t = nearest(free.filter((q) => q.y - p.y < 8), p);
            if (t) { if (dist(p, t) < 1.2) { p.engaged = t.engaged = 0.8; continue; } tx = t.x; ty = t.y; }
          }
          moveToward(p, tx, ty, p.speed, dt);
        }
      } else {
        const chase = car || (game.ball && game.ball.to);
        let tx = p.x, ty = p.y, sp = p.speed;
        if (p.cover && game.passable) { tx = p.cover.x + (p.cover.x < MID ? 1 : -1); ty = p.cover.y + 1.5; }
        else if (game.ball && (p.role === 'cb' || p.role === 'fs')) { tx = game.ball.tx; ty = game.ball.ty; }
        else if (chase) { const lead = Math.min(1.1, dist(p, chase) / sp); tx = chase.x + chase.vx * lead; ty = chase.y + chase.vy * lead; }
        if (p.role === 'dl' && game.t < 0.25) sp *= 0.3;
        moveToward(p, tx, ty, sp, dt);
      }
    }
    if (!car) return;
    if (game.invuln <= 0) {
      for (const p of P) {
        if (p.team !== 'd' || p.engaged > 0 || p.down > 0 || dist(p, car) >= 1.05) continue;
        if (car.role === 'qb' && game.passable) { game.banner = { text: 'SACKED', t: 1 }; sfx.hit(); buzz(60); return endOffense(car.y, 'Sacked'); }
        const near = P.filter((q) => q.team === 'd' && q.down <= 0 && dist(q, car) < 2.2).length;
        game.state = 'struggle'; game.struggle = { by: p, t: 0.95, taps: 0, need: game.level.mash + (near - 1) * 2 };
        game.shake = 3; sfx.hit(); buzz(30); refreshControls(); return;
      }
    }
    if (car.x < 0.4 || car.x > 52.9) return endOffense(car.y, 'Out of bounds');
    if (car.y >= GOAL) return touchdown();
  }

  function catchOffense(b) {
    const w = b.to, defs = game.players.filter((q) => q.team === 'd' && q.down <= 0);
    const close = Math.min(...defs.map((d) => Math.hypot(d.x - b.tx, d.y - b.ty)));
    const reach = Math.hypot(w.x - b.tx, w.y - b.ty);
    game.ball = null;
    if (reach > 3.2) return incomplete('Overthrown');
    if (close < 1.3 && Math.random() < 0.38) return intercepted(b.ty);
    if (close < 2.6 && Math.random() < 0.42) return incomplete('Broken up');
    w.x = b.tx; w.y = b.ty; game.carrier = w; w.speed = 7.1; game.banner = { text: 'CAUGHT!', t: 0.6 }; sfx.catch(); buzz(12); refreshControls();
  }

  function stepDefense(dt) {
    game.diveT = Math.max(0, game.diveT - dt); game.diveCd = Math.max(0, game.diveCd - dt);
    const P = game.players, me = game.me, lv = game.level;
    if (game.play === 'pass') cpuThinkThrow();
    const car = game.carrier;
    // you
    if (me.down > 0) { me.down -= dt; me.vx = me.vy = 0; }
    else if (game.diveT > 0) { me.vx = me.dvx; me.vy = me.dvy; me.x += me.vx * dt; me.y += me.vy * dt; if (game.diveT <= dt) me.down = 0.5; }
    else { const [mx, my] = moveVector(); me.vx = mx * me.speed; me.vy = -my * me.speed; me.x += me.vx * dt; me.y += me.vy * dt; me.engaged = 0; }
    me.x = Math.max(0.5, Math.min(52.8, me.x));

    const landed = flyBall(dt); if (landed) return catchDefense(landed);

    const reds = P.filter((q) => q.team === 'd');
    for (const p of P) {
      if (p === car || p === me) continue;
      if (p.down > 0) { p.down -= dt; p.vx = p.vy = 0; continue; }
      if (p.engaged > 0) { p.engaged -= dt; continue; }
      if (p.team === 'o') {
        if (p.role === 'ol') {
          const t = nearest(reds.filter((q) => q !== me && q.engaged <= 0 && q.down <= 0 && p.y - q.y < 6), p);
          if (t && dist(p, t) < 1.2) { p.engaged = t.engaged = 0.6 + Math.random() * 0.7; continue; }
          moveToward(p, t ? t.x : p.x, t ? t.y : p.y - 1, 5.2, dt);
        } else if (p.role === 'wr') {
          let tx = p.x, ty = p.y - 6;
          if (p.route === 'slant' && game.los - p.y > 4) { tx = p.x - 5; ty = p.y - 4; }
          moveToward(p, tx, ty, p.speed, dt);
        }
      } else {
        const chase = car || (game.ball && game.ball.to);
        let tx = p.x, ty = p.y, sp = p.speed;
        if (p.cover && game.play === 'pass' && !game.ball && car === game.qb) { tx = p.cover.x; ty = p.cover.y - 1.5; }
        else if (game.ball && (p.role === 'cb' || p.role === 'fs')) { tx = game.ball.tx; ty = game.ball.ty; }
        else if (chase) { const lead = Math.min(1, dist(p, chase) / sp); tx = chase.x + chase.vx * lead; ty = chase.y + chase.vy * lead; }
        if (p.role === 'dl' && game.t < 0.25) sp *= 0.3;
        moveToward(p, tx, ty, sp, dt);
      }
    }
    if (!car) return;
    // CPU ball carrier: head for your goal line, steer away from defenders
    if (car.role !== 'qb') {
      let vx = 0, vy = -1;
      for (const d of reds) {
        if (d.down > 0 || d.engaged > 0) continue;
        const dx = car.x - d.x, dy = car.y - d.y, dd = Math.hypot(dx, dy);
        if (dd < 7 && dy > -2) { vx += dx / (dd * dd) * 3.2; vy += Math.min(0, dy) / (dd * dd); }
      }
      if (car.x < 4) vx += 0.6;
      if (car.x > 49) vx -= 0.6;
      if (car.jukeT > 0) { car.jukeT -= dt; vx += car.jukeX * 2.5; }
      const m = Math.hypot(vx, vy) || 1, sp = car.speed;
      car.vx = vx / m * sp; car.vy = vy / m * sp; car.x += car.vx * dt; car.y += car.vy * dt;
    }
    // tackles: a dive usually works (less on harder levels), a plain hit sometimes, teammates sometimes miss
    for (const d of reds) {
      if (d.down > 0 || d.engaged > 0) continue;
      const dd = dist(d, car);
      if (d === me) {
        const diving = game.diveT > 0 && dd < 1.3;
        if ((diving && game.diveRoll < lv.dive) || (!diving && dd < 0.95 && Math.random() < 0.4)) {
          game.stats.tackles++; if (car.role === 'qb') game.stats.sacks++;
          game.banner = { text: car.role === 'qb' ? 'SACK!' : 'BIG HIT!', t: 1 }; game.shake = 5; sfx.hit(); sfx.crowd(); buzz(50);
          return endDefense(car.y, car.role === 'qb' ? 'You sacked the QB' : 'You made the tackle');
        }
        if (diving || dd < 0.95) { me.down = 0.8; game.diveT = 0; game.banner = { text: car.jukeT > 0 ? 'JUKED!' : 'MISSED', t: 0.7 }; }
      } else if (dd < 1.0) {
        if (Math.random() < lv.mateTackle) { sfx.hit(); buzz(30); return endDefense(car.y, car.role === 'qb' ? 'Sacked by a teammate' : 'Tackled'); }
        d.down = 0.9;
      }
    }
    if (car.x < 0.4 || car.x > 52.9) return endDefense(car.y, 'Out of bounds');
    if (car.y <= OWN_GOAL) return cpuTouchdown();
  }

  function catchDefense(b) {
    const w = b.to, reds = game.players.filter((q) => q.team === 'd' && q.down <= 0);
    const near = (p) => Math.hypot(p.x - b.tx, p.y - b.ty);
    const meNear = near(game.me), close = Math.min(...reds.map(near));
    game.ball = null;
    if (meNear < 1.6 && Math.random() < 0.55) {
      game.state = 'dead'; refreshControls(); game.stats.tackles++; game.banner = { text: 'PICKED OFF!', t: 1.2 }; sfx.td(); buzz([30, 30, 60]);
      return result('INTERCEPTION! Your ball.', () => startOffense(b.ty), 1400);
    }
    if (close < 1.3 && Math.random() < 0.3) { game.state = 'dead'; refreshControls(); sfx.crowd(); return result('INTERCEPTED by your defense! Your ball.', () => startOffense(b.ty)); }
    if (close < 2.4 && Math.random() < 0.45) { sfx.crowd(); return endDefense(game.los, 'Pass broken up', true); }
    if (Math.hypot(w.x - b.tx, w.y - b.ty) > 3.2) return endDefense(game.los, 'Incomplete', true);
    w.x = b.tx; w.y = b.ty; w.speed = game.level.cpuRun; game.carrier = w; sfx.catch();
  }

  // ---------- play results ----------
  function tackled() { const car = game.carrier; game.struggle = null; sfx.hit(); buzz(50); game.shake = 5; endOffense(car.y, 'Tackled'); }
  function incomplete(why) { sfx.bad(); endOffense(game.los, `Incomplete · ${why}`, true); }

  function endOffense(spotY, why, noGain) {
    game.state = 'dead'; game.passable = false; refreshControls(); sfx.whistle();
    const spot = Math.max(OWN_GOAL, Math.min(GOAL - 0.5, Math.round(spotY)));
    const gain = noGain ? 0 : spot - game.los;
    game.stats.yards += gain; tick(gain);
    if (spot <= OWN_GOAL && !noGain) { game.cpu += 2; return result(`SAFETY · ${why}`, () => startDefense(85)); }
    let msg = noGain ? why : `${why} · ${gain >= 0 ? '+' : ''}${gain} yd`;
    const firstLine = game.los + game.toGo;
    if (!noGain) game.los = spot;
    if (game.los >= firstLine) { game.down = 1; game.toGo = Math.min(10, GOAL - game.los); msg += ' · FIRST DOWN!'; sfx.first(); }
    else { game.down++; game.toGo = firstLine - game.los; }
    if (game.down > 4) return result(`${msg} · Turnover on downs`, () => startDefense(game.los));
    result(msg, playSelect);
  }

  function celebrate(text) {
    for (let i = 0; i < 60; i++) game.particles.push({ x: Math.random() * W, y: -10 - Math.random() * 40, vx: (Math.random() - 0.5) * 40, vy: Math.random() * 30, t: 2 + Math.random(), c: [C.gold, C.red, '#fff'][i % 3] });
    game.banner = { text, t: 2.2, big: true };
  }
  function touchdown() {
    game.state = 'dead'; game.passable = false; refreshControls();
    const gain = GOAL - game.los; game.stats.yards += gain; game.stats.tds++;
    game.you += 7; sfx.td(); buzz([40, 40, 80]); game.shake = 6; tick(gain); celebrate('TOUCHDOWN!');
    result('TOUCHDOWN! +7 (kick is good)', () => startDefense(85), 2000);
  }
  function intercepted(y) {
    game.state = 'dead'; refreshControls(); sfx.bad(); sfx.whistle(); buzz([30, 30, 30]); tick(0);
    result('INTERCEPTED · CPU ball', () => startDefense(y));
  }
  function kick(fg, fgDist) {
    game.state = 'dead'; tick(0);
    if (fg) {
      const p = Math.max(0.15, Math.min(0.97, 1.32 - fgDist / 52));
      if (Math.random() < p) { game.you += 3; sfx.first(); return result(`FIELD GOAL IS GOOD · ${fgDist} yd`, () => startDefense(85)); }
      sfx.bad(); return result(`Field goal missed · ${fgDist} yd`, () => startDefense(game.los - 7));
    }
    const land = Math.min(GOAL - 10, game.los + 38 + Math.round(Math.random() * 10));
    sfx.whistle(); result(`PUNT · CPU ball at its ${GOAL - land}`, () => startDefense(land));
  }

  function endDefense(spotY, why, noGain) {
    game.state = 'dead'; refreshControls(); sfx.whistle();
    const spot = Math.max(OWN_GOAL + 0.5, Math.min(GOAL, Math.round(spotY)));
    const gain = noGain ? 0 : game.los - spot; tick(gain);
    if (spot >= GOAL && !noGain) { game.you += 2; return result(`SAFETY! +2 · ${why}`, () => startOffense(35)); }
    let msg = noGain ? why : `${why} · CPU ${gain >= 0 ? '+' : ''}${gain} yd`;
    const firstLine = game.los - game.toGo;
    if (!noGain) game.los = spot;
    if (game.los <= firstLine) { game.down = 1; game.toGo = Math.min(10, game.los - OWN_GOAL); msg += ' · CPU first down'; }
    else { game.down++; game.toGo = game.los - firstLine; }
    if (game.down > 4) { sfx.crowd(); return result(`${msg} · STOPPED ON DOWNS! Your ball.`, () => startOffense(game.los)); }
    result(msg, defReady);
  }

  function cpuTouchdown() {
    game.state = 'dead'; refreshControls(); game.cpu += 7; sfx.bad(); sfx.whistle(); tick(game.los - OWN_GOAL);
    result('CPU TOUCHDOWN · +7', () => startOffense(25), 1600);
  }
  function cpuKick(fg, fgDist) {
    game.state = 'dead'; tick(0);
    if (fg) {
      const p = Math.max(0.2, Math.min(0.95, 1.3 - fgDist / 55));
      if (Math.random() < p) { game.cpu += 3; sfx.bad(); return result(`CPU kicks a ${fgDist}-yard field goal`, () => startOffense(25)); }
      sfx.crowd(); return result(`CPU misses a ${fgDist}-yard field goal! Your ball.`, () => startOffense(game.los + 7));
    }
    const land = Math.max(OWN_GOAL + 10, game.los - 38 - Math.round(Math.random() * 10));
    result(`CPU punts · your ball at your ${land - 10}`, () => startOffense(land));
  }

  function tick(gain) { game.clock -= 6 + Math.abs(gain) * 0.5 + Math.random() * 18; }

  function result(text, next, wait = 1300) {
    drawHud(); game.state = 'dead';
    setTimeout(() => {
      if (!game.active) return;
      const changing = next !== playSelect && next !== defReady;
      if (game.practice && changing && game.possessions >= 2) return over(true);
      if (game.clock <= 0 && !advanceQuarter()) return over(false);
      game.state = 'result';
      overlay(`<div class="menu small"><p class="res">${text}</p><button data-default class="go">CONTINUE</button></div>`);
      ui.querySelector('.go').addEventListener('click', () => { overlay(''); next(); });
    }, wait);
  }
  function advanceQuarter() {
    if (game.quarter >= 4) return false;
    game.quarter++; game.clock = QUARTER; game.banner = { text: `QUARTER ${game.quarter}`, t: 1.2 }; return true;
  }

  function over(practice) {
    game.state = 'over'; game.active = false; refreshControls();
    const best = JSON.parse(localStorage.getItem('fb.best') || '{}');
    const margin = game.you - game.cpu, key = game.levelKey;
    const record = !practice && (best[key] === undefined || margin > best[key]);
    if (record) { best[key] = margin; localStorage.setItem('fb.best', JSON.stringify(best)); }
    const s = game.stats;
    const head = practice ? 'Practice over' : margin > 0 ? 'YOU WIN!' : margin < 0 ? 'CPU WINS' : 'TIE GAME';
    if (!practice && margin > 0) sfx.td();
    overlay(`<div class="menu"><h2>${head}</h2><p class="final">YOU ${game.you} – ${game.cpu} CPU</p>
      <ul class="stats"><li><b>${s.yards}</b>yards</li><li><b>${s.tds}</b>TDs</li><li><b>${s.broken}</b>broke free</li><li><b>${s.tackles}</b>tackles</li></ul>
      ${record ? `<p class="rec">New best on ${game.level.name}: ${margin > 0 ? '+' : ''}${margin}</p>` : ''}
      ${practice ? '<p>Liked it? Start your free week for full four-quarter games.</p><a class="go" href="#account" data-default>START FREE WEEK</a>' : '<button class="go" data-default>PLAY AGAIN</button>'}
      <button class="ghost" data-menu>MAIN MENU</button></div>`);
    const again = ui.querySelector('button.go'); if (again) again.addEventListener('click', () => newGame(key, false));
    ui.querySelector('[data-menu]').addEventListener('click', title);
  }

  // ---------- drawing ----------
  function toScreen(x, y) { return [x * S, H * game.anchor - (y - game.camY) * S]; }
  function drawField() {
    const top = game.camY + (H * game.anchor) / S, bottom = game.camY - (H * (1 - game.anchor)) / S;
    ctx.fillStyle = '#1b0d10'; ctx.fillRect(0, 0, W, H); // stands beyond the end zones
    for (let y = Math.floor(bottom / 5) * 5; y < top + 5; y += 5) {
      const [, sy] = toScreen(0, y + 5);
      ctx.fillStyle = (y / 5) % 2 ? C.grassA : C.grassB; ctx.fillRect(0, sy, W, 5 * S + 1);
      if (y < OWN_GOAL || y >= GOAL) { ctx.fillStyle = y < OWN_GOAL ? C.redDark : C.blueDark; ctx.fillRect(0, sy, W, 5 * S + 1); }
    }
    ctx.fillStyle = C.line;
    for (let y = Math.ceil(bottom / 5) * 5; y < top; y += 5) {
      if (y < OWN_GOAL || y > GOAL) continue;
      const [, sy] = toScreen(0, y); ctx.fillRect(0, Math.round(sy), W, 1);
      if (y % 10 === 0 && y > OWN_GOAL && y < GOAL) {
        const n = y <= 60 ? y - 10 : 110 - y; ctx.font = 'bold 9px ui-monospace, monospace'; ctx.textAlign = 'center';
        ctx.globalAlpha = 0.75; ctx.fillText(String(n), 14, sy + 3); ctx.fillText(String(n), W - 14, sy + 3); ctx.globalAlpha = 1;
      }
    }
    for (let y = Math.ceil(bottom); y < top; y++) {
      if (y <= OWN_GOAL || y >= GOAL) continue;
      const [, sy] = toScreen(0, y); ctx.fillRect(W * 0.38, sy, 2, 1); ctx.fillRect(W * 0.62 - 2, sy, 2, 1);
    }
    ctx.font = 'bold 11px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.fillStyle = 'rgba(255,255,255,.85)';
    const [, ez] = toScreen(0, GOAL + 5); ctx.fillText('SCORE HERE', W / 2, ez + 4);
    const [, oz] = toScreen(0, 5); ctx.fillText('DEFEND', W / 2, oz + 4);
    if (game.state !== 'idle' && game.state !== 'title') {
      const [, ls] = toScreen(0, game.los); ctx.fillStyle = '#5fb0ff'; ctx.fillRect(0, ls, W, 1);
      const fd = game.side === 'off' ? Math.min(GOAL, game.los + game.toGo) : Math.max(OWN_GOAL, game.los - game.toGo);
      const [, fs] = toScreen(0, fd); ctx.fillStyle = C.gold; ctx.fillRect(0, fs, W, 1);
    }
  }
  function drawPlayer(p) {
    const [sx, sy] = toScreen(p.x, p.y), x = Math.round(sx), y = Math.round(sy);
    const mine = game.side === 'off' ? p.team === 'o' : p.team === 'd';
    const body = mine ? C.red : '#f4f4f4', trim = mine ? '#fff' : C.blue;
    const moving = Math.hypot(p.vx, p.vy) > 0.5 && p.down <= 0, leg = moving ? ((game.t * 10 + p.n) | 0) % 2 : 0;
    if (p === game.me) { // you, on defense
      ctx.strokeStyle = C.gold; ctx.lineWidth = 1; ctx.beginPath(); ctx.ellipse(x + 0.5, y + 3.5, 6, 3, 0, 0, Math.PI * 2); ctx.stroke();
      ctx.fillStyle = C.gold; ctx.font = 'bold 6px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.fillText('YOU', x + 0.5, y - 10);
    }
    ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(x - 3, y + 3, 7, 2);
    if (p.down > 0) { ctx.fillStyle = body; ctx.fillRect(x - 4, y, 8, 3); ctx.fillStyle = trim; ctx.fillRect(x + 3, y, 2, 3); return; }
    ctx.fillStyle = C.ink; ctx.fillRect(x - 2, y + 2 + leg, 2, 2); ctx.fillRect(x + 1, y + 2 + (1 - leg), 2, 2);
    ctx.fillStyle = body; ctx.fillRect(x - 3, y - 3, 7, 6);
    ctx.fillStyle = trim; ctx.fillRect(x - 3, y - 1, 7, 1);
    ctx.fillStyle = mine ? C.red : C.blue; ctx.fillRect(x - 2, y - 7, 5, 4);
    ctx.fillStyle = mine ? '#fff' : '#ddd'; ctx.fillRect(x - 1, y - 7, 1, 4);
    if (p === game.carrier) {
      ctx.fillStyle = C.ball; ctx.fillRect(x + 3, y - 2, 3, 2);
      ctx.fillStyle = game.side === 'off' ? (game.burstT > 0 ? C.gold : 'rgba(255,255,255,.75)') : '#ff5a5a'; ctx.fillRect(x - 1, y - 11, 3, 2);
    }
    if (game.passable && p.role === 'wr' && game.side === 'off') {
      const open = game.receivers[openReceiver()] === p;
      ctx.strokeStyle = open ? C.gold : 'rgba(250,204,21,.5)'; ctx.lineWidth = 1; ctx.strokeRect(x - 6.5, y - 9.5, 13, 15);
      if (open) { ctx.fillStyle = C.gold; ctx.font = 'bold 6px ui-monospace, monospace'; ctx.textAlign = 'center'; ctx.fillText('OPEN', x, y - 12); }
    }
  }
  function draw() {
    ctx.save();
    if (game.shake) ctx.translate((Math.random() - 0.5) * game.shake, (Math.random() - 0.5) * game.shake);
    drawField();
    [...game.players].sort((a, b) => b.y - a.y).forEach(drawPlayer);
    if (game.ball) {
      const [bx, by] = toScreen(game.ball.x, game.ball.y);
      ctx.fillStyle = 'rgba(0,0,0,.3)'; ctx.fillRect(bx - 1, by + 1, 3, 1);
      ctx.fillStyle = C.ball; ctx.fillRect(bx - 1, by - game.ball.h * S * 0.6 - 1, 3, 2);
    }
    ctx.restore();
    for (const p of game.particles) { ctx.fillStyle = p.c; ctx.fillRect(p.x, p.y, 2, 2); }
    if (game.state === 'struggle') {
      const s = game.struggle, [x, y] = toScreen(game.carrier.x, game.carrier.y);
      ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(x - 16, y - 22, 32, 5);
      ctx.fillStyle = C.gold; ctx.fillRect(x - 15, y - 21, 30 * Math.min(1, s.taps / s.need), 3);
      ctx.fillStyle = '#fff'; ctx.font = 'bold 8px ui-monospace, monospace'; ctx.textAlign = 'center';
      if ((game.t * 8 | 0) % 2) ctx.fillText('MASH!', x, y - 25);
    }
    if (game.banner) {
      const big = game.banner.big; ctx.font = `bold ${big ? 20 : 13}px ui-monospace, monospace`; ctx.textAlign = 'center';
      ctx.fillStyle = 'rgba(0,0,0,.55)'; ctx.fillText(game.banner.text, W / 2 + 1, H * 0.3 + 1);
      ctx.fillStyle = big && (game.t * 6 | 0) % 2 ? C.red : C.gold; ctx.fillText(game.banner.text, W / 2, H * 0.3);
    }
  }

  // ---------- loop ----------
  let last = 0, running = false;
  function frame(now) {
    if (!running) return;
    const dt = Math.min(0.05, (now - last) / 1000 || 0); last = now;
    step(dt); draw();
    if (stage.scrollTop || stage.scrollLeft) stage.scrollTop = stage.scrollLeft = 0; // older browsers without overflow: clip
    requestAnimationFrame(frame);
  }
  function start() { if (running) return; running = true; last = performance.now(); requestAnimationFrame(frame); }
  function stop() { running = false; }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : FB.visible && start()));

  // ---------- menus ----------
  const HOWTO = `<div class="howto"><div><h3><i class="dot off"></i>Offense</h3>
      <p><b>Move:</b> drag anywhere · arrow keys</p><p><b>Throw:</b> tap a receiver · SPACE</p>
      <p><b>Speed burst:</b> BURST button · SHIFT</p><p><b>Wrapped up?</b> tap fast · mash SPACE</p></div>
    <div><h3><i class="dot def"></i>Defense</h3><p>You're the <b class="gold">gold-ringed</b> player.</p>
      <p><b>Move:</b> drag anywhere · arrow keys</p><p><b>Tackle:</b> tap · SPACE (dive at the runner)</p></div></div>`;
  function howTo(after) {
    game.state = 'howto';
    overlay(`<div class="menu"><h2>How to play</h2>${HOWTO}<p class="small">Score touchdowns, stop the CPU, win after 4 quarters.</p>
      <button class="go" data-default>GOT IT</button></div>`);
    ui.querySelector('.go').addEventListener('click', () => { localStorage.setItem('fb.howto', '1'); after(); });
  }
  function begin(levelKey, practice) {
    if (!localStorage.getItem('fb.howto')) return howTo(() => newGame(levelKey, practice));
    newGame(levelKey, practice);
  }

  function title() {
    game.active = false; game.state = 'title'; game.side = 'off'; refreshControls(); game.los = 25; formation('off', 'run'); game.camY = 27; drawHud();
    const entitled = window.FBApp ? window.FBApp.entitled() : false;
    const best = JSON.parse(localStorage.getItem('fb.best') || '{}');
    const b = (k) => (best[k] === undefined ? '' : `<small>best ${best[k] > 0 ? '+' : ''}${best[k]}</small>`);
    overlay(`<div class="menu title"><h1>FIERCE<br><span>BALLER</span></h1>
      ${entitled ? `<p>Choose your level</p><div class="plays">
        <button data-key="1" data-lv="rookie">ROOKIE${b('rookie')}</button><button data-key="2" data-lv="pro" data-default>PRO${b('pro')}</button><button data-key="3" data-lv="fierce">FIERCE${b('fierce')}</button></div>`
        : `<p>Play a free practice: one drive on offense, one on defense.</p>
        <button class="go" data-practice data-default>PLAY PRACTICE</button><a class="ghost" href="#account">START FREE WEEK</a>`}
      <div class="row2"><button class="mute" data-howto>How to play</button><button class="mute" data-mute>${muted ? 'Sound off' : 'Sound on'}</button></div></div>`);
    ui.querySelectorAll('[data-lv]').forEach((x) => x.addEventListener('click', () => begin(x.dataset.lv, false)));
    const pr = ui.querySelector('[data-practice]'); if (pr) pr.addEventListener('click', () => begin('rookie', true));
    ui.querySelector('[data-howto]').addEventListener('click', () => howTo(title));
    ui.querySelector('[data-mute]').addEventListener('click', (e) => { muted = !muted; localStorage.setItem('fb.muted', muted ? '1' : '0'); e.target.textContent = muted ? 'Sound off' : 'Sound on'; audio(); });
  }

  const FB = window.FB = {
    visible: false,
    show() { FB.visible = true; start(); if (game.state === 'idle') title(); },
    hide() { FB.visible = false; stop(); },
    title,
    _game: game, // for tests
    _input: input,
  };
  formation('off', 'run'); drawHud(); draw();
})();
