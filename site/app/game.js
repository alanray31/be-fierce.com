// Fierce Bowl: an original retro-style football game for phones. No libraries.
// The offense (you, red) drives up the field. Drag anywhere on the left of the screen to run,
// tap BURST for speed, mash when you are wrapped up, and pick a receiver on pass plays.
(() => {
  'use strict';
  const W = 180, H = 320;                 // internal pixels (9:16), scaled up crisp
  const S = W / 53.3;                     // pixels per yard
  const FIELD_END = 110, GOAL = 110, OWN_GOAL = 10;
  const QUARTER = 180;                    // seconds of game clock per quarter
  const LEVELS = {
    rookie: { name: 'Rookie', def: 6.4, mash: 4, cpu: 0.24 },
    pro: { name: 'Pro', def: 6.8, mash: 6, cpu: 0.36 },
    fierce: { name: 'Fierce', def: 7.3, mash: 7, cpu: 0.5 },
  };
  const C = {
    grassA: '#2f8f3a', grassB: '#2a8034', line: '#e9f5e9', red: '#d0202f', redDark: '#7d0f19',
    blue: '#1f3b8f', blueDark: '#0e1c45', skin: '#f1c27d', ball: '#8b4a1c', gold: '#facc15', ink: '#0b0f1a',
  };

  const $ = (s) => document.querySelector(s);
  const canvas = $('#field'), ctx = canvas.getContext('2d');
  canvas.width = W; canvas.height = H;
  const ui = $('#overlay'), hud = $('#hud');
  const stick = $('#stick'), knob = $('#stick i');
  const btnBurst = $('#btn-burst'), btnL = $('#btn-pass-l'), btnR = $('#btn-pass-r');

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

  // ---------- input ----------
  const input = { x: 0, y: 0, keys: new Set(), stickId: null, sx: 0, sy: 0 };
  const stage = $('#stage');
  stage.addEventListener('pointerdown', (e) => {
    audio();
    if (e.target.closest('button, a, .overlay')) return;
    if (game.state === 'struggle') { mash(); return; }
    const r = stage.getBoundingClientRect();
    if (game.state === 'live' && game.passable && tryTapReceiver(e, r)) return;
    if (e.clientX - r.left < r.width * 0.62 && input.stickId === null) {
      input.stickId = e.pointerId; input.sx = e.clientX; input.sy = e.clientY;
      stick.style.left = `${e.clientX - r.left}px`; stick.style.top = `${e.clientY - r.top}px`;
      stick.classList.add('on'); stage.setPointerCapture(e.pointerId);
    }
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerId !== input.stickId) return;
    let dx = e.clientX - input.sx, dy = e.clientY - input.sy;
    const m = Math.hypot(dx, dy), max = 44;
    if (m > max) { dx *= max / m; dy *= max / m; }
    knob.style.transform = `translate(${dx}px, ${dy}px)`;
    input.x = Math.abs(dx) < 6 ? 0 : dx / max; input.y = Math.abs(dy) < 6 ? 0 : dy / max;
  });
  const release = (e) => {
    if (e.pointerId !== input.stickId) return;
    input.stickId = null; input.x = input.y = 0; knob.style.transform = ''; stick.classList.remove('on');
  };
  stage.addEventListener('pointerup', release);
  stage.addEventListener('pointercancel', release);
  const press = (el, fn) => el.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); audio(); fn(); });
  press(btnBurst, () => (game.state === 'struggle' ? mash() : burst()));
  press(btnL, () => throwTo(0));
  press(btnR, () => throwTo(1));
  addEventListener('keydown', (e) => {
    if (!game.active) return;
    const k = e.key.toLowerCase();
    if ([' ', 'arrowup', 'arrowdown', 'arrowleft', 'arrowright'].includes(k)) e.preventDefault();
    if (e.repeat) return;
    input.keys.add(k); audio();
    if (k === ' ') { game.state === 'struggle' ? mash() : burst(); }
    if (k === 'z') throwTo(0);
    if (k === 'x') throwTo(1);
    if (game.state === 'select') {
      const b = ui.querySelector(`[data-key="${k}"]`); if (b) b.click();
    }
    if (k === 'enter') { const b = ui.querySelector('[data-default]'); if (b) b.click(); }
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
    active: false, state: 'idle', level: LEVELS.pro, levelKey: 'pro', practice: false,
    you: 0, cpu: 0, quarter: 1, clock: QUARTER, los: 35, down: 1, toGo: 10, players: [],
    carrier: null, ball: null, passable: false, receivers: [], camY: 35, shake: 0, particles: [],
    struggle: null, banner: null, stats: { yards: 0, tds: 0, broken: 0, bigPlay: 0 }, playStart: 0, t: 0, drives: 0,
  };

  function newGame(levelKey, practice) {
    Object.assign(game, {
      active: true, level: LEVELS[levelKey], levelKey, practice, you: 0, cpu: 0, quarter: 1, clock: QUARTER,
      los: 25, down: 1, toGo: 10, stats: { yards: 0, tds: 0, broken: 0, bigPlay: 0 }, particles: [], drives: 0,
    });
    playSelect();
  }

  const yardText = (los) => (los === 60 ? 'MIDFIELD' : los < 60 ? `OWN ${los - 10}` : `CPU ${110 - los}`);
  const clockText = (s) => `${Math.floor(Math.max(0, s) / 60)}:${String(Math.floor(Math.max(0, s) % 60)).padStart(2, '0')}`;
  const ordinal = (n) => ['1st', '2nd', '3rd', '4th'][n - 1];
  function drawHud() {
    const goal = game.los + game.toGo >= GOAL ? 'Goal' : game.toGo;
    hud.innerHTML = `<div class="sb"><b class="you">FIERCE ${game.you}</b><span>Q${Math.min(game.quarter, 4)} ${clockText(game.clock)}</span><b class="cpu">CPU ${game.cpu}</b></div>`
      + `<div class="dd">${game.practice ? 'PRACTICE DRIVE · ' : ''}${ordinal(game.down)} &amp; ${goal} · ${yardText(game.los)}</div>`;
  }

  function overlay(html) { ui.innerHTML = html; ui.hidden = !html; }

  function playSelect() {
    game.state = 'select'; game.passable = false; showButtons();
    resetFormation('run'); drawHud();
    const fourth = game.down === 4;
    const fgDist = GOAL - game.los + 17, canFg = fgDist <= 52;
    const kick = fourth ? `<button data-key="3" class="pick kick" data-play="kick">3 · ${canFg ? `FIELD GOAL<small>${fgDist} yards</small>` : 'PUNT<small>flip the field</small>'}</button>` : '';
    overlay(`<div class="menu"><h2>${ordinal(game.down)} &amp; ${game.los + game.toGo >= GOAL ? 'Goal' : game.toGo}</h2>
      <div class="plays"><button data-key="1" class="pick" data-play="run" data-default>1 · RUN<small>power sweep</small></button>
      <button data-key="2" class="pick" data-play="pass">2 · PASS<small>tap a receiver</small></button>${kick}</div></div>`);
    ui.querySelectorAll('[data-play]').forEach((b) => b.addEventListener('click', () => {
      const p = b.dataset.play; overlay('');
      if (p === 'kick') kick(canFg, fgDist); else snap(p);
    }));
  }

  function person(team, role, x, y, speed) {
    return { team, role, x, y, vx: 0, vy: 0, speed, engaged: 0, down: 0, target: null, n: (Math.random() * 89 + 10) | 0 };
  }
  function resetFormation(play) {
    const L = game.los, mid = 26.65, lv = game.level, P = [];
    // Offense: 5 linemen, back or QB, 2 receivers
    for (let i = -2; i <= 2; i++) P.push(person('o', 'ol', mid + i * 2.2, L - 1, 5.5));
    const back = person('o', play === 'pass' ? 'qb' : 'rb', mid, L - (play === 'pass' ? 4 : 6), play === 'pass' ? 6.4 : 7.1);
    P.push(back);
    const wr1 = person('o', 'wr', 7, L - 1, 7.0), wr2 = person('o', 'wr', 46.3, L - 1, 7.0);
    wr1.route = 'go'; wr2.route = 'slant'; P.push(wr1, wr2);
    // Defense: 4 line, 2 backers, 2 corners, 1 safety
    for (let i = 0; i < 4; i++) P.push(person('d', 'dl', mid - 4.5 + i * 3, L + 1.2, lv.def * 0.86));
    P.push(person('d', 'lb', mid - 6, L + 5, lv.def), person('d', 'lb', mid + 6, L + 5, lv.def));
    const cb1 = person('d', 'cb', 7, L + 7, lv.def * 1.02), cb2 = person('d', 'cb', 46.3, L + 7, lv.def * 1.02);
    cb1.cover = wr1; cb2.cover = wr2; P.push(cb1, cb2, person('d', 'fs', mid, L + 15, lv.def * 1.05));
    game.players = P; game.carrier = back; game.receivers = [wr1, wr2]; game.ball = null;
    game.camY = L + 2; game.burstT = 0; game.burstCd = 0; game.invuln = 0; game.struggle = null;
  }

  function snap(play) {
    resetFormation(play);
    game.play = play; game.state = 'presnap'; game.t = 0; game.banner = { text: 'READY', t: 0.6 };
    setTimeout(() => { if (game.state !== 'presnap') return; sfx.hut(); game.banner = { text: 'HUT!', t: 0.4 }; game.state = 'live'; game.playStart = performance.now(); game.passable = play === 'pass'; showButtons(); }, 650);
  }

  function showButtons() {
    const live = game.state === 'live' || game.state === 'struggle';
    btnBurst.hidden = !live; btnBurst.textContent = game.state === 'struggle' ? 'MASH!' : 'BURST';
    btnBurst.classList.toggle('mash', game.state === 'struggle');
    btnL.hidden = btnR.hidden = !(live && game.passable);
  }

  function burst() {
    if (game.state !== 'live' || game.burstCd > 0) return;
    game.burstT = 0.6; game.burstCd = 3; sfx.burst(); buzz(15);
  }

  function tryTapReceiver(e, r) {
    const px = (e.clientX - r.left) / r.width * W, py = (e.clientY - r.top) / r.height * H;
    let best = -1, bd = 26;
    game.receivers.forEach((w, i) => { const [sx, sy] = toScreen(w.x, w.y); const d = Math.hypot(sx - px, sy - py); if (d < bd) { bd = d; best = i; } });
    if (best >= 0) { throwTo(best); return true; }
    return false;
  }

  function throwTo(i) {
    if (game.state !== 'live' || !game.passable) return;
    const qb = game.carrier, w = game.receivers[i];
    const lead = 0.55, tx = w.x + w.vx * lead, ty = w.y + w.vy * lead;
    const d = Math.hypot(tx - qb.x, ty - qb.y), time = Math.max(0.35, d / 26);
    game.ball = { x0: qb.x, y0: qb.y, x: qb.x, y: qb.y, tx, ty, t: 0, time, to: w, h: 0 };
    game.passable = false; game.carrier = null; showButtons(); sfx.throw();
  }

  function mash() {
    const s = game.struggle; if (!s) return;
    s.taps++; sfx.mash(); buzz(8);
    if (s.taps >= s.need) {
      s.by.down = 1.4; s.by.engaged = 0; game.invuln = 0.6; game.struggle = null; game.state = 'live';
      game.stats.broken++; game.banner = { text: 'BROKE IT!', t: 0.8 }; game.shake = 4; sfx.crowd(); showButtons();
    }
  }

  // ---------- simulation ----------
  const dist = (a, b) => Math.hypot(a.x - b.x, a.y - b.y);
  function step(dt) {
    game.t += dt;
    if (game.banner && (game.banner.t -= dt) <= 0) game.banner = null;
    game.shake = Math.max(0, game.shake - dt * 20);
    game.particles = game.particles.filter((p) => (p.t -= dt) > 0);
    game.particles.forEach((p) => { p.x += p.vx * dt; p.y += p.vy * dt; p.vy += 30 * dt; });
    if (game.state === 'struggle') {
      const s = game.struggle; s.t -= dt;
      if (s.t <= 0) { tackled(); }
      return;
    }
    if (game.state !== 'live') return;
    game.burstT = Math.max(0, game.burstT - dt); game.burstCd = Math.max(0, game.burstCd - dt); game.invuln = Math.max(0, game.invuln - dt);
    const car = game.carrier, P = game.players;

    // you
    if (car) {
      const [mx, my] = moveVector();
      const sp = car.speed * (game.burstT > 0 ? 1.4 : 1);
      // screen up is field forward
      car.vx = mx * sp; car.vy = -my * sp;
      if (!mx && !my && car.role === 'rb') car.vy = sp * 0.35; // backs keep drifting forward
      car.x += car.vx * dt; car.y += car.vy * dt;
      if (game.passable && car.y > game.los) { game.passable = false; showButtons(); }
    }

    // ball in the air
    if (game.ball) {
      const b = game.ball; b.t += dt; const k = Math.min(1, b.t / b.time);
      b.x = b.x0 + (b.tx - b.x0) * k; b.y = b.y0 + (b.ty - b.y0) * k; b.h = Math.sin(k * Math.PI) * 4;
      if (k >= 1) catchBall(b);
    }

    for (const p of P) {
      if (p === car) continue;
      if (p.down > 0) { p.down -= dt; p.vx = p.vy = 0; continue; }
      if (p.engaged > 0) { p.engaged -= dt; continue; }
      let tx = p.x, ty = p.y, sp = p.speed;
      if (p.team === 'o') {
        if (p.role === 'ol') {
          const target = nearest(P.filter((q) => q.team === 'd' && q.engaged <= 0 && q.down <= 0), p, 6);
          if (target) { tx = target.x; ty = target.y; } else { tx = p.x; ty = p.y + 1; }
          sp = 5.2;
          if (target && dist(p, target) < 1.2) { const hold = 0.7 + Math.random() * 0.8; p.engaged = hold; target.engaged = hold; continue; }
        } else if (p.role === 'wr') {
          const run = p.y - (game.los - 1);
          if (p.route === 'slant' && run > 5) { tx = p.x - 5; ty = p.y + 4; } else { tx = p.x; ty = p.y + 6; }
          if (!game.ball && !game.passable) { // after a run starts, receivers block downfield
            const t = nearest(P.filter((q) => q.team === 'd' && q.engaged <= 0 && q.down <= 0), p, 8);
            if (t) { tx = t.x; ty = t.y; if (dist(p, t) < 1.2) { p.engaged = t.engaged = 0.8; continue; } }
          }
        } else continue;
      } else {
        const chase = car || (game.ball && game.ball.to);
        if (p.cover && game.passable) { tx = p.cover.x + (p.cover.x < 26 ? 1 : -1); ty = p.cover.y + 1.5; sp *= 0.98; }
        else if (game.ball && (p.role === 'cb' || p.role === 'fs')) { tx = game.ball.tx; ty = game.ball.ty; }
        else if (chase) { const lead = Math.min(1.1, dist(p, chase) / sp); tx = chase.x + chase.vx * lead; ty = chase.y + chase.vy * lead; }
        if (p.role === 'dl' && game.state === 'live' && game.t < 0.25) sp *= 0.3; // get off the snap
      }
      const dx = tx - p.x, dy = ty - p.y, m = Math.hypot(dx, dy) || 1;
      const v = Math.min(sp, m / dt);
      p.vx = dx / m * v; p.vy = dy / m * v; p.x += p.vx * dt; p.y += p.vy * dt;
    }

    if (!car) return;
    // tackles
    if (game.invuln <= 0) {
      for (const p of P) {
        if (p.team !== 'd' || p.engaged > 0 || p.down > 0) continue;
        if (dist(p, car) < 1.05) {
          if (car.role === 'qb' && game.passable) { sacked(); return; }
          const near = P.filter((q) => q.team === 'd' && q.down <= 0 && dist(q, car) < 2.2).length;
          game.state = 'struggle'; game.struggle = { by: p, t: 0.95, taps: 0, need: game.level.mash + (near - 1) * 2 };
          game.shake = 3; sfx.hit(); buzz(30); showButtons(); return;
        }
      }
    }
    // sidelines and end zone
    if (car.x < 0.4 || car.x > 52.9) return endPlay(car.y, 'Out of bounds');
    if (car.y >= GOAL) return touchdown();
    game.camY += (car.y - game.camY) * Math.min(1, dt * 5);
  }

  function nearest(list, p, maxAhead) {
    let best = null, bd = Infinity;
    for (const q of list) { if (q.y - p.y > maxAhead) continue; const d = dist(p, q); if (d < bd) { bd = d; best = q; } }
    return best;
  }

  function catchBall(b) {
    const w = b.to, defs = game.players.filter((q) => q.team === 'd' && q.down <= 0);
    const close = Math.min(...defs.map((d) => Math.hypot(d.x - b.tx, d.y - b.ty)));
    const reach = Math.hypot(w.x - b.tx, w.y - b.ty);
    game.ball = null;
    if (reach > 3.2) return incomplete('Overthrown');
    if (close < 1.3 && Math.random() < 0.38) return intercepted();
    if (close < 2.6 && Math.random() < 0.42) return incomplete('Broken up');
    w.x = b.tx; w.y = b.ty; game.carrier = w; w.speed = 7.1; game.banner = { text: 'CAUGHT!', t: 0.6 }; sfx.catch(); buzz(12);
  }

  function sacked() { game.banner = { text: 'SACKED', t: 1 }; sfx.hit(); buzz(60); game.shake = 5; endPlay(game.carrier.y, 'Sacked'); }
  function tackled() { const car = game.carrier; game.struggle = null; sfx.hit(); buzz(50); game.shake = 5; endPlay(car.y, 'Tackled'); }
  function incomplete(why) { sfx.bad(); endPlay(game.los, `Incomplete · ${why}`, true); }

  function endPlay(spotY, why, noGain) {
    game.state = 'dead'; game.passable = false; showButtons(); sfx.whistle();
    const spot = Math.max(OWN_GOAL, Math.min(GOAL - 0.5, Math.round(spotY)));
    const gain = noGain ? 0 : spot - game.los;
    game.stats.yards += gain; if (gain >= 20) game.stats.bigPlay++;
    tick(gain);
    if (spot <= OWN_GOAL && !noGain) { game.cpu += 2; return result(`SAFETY · ${why}`, () => cpuDrive(60)); }
    let msg = noGain ? why : `${why} · ${gain >= 0 ? '+' : ''}${gain} yd`;
    const firstLine = game.los + game.toGo;
    game.los = noGain ? game.los : spot;
    if (game.los >= firstLine) { game.down = 1; game.toGo = Math.min(10, GOAL - game.los); msg += ' · FIRST DOWN'; sfx.first(); }
    else { game.down++; game.toGo = firstLine - game.los; }
    if (game.down > 4) return result(`${msg} · TURNOVER ON DOWNS`, () => cpuDrive(GOAL + OWN_GOAL - game.los));
    result(msg, playSelect);
  }

  function touchdown() {
    game.state = 'dead'; game.passable = false; showButtons();
    const gain = GOAL - game.los; game.stats.yards += gain; game.stats.tds++; if (gain >= 20) game.stats.bigPlay++;
    game.you += 7; sfx.td(); buzz([40, 40, 80]); game.shake = 6; tick(gain);
    for (let i = 0; i < 60; i++) game.particles.push({ x: Math.random() * W, y: -10 - Math.random() * 40, vx: (Math.random() - 0.5) * 40, vy: Math.random() * 30, t: 2 + Math.random(), c: [C.gold, C.red, '#fff'][i % 3] });
    game.banner = { text: 'TOUCHDOWN!', t: 2.2, big: true };
    result('TOUCHDOWN · +7 (kick is good)', () => cpuDrive(25), 2000);
  }

  function intercepted() {
    game.state = 'dead'; showButtons(); sfx.bad(); sfx.whistle(); buzz([30, 30, 30]); tick(0);
    result('INTERCEPTED', () => cpuDrive(GOAL + OWN_GOAL - game.los));
  }

  function kick(fg, fgDist) {
    game.state = 'dead'; tick(0);
    if (fg) {
      const p = Math.max(0.15, Math.min(0.97, 1.32 - fgDist / 52));
      if (Math.random() < p) { game.you += 3; sfx.first(); return result(`FIELD GOAL IS GOOD · ${fgDist} yd`, () => cpuDrive(25)); }
      sfx.bad(); return result(`FIELD GOAL MISSED · ${fgDist} yd`, () => cpuDrive(GOAL + OWN_GOAL - game.los - 7));
    }
    const land = Math.min(GOAL - 10, game.los + 38 + Math.round(Math.random() * 10));
    sfx.whistle(); result(`PUNT · CPU starts at its ${GOAL - land}`, () => cpuDrive(GOAL + OWN_GOAL - land));
  }

  function tick(gain) { game.clock -= 6 + Math.abs(gain) * 0.5 + Math.random() * 18; }

  function result(text, next, wait = 1300) {
    drawHud();
    setTimeout(() => {
      if (!game.active) return;
      if (game.practice && next !== playSelect) return over(true);
      if (game.clock <= 0) { if (!advanceQuarter()) return over(false); }
      overlay(`<div class="menu small"><p class="res">${text}</p><button data-default class="go">CONTINUE</button></div>`);
      ui.querySelector('.go').addEventListener('click', () => { overlay(''); next(); });
    }, wait);
  }

  function advanceQuarter() {
    if (game.quarter >= 4) return false;
    game.quarter++; game.clock = QUARTER; game.banner = { text: `QUARTER ${game.quarter}`, t: 1.2 }; return true;
  }

  // CPU possession: quick simulated drive (start = CPU's own yard line, 10-based)
  function cpuDrive(start) {
    game.state = 'cpu'; game.drives++; drawHud();
    const lv = game.level, field = Math.max(0, Math.min(1, (start - 10) / 100));
    const pTD = lv.cpu + field * 0.25, pFG = 0.2 + field * 0.1, r = Math.random();
    const outcome = r < pTD ? 'td' : r < pTD + pFG ? 'fg' : r < pTD + pFG + 0.12 ? 'int' : 'punt';
    const lines = { td: ['CPU drives…', '…converts on 3rd down…', 'CPU TOUCHDOWN'], fg: ['CPU drives…', '…stalls in the red zone…', 'CPU FIELD GOAL'],
      int: ['CPU drives…', '…pass tipped…', 'YOUR DEFENSE PICKS IT OFF!'], punt: ['CPU drives…', 'Your defense holds!', 'CPU PUNTS'] }[outcome];
    if (outcome === 'td') game.cpu += 7; if (outcome === 'fg') game.cpu += 3;
    game.clock -= 50 + Math.random() * 70;
    overlay(`<div class="menu ticker"><p class="tk">${lines.map((l, i) => `<span style="animation-delay:${i * 0.7}s">${l}</span>`).join('')}</p></div>`);
    if (outcome === 'td' || outcome === 'fg') setTimeout(sfx.bad, 1500); else setTimeout(sfx.crowd, 1500);
    setTimeout(() => {
      if (!game.active) return;
      overlay('');
      if (game.clock <= 0 && !advanceQuarter()) return over(false);
      game.los = outcome === 'int' ? 45 + Math.round(Math.random() * 15) : outcome === 'punt' ? 25 + Math.round(Math.random() * 12) : 25;
      game.down = 1; game.toGo = 10; playSelect();
    }, 2600);
  }

  function over(practice) {
    game.state = 'over'; game.active = false; showButtons();
    const best = JSON.parse(localStorage.getItem('fb.best') || '{}');
    const margin = game.you - game.cpu, key = game.levelKey;
    const record = !practice && (best[key] === undefined || margin > best[key]);
    if (record) { best[key] = margin; localStorage.setItem('fb.best', JSON.stringify(best)); }
    const s = game.stats;
    const head = practice ? 'Practice drive over' : margin > 0 ? 'YOU WIN!' : margin < 0 ? 'CPU WINS' : 'TIE GAME';
    if (!practice && margin > 0) sfx.td();
    overlay(`<div class="menu"><h2>${head}</h2>${practice ? '' : `<p class="final">FIERCE ${game.you} – ${game.cpu} CPU</p>`}
      <ul class="stats"><li><b>${s.yards}</b>yards</li><li><b>${s.tds}</b>TDs</li><li><b>${s.broken}</b>broken tackles</li><li><b>${s.bigPlay}</b>big plays</li></ul>
      ${record ? `<p class="rec">New best on ${game.level.name}: ${margin > 0 ? '+' : ''}${margin}</p>` : ''}
      ${practice ? '<p>Start your free week to play full four-quarter games.</p><a class="go" href="#account" data-default>START FREE WEEK</a>' : '<button class="go" data-default>PLAY AGAIN</button>'}
      <button class="ghost" data-menu>MAIN MENU</button></div>`);
    const again = ui.querySelector('button.go'); if (again) again.addEventListener('click', () => newGame(key, false));
    ui.querySelector('[data-menu]').addEventListener('click', title);
    window.dispatchEvent(new CustomEvent('fb:over', { detail: { practice } }));
  }

  // ---------- drawing ----------
  function toScreen(x, y) { return [x * S, H * 0.66 - (y - game.camY) * S]; }
  function drawField() {
    const top = game.camY + (H * 0.66) / S, bottom = game.camY - (H * 0.34) / S;
    for (let y = Math.floor(bottom / 5) * 5; y < top + 5; y += 5) {
      const [, sy] = toScreen(0, y + 5);
      ctx.fillStyle = (y / 5) % 2 ? C.grassA : C.grassB; ctx.fillRect(0, sy, W, 5 * S + 1);
      if (y < OWN_GOAL || y >= GOAL) { ctx.fillStyle = y < OWN_GOAL ? C.blueDark : C.redDark; ctx.fillRect(0, sy, W, 5 * S + 1); }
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
    for (let y = Math.ceil(bottom); y < top; y++) { // hash marks
      if (y <= OWN_GOAL || y >= GOAL) continue;
      const [, sy] = toScreen(0, y); ctx.fillRect(W * 0.38, sy, 2, 1); ctx.fillRect(W * 0.62 - 2, sy, 2, 1);
    }
    ctx.font = 'bold 12px ui-monospace, monospace'; ctx.textAlign = 'center';
    const [, ez] = toScreen(0, GOAL + 5); ctx.fillStyle = 'rgba(255,255,255,.85)'; ctx.fillText('FIERCE', W / 2, ez + 4);
    const [, oz] = toScreen(0, 5); ctx.fillText('BOWL', W / 2, oz + 4);
    if (game.state !== 'cpu') {
      const [, ls] = toScreen(0, game.los); ctx.fillStyle = '#5fb0ff'; ctx.fillRect(0, ls, W, 1);
      const [, fs] = toScreen(0, Math.min(GOAL, game.los + game.toGo)); ctx.fillStyle = C.gold; ctx.fillRect(0, fs, W, 1);
    }
  }
  function drawPlayer(p) {
    const [sx, sy] = toScreen(p.x, p.y), x = Math.round(sx), y = Math.round(sy);
    const off = p.team === 'o', body = off ? C.red : '#f4f4f4', trim = off ? '#fff' : C.blue;
    const moving = Math.hypot(p.vx, p.vy) > 0.5 && p.down <= 0, leg = moving ? ((game.t * 10 + p.n) | 0) % 2 : 0;
    ctx.fillStyle = 'rgba(0,0,0,.28)'; ctx.fillRect(x - 3, y + 3, 7, 2);
    if (p.down > 0) { ctx.fillStyle = body; ctx.fillRect(x - 4, y, 8, 3); ctx.fillStyle = trim; ctx.fillRect(x + 3, y, 2, 3); return; }
    ctx.fillStyle = C.ink; ctx.fillRect(x - 2, y + 2 + leg, 2, 2); ctx.fillRect(x + 1, y + 2 + (1 - leg), 2, 2); // legs
    ctx.fillStyle = body; ctx.fillRect(x - 3, y - 3, 7, 6); // jersey
    ctx.fillStyle = trim; ctx.fillRect(x - 3, y - 1, 7, 1);
    ctx.fillStyle = off ? C.red : C.blue; ctx.fillRect(x - 2, y - 7, 5, 4); // helmet
    ctx.fillStyle = off ? '#fff' : '#ddd'; ctx.fillRect(x - 1, y - 7, 1, 4);
    if (p === game.carrier) {
      ctx.fillStyle = C.ball; ctx.fillRect(x + 3, y - 2, 3, 2);
      ctx.fillStyle = game.burstT > 0 ? C.gold : 'rgba(255,255,255,.7)'; ctx.fillRect(x - 1, y - 11, 3, 2); // marker
    }
    if (game.passable && p.role === 'wr') {
      ctx.strokeStyle = C.gold; ctx.lineWidth = 1; ctx.strokeRect(x - 6.5, y - 9.5, 13, 15);
      ctx.fillStyle = C.gold; ctx.font = 'bold 7px ui-monospace, monospace'; ctx.textAlign = 'center';
      ctx.fillText(p === game.receivers[0] ? 'L' : 'R', x, y - 12);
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
    requestAnimationFrame(frame);
  }
  function start() { if (running) return; running = true; last = performance.now(); requestAnimationFrame(frame); }
  function stop() { running = false; }
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : FB.visible && start()));

  function title() {
    game.active = false; game.state = 'idle'; showButtons(); resetFormation('run'); game.los = 25; game.camY = 27; drawHud();
    const entitled = window.FBApp ? window.FBApp.entitled() : false;
    const best = JSON.parse(localStorage.getItem('fb.best') || '{}');
    const b = (k) => (best[k] === undefined ? '' : `<small>best ${best[k] > 0 ? '+' : ''}${best[k]}</small>`);
    overlay(`<div class="menu title"><h1>FIERCE<br><span>BOWL</span></h1>
      ${entitled ? `<p>Choose your level</p><div class="plays">
        <button data-lv="rookie">ROOKIE${b('rookie')}</button><button data-lv="pro" data-default>PRO${b('pro')}</button><button data-lv="fierce">FIERCE${b('fierce')}</button></div>`
        : `<p>Run one practice drive free. Start your free week for full games.</p>
        <button class="go" data-practice data-default>PRACTICE DRIVE</button><a class="ghost" href="#account">START FREE WEEK</a>`}
      <p class="how">Drag on the left to run · BURST for speed · mash when wrapped up · tap a receiver to pass</p>
      <button class="mute" data-mute>${muted ? 'Sound off' : 'Sound on'}</button></div>`);
    ui.querySelectorAll('[data-lv]').forEach((x) => x.addEventListener('click', () => newGame(x.dataset.lv, false)));
    const pr = ui.querySelector('[data-practice]'); if (pr) pr.addEventListener('click', () => newGame('rookie', true));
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
  resetFormation('run'); drawHud(); draw();
})();
