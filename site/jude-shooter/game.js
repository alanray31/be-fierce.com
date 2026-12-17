/* Jude Shooter — 1v1 soccer for be-fierce.com.
   Pseudo-3D canvas renderer, touch joystick + Pass/Shoot, CPU rival and two auto keepers.
   World: x across the pitch (-30..30), z along it (0 = Jude's goal, 100 = rival goal), y up. */
(() => {
  'use strict';
  const $ = (id) => document.getElementById(id);
  const cv = $('pitch'), ctx = cv.getContext('2d');
  const W2 = 30, LEN = 100, GOAL_W = 6, GOAL_H = 4, GOAL_D = 3, G = 28;
  const LEVELS = [
    { name: 'Rookie', cpuSpeed: 10.2, tackleCD: 1.7, tackleWin: 0.33, shootZ: 24, keep: 6.2, keepReach: 1.3, dive: 6, myDive: 9, myTackle: 0.78, myKeep: 9 },
    { name: 'Pro', cpuSpeed: 11.8, tackleCD: 1.15, tackleWin: 0.48, shootZ: 29, keep: 7.6, keepReach: 1.6, dive: 8, myDive: 8, myTackle: 0.66, myKeep: 8.2 },
    { name: 'Fierce', cpuSpeed: 13.1, tackleCD: 0.8, tackleWin: 0.6, shootZ: 33, keep: 9, keepReach: 1.9, dive: 10, myDive: 7, myTackle: 0.56, myKeep: 7.6 },
  ];
  const store = {
    get(k, d) { try { const v = localStorage.getItem('jude-shooter:' + k); return v == null ? d : JSON.parse(v); } catch { return d; } },
    set(k, v) { try { localStorage.setItem('jude-shooter:' + k, JSON.stringify(v)); } catch { /* private mode */ } },
  };

  const headImg = new Image(); headImg.src = '/jude-shooter/img/jude-head.png';

  // ---------- audio ----------
  let ac = null;
  function audio() { if (!ac) { try { ac = new (window.AudioContext || window.webkitAudioContext)(); } catch { ac = null; } } if (ac && ac.state === 'suspended') ac.resume(); return ac; }
  function noise(dur, freq, q, gain) {
    const a = ac; if (!a) return;
    const n = a.createBuffer(1, Math.max(1, a.sampleRate * dur | 0), a.sampleRate), d = n.getChannelData(0);
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1;
    const s = a.createBufferSource(); s.buffer = n;
    const f = a.createBiquadFilter(); f.type = 'bandpass'; f.frequency.value = freq; f.Q.value = q;
    const g = a.createGain(); const t = a.currentTime;
    g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.02, dur / 4)); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    s.connect(f).connect(g).connect(a.destination); s.start(t); s.stop(t + dur);
  }
  function tone(freq, dur, gain, type = 'sine', slide = 0) {
    const a = ac; if (!a) return; const t = a.currentTime;
    const o = a.createOscillator(), g = a.createGain(); o.type = type; o.frequency.setValueAtTime(freq, t);
    if (slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq + slide), t + dur);
    g.gain.setValueAtTime(gain, t); g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(a.destination); o.start(t); o.stop(t + dur);
  }
  const sfx = {
    kick(p) { tone(120, 0.12, 0.35 * p + 0.15, 'sine', -60); noise(0.06, 1800, 1, 0.25); buzz(12); },
    whistle() { tone(2900, 0.18, 0.12, 'square'); setTimeout(() => tone(2900, 0.35, 0.12, 'square'), 230); },
    cheer() { noise(1.6, 900, 0.4, 0.35); noise(1.2, 2400, 0.6, 0.12); },
    groan() { tone(220, 0.6, 0.12, 'sawtooth', -90); },
    post() { tone(880, 0.4, 0.2, 'triangle', -200); },
  };
  function buzz(ms) { try { navigator.vibrate && navigator.vibrate(ms); } catch { /* ignore */ } }

  // ---------- state ----------
  const mkPlayer = (team, role, kit) => ({ team, role, kit, x: 0, z: 0, vx: 0, vz: 0, fx: 0, fz: team === 'J' ? 1 : -1, run: 0, kickCD: 0, stunT: 0, tackleT: 0, tackleCD: 0, holdT: 0, dive: 0, diveT: 0, tx: 0, tz: 0 });
  const KITS = {
    jude: { shirt: '#17171b', shirt2: '#2c2c33', trim: '#f2f2f2', shorts: '#1fbf3f', socks: '#22c94a', boots: '#d6f53a', crest: '#3be35e' },
    rival: { shirt: '#c3141f', shirt2: '#ef3b3b', trim: '#d9d9df', shorts: '#1a1a1f', socks: '#c3141f', boots: '#f4f4f4', crest: '#d9d9df', skin: '#e9b48e', hair: '#3a2416' },
    myKeeper: { shirt: '#f28c0f', shirt2: '#ffb347', trim: '#111', shorts: '#111', socks: '#f28c0f', boots: '#111', skin: '#f0c19e', hair: '#7a4a22', gloves: '#fff' },
    cpuKeeper: { shirt: '#4b55d6', shirt2: '#7a83ff', trim: '#fff', shorts: '#222', socks: '#4b55d6', boots: '#111', skin: '#c98b62', hair: '#121212', gloves: '#fff' },
  };
  const g = {
    state: 'menu', level: store.get('level', 1), score: { J: 0, C: 0 }, clock: 180, golden: false,
    jude: mkPlayer('J', 'field', KITS.jude), cpu: mkPlayer('C', 'field', KITS.rival),
    kJ: mkPlayer('J', 'keeper', KITS.myKeeper), kC: mkPlayer('C', 'keeper', KITS.cpuKeeper),
    ball: { x: 0, y: 0, z: 50, vx: 0, vy: 0, vz: 0, owner: null, last: 'J', spin: 0, saveRoll: false },
    timer: 0, kickoffTeam: 'J', cam: { z: 24, x: 0 }, parts: [], t: 0, streak: store.get('streak', 0), best: store.get('best', 0),
  };
  const players = [g.jude, g.cpu, g.kJ, g.kC];
  const L = () => LEVELS[g.level];

  // ---------- input ----------
  const input = { x: 0, z: 0, keys: new Set(), stickId: null, sx: 0, sy: 0, shootHeld: false, shootT: 0 };
  const stickEl = $('stick'), knob = stickEl.firstElementChild;
  const stage = $('stage');
  stage.addEventListener('pointerdown', (e) => {
    if (e.target.closest('button,a,.menu')) return;
    audio();
    if (e.clientX > innerWidth * 0.62 && e.pointerType !== 'mouse') return;
    input.stickId = e.pointerId; input.sx = e.clientX; input.sy = e.clientY;
    stickEl.style.left = e.clientX + 'px'; stickEl.style.top = e.clientY + 'px'; stickEl.classList.add('on');
    knob.style.transform = '';
    try { stage.setPointerCapture(e.pointerId); } catch { /* ignore */ }
    e.preventDefault();
  });
  stage.addEventListener('pointermove', (e) => {
    if (e.pointerId !== input.stickId) return;
    let dx = e.clientX - input.sx, dy = e.clientY - input.sy; const m = Math.hypot(dx, dy), R = 52;
    if (m > R) { dx *= R / m; dy *= R / m; }
    knob.style.transform = `translate(${dx}px,${dy}px)`;
    const k = Math.min(1, m / R) > 0.18 ? 1 / R : 0;
    input.x = dx * k; input.z = -dy * k;
  });
  const endStick = (e) => { if (e.pointerId !== input.stickId) return; input.stickId = null; input.x = input.z = 0; stickEl.classList.remove('on'); };
  stage.addEventListener('pointerup', endStick); stage.addEventListener('pointercancel', endStick);
  document.addEventListener('contextmenu', (e) => e.preventDefault());
  document.addEventListener('gesturestart', (e) => e.preventDefault());

  const btnPass = $('btn-pass'), btnShoot = $('btn-shoot'), powerEl = $('power');
  function press(btn, down) {
    btn.addEventListener('pointerdown', (e) => { e.preventDefault(); e.stopPropagation(); audio(); btn.classList.add('down'); try { btn.setPointerCapture(e.pointerId); } catch { /* ignore */ } down(true); });
    const up = (e) => { e.preventDefault(); if (!btn.classList.contains('down')) return; btn.classList.remove('down'); down(false); };
    btn.addEventListener('pointerup', up); btn.addEventListener('pointercancel', up); btn.addEventListener('lostpointercapture', up);
  }
  press(btnPass, (d) => { if (d) actPass(); });
  press(btnShoot, (d) => { d ? shootDown() : shootUp(); });

  const KEYMAP = { ArrowLeft: 'l', a: 'l', A: 'l', ArrowRight: 'r', d: 'r', D: 'r', ArrowUp: 'u', w: 'u', W: 'u', ArrowDown: 'dn', s: 'dn', S: 'dn' };
  addEventListener('keydown', (e) => {
    if (g.state === 'menu' && (e.key === 'Enter')) { start(); return; }
    if (KEYMAP[e.key]) { input.keys.add(KEYMAP[e.key]); e.preventDefault(); }
    if (e.repeat) return;
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') { e.preventDefault(); audio(); shootDown(); }
    if (e.key === 'x' || e.key === 'X' || e.key === 'j' || e.key === 'J') { audio(); actPass(); }
    if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') togglePause();
  });
  addEventListener('keyup', (e) => {
    if (KEYMAP[e.key]) input.keys.delete(KEYMAP[e.key]);
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') shootUp();
  });
  function readMove() {
    if (input.stickId != null) return { x: input.x, z: input.z };
    const k = input.keys; let x = (k.has('r') ? 1 : 0) - (k.has('l') ? 1 : 0), z = (k.has('u') ? 1 : 0) - (k.has('dn') ? 1 : 0);
    const m = Math.hypot(x, z); if (m > 1) { x /= m; z /= m; } return { x, z };
  }

  // ---------- actions ----------
  const playing = () => g.state === 'play';
  function actPass() {
    if (!playing()) return; const p = g.jude;
    if (g.ball.owner === p) { const mv = readMove(); let dx = mv.x, dz = mv.z; if (Math.hypot(dx, dz) < 0.3) { dx = p.fx; dz = p.fz; } kick(p, dx, dz, 23, 1.6); }
    else tackle(p);
  }
  function shootDown() {
    if (!playing()) return;
    if (g.ball.owner !== g.jude) { tackle(g.jude); return; }
    input.shootHeld = true; input.shootT = 0;
  }
  function shootUp() {
    if (!input.shootHeld) return; input.shootHeld = false; powerEl.style.height = '0';
    if (!playing() || g.ball.owner !== g.jude) return;
    const c = Math.min(1, input.shootT / 0.75), mv = readMove();
    let aim = mv.x > 0.35 ? 4.7 : mv.x < -0.35 ? -4.7 : (Math.random() - 0.5) * 5;
    shoot(g.jude, aim, c, 1);
  }
  function kick(p, dx, dz, speed, vy) {
    const b = g.ball, m = Math.hypot(dx, dz) || 1;
    b.owner = null; b.vx = dx / m * speed + p.vx * 0.25; b.vz = dz / m * speed + p.vz * 0.25; b.vy = vy; b.last = p.team; b.saveRoll = false; b.saveBy = null;
    p.kickCD = 0.32; p.fx = dx / m; p.fz = dz / m; sfx.kick(Math.min(1, speed / 45));
  }
  function shoot(p, aimX, c, errScale) {
    const b = g.ball, gz = p.team === 'J' ? LEN + 1 : -1, dist = Math.abs(gz - b.z);
    const err = (Math.random() - 0.5) * dist * 0.07 * errScale * (1 + c * 0.6);
    const tx = aimX + err, dx = tx - b.x, dz = gz - b.z, d = Math.hypot(dx, dz);
    const speed = 25 + 23 * c, t = d / speed;
    let h = 0.5 + 2.3 * c * Math.random() + (c > 0.93 ? 2.6 : 0) + Math.max(0, dist - 34) * 0.03;
    const vy = (h + 0.5 * G * t * t) / t;
    kick(p, dx, dz, speed, Math.min(vy, 18));
    if (p.team === 'J') flash(c > 0.93 ? 'Max power!' : c > 0.6 ? 'Rocket!' : '');
  }
  function tackle(p) {
    if (p.tackleT > 0 || p.stunT > 0 || p.tackleCD > 0) return;
    const b = g.ball, dx = b.x - p.x, dz = b.z - p.z, m = Math.hypot(dx, dz) || 1;
    p.tackleT = 0.28; p.tackleCD = 0.55; p.vx = dx / m * 21; p.vz = dz / m * 21; p.fx = dx / m; p.fz = dz / m;
  }

  // ---------- game flow ----------
  function setLevel(i) { g.level = i; store.set('level', i); document.querySelectorAll('.levels button').forEach((b) => { const on = +b.dataset.level === i; b.classList.toggle('on', on); b.setAttribute('aria-checked', on); }); }
  document.querySelectorAll('.levels button').forEach((b) => b.addEventListener('click', () => setLevel(+b.dataset.level)));
  setLevel(g.level);
  $('best').textContent = g.best;
  $('play').addEventListener('click', () => { audio(); start(); });
  $('pause').addEventListener('click', togglePause);

  function start() {
    g.score = { J: 0, C: 0 }; g.clock = 180; g.golden = false; updScore();
    $('menu').hidden = true; kickoff(Math.random() < 0.5 ? 'J' : 'C');
  }
  function kickoff(team) {
    g.kickoffTeam = team; const b = g.ball;
    Object.assign(b, { x: 0, y: 0, z: 50, vx: 0, vy: 0, vz: 0, owner: null, saveRoll: false, saveBy: null });
    for (const p of players) Object.assign(p, { vx: 0, vz: 0, kickCD: 0, stunT: 0, tackleT: 0, tackleCD: 0, holdT: 0, dive: 0, diveT: 0 });
    Object.assign(g.kJ, { x: 0, z: 1.4, fz: 1 }); Object.assign(g.kC, { x: 0, z: LEN - 1.4, fz: -1 });
    if (team === 'J') { Object.assign(g.jude, { x: 0, z: 48.8, fx: 0, fz: 1 }); Object.assign(g.cpu, { x: 0, z: 61, fx: 0, fz: -1 }); b.owner = g.jude; }
    else { Object.assign(g.cpu, { x: 0, z: 51.2, fx: 0, fz: -1 }); Object.assign(g.jude, { x: 0, z: 39, fx: 0, fz: 1 }); b.owner = g.cpu; }
    g.state = 'kickoff'; g.timer = 1.1; g.cam.z = b.z - 24; g.cam.x = 0;
    flash(team === 'J' ? 'Your kickoff' : 'Rival kickoff');
    sfx.whistle();
  }
  function togglePause() {
    if (g.state === 'menu' || g.state === 'over') return;
    if (g.state === 'paused') { g.state = g.prev; $('menu').hidden = true; return; }
    g.prev = g.state; g.state = 'paused';
    showMenu('Paused. ' + `${g.score.J}–${g.score.C}, ${fmt(g.clock)} left.`, 'RESUME');
  }
  function showMenu(msg, label) { $('menu-msg').textContent = msg; $('play').textContent = label; $('menu').hidden = false; }
  $('play').addEventListener('click', (e) => { if (g.state === 'paused') { e.stopImmediatePropagation(); togglePause(); } }, true);

  let lastGoalTeam = 'J';
  function goal(team) {
    lastGoalTeam = team; g.score[team]++; updScore(); g.state = 'goal'; g.timer = 2.4; g.ball.owner = null;
    const bn = $('banner'); bn.className = 'banner' + (team === 'C' ? ' cpu' : ''); bn.querySelector('img').hidden = team !== 'J';
    bn.querySelector('strong').textContent = team === 'J' ? 'GOAL!' : 'RIVAL SCORES';
    bn.hidden = false; void bn.offsetWidth; bn.style.animation = 'none'; void bn.offsetWidth; bn.style.animation = '';
    if (team === 'J') { sfx.cheer(); confetti(); buzz(60); } else sfx.groan();
  }
  function endMatch() {
    g.state = 'over'; sfx.whistle(); const { J, C } = g.score;
    let msg;
    if (J > C) { g.streak++; if (g.streak > g.best) { g.best = g.streak; store.set('best', g.best); } msg = `Jude wins ${J}–${C}! Win streak: ${g.streak}. Try ${LEVELS[Math.min(2, g.level + 1)].name} next.`; sfx.cheer(); confetti(); }
    else { g.streak = 0; msg = `Rival wins ${C}–${J}. Run at the keeper's weak side and power up the shot.`; }
    store.set('streak', g.streak); $('best').textContent = g.best;
    showMenu(msg, 'PLAY AGAIN');
  }
  function updScore() { $('s-jude').textContent = g.score.J; $('s-cpu').textContent = g.score.C; }
  const fmt = (s) => { s = Math.max(0, Math.ceil(s)); return `${s / 60 | 0}:${String(s % 60).padStart(2, '0')}`; };
  let toastT = 0;
  function flash(msg) { if (!msg) return; const t = $('toast'); t.textContent = msg; t.hidden = false; toastT = 1.3; }

  // ---------- simulation ----------
  const clamp = (v, a, b) => Math.max(a, Math.min(b, v));
  const dist = (a, b) => Math.hypot(a.x - b.x, a.z - b.z);
  function steer(p, tx, tz, speed, dt, accel = 10) {
    let dx = tx, dz = tz; const m = Math.hypot(dx, dz); if (m > 1) { dx /= m; dz /= m; }
    p.vx += (dx * speed - p.vx) * Math.min(1, accel * dt); p.vz += (dz * speed - p.vz) * Math.min(1, accel * dt);
    if (m > 0.2) { p.fx = dx / (Math.hypot(dx, dz) || 1); p.fz = dz / (Math.hypot(dx, dz) || 1); }
  }
  function moveP(p, dt) {
    p.x = clamp(p.x + p.vx * dt, -W2 - 2, W2 + 2); p.z = clamp(p.z + p.vz * dt, -2, LEN + 2);
    const sp = Math.hypot(p.vx, p.vz); p.run += sp * dt * 0.9;
    for (const k of ['kickCD', 'stunT', 'tackleCD', 'diveT']) p[k] = Math.max(0, p[k] - dt);
  }

  function updJude(dt) {
    const p = g.jude, b = g.ball;
    if (p.tackleT > 0) {
      p.tackleT -= dt;
      if (b.owner === g.cpu && dist(p, b) < 1.9) {
        if (Math.random() < L().myTackle) { b.owner = null; b.vx = p.fx * 8; b.vz = p.fz * 8 + 2; b.vy = 1.5; g.cpu.stunT = 0.6; g.cpu.kickCD = 0.5; flash('Won it!'); sfx.kick(0.3); }
        else { p.stunT = 0.45; flash('Missed tackle'); }
        p.tackleT = 0;
      } else if (p.tackleT <= 0) p.stunT = 0.25;
      moveP(p, dt); return;
    }
    if (p.stunT > 0) { p.vx *= 0.85; p.vz *= 0.85; moveP(p, dt); return; }
    const mv = readMove();
    steer(p, mv.x, mv.z, b.owner === p ? 12 : 13.5, dt, 12);
    moveP(p, dt);
    if (input.shootHeld) { input.shootT += dt; powerEl.style.height = Math.min(100, input.shootT / 0.75 * 100) + '%'; }
  }

  function updCpu(dt) {
    const p = g.cpu, b = g.ball, j = g.jude, lv = L();
    if (p.tackleT > 0) {
      p.tackleT -= dt;
      if (b.owner === j && dist(p, b) < 1.8) {
        if (Math.random() < lv.tackleWin) { b.owner = p; j.stunT = 0.55; j.kickCD = 0.5; flash('Rival steals it'); sfx.kick(0.3); input.shootHeld = false; powerEl.style.height = '0'; }
        else p.stunT = 0.5;
        p.tackleT = 0;
      }
      moveP(p, dt); return;
    }
    if (p.stunT > 0) { p.vx *= 0.85; p.vz *= 0.85; moveP(p, dt); return; }
    if (b.owner === p) {
      // attack Jude's goal (z = 0)
      let tx = Math.sin(g.t * 0.9) * 9 - p.x * 0.15, tz = -1;
      tx *= 0.12;
      const ahead = j.z < p.z && p.z - j.z < 6 && Math.abs(j.x - p.x) < 3.2;
      if (ahead) tx += Math.sign(p.x - j.x || (Math.random() - 0.5)) * 1.3;
      if (Math.abs(p.x) > 20) tx -= Math.sign(p.x) * 0.6;
      steer(p, tx, tz, lv.cpuSpeed * 0.92, dt, 8);
      p.holdT += dt;
      const inRange = p.z < lv.shootZ;
      if ((inRange && (Math.random() < dt * 1.6 || p.z < 13)) || (p.holdT > 9 && p.z < 45)) {
        const k = g.kJ, aim = k.x > 0 ? -4.6 : 4.6;
        shoot(p, aim * (0.7 + Math.random() * 0.3), 0.35 + Math.random() * 0.5 + g.level * 0.05, 1.15 - g.level * 0.15);
        p.holdT = 0;
      }
    } else {
      p.holdT = 0;
      let tx, tz;
      if (b.owner === j) {
        // goal-side defending: stay between Jude and goal, then tackle
        tx = j.x + (j.x - g.kC.x) * 0.08 - p.x; tz = Math.min(LEN - 2, j.z + 1.7) - p.z;
        if (dist(p, j) < 2.3 && p.tackleCD <= 0 && Math.random() < dt * 3) { p.tackleCD = lv.tackleCD; tackle(p); moveP(p, dt); return; }
      } else if (b.owner && b.owner.role === 'keeper') {
        tx = (b.owner === g.kC ? 0 : b.x * 0.5) - p.x; tz = (b.owner === g.kC ? 70 : 22) - p.z;
      } else {
        const lead = 0.35; tx = b.x + b.vx * lead - p.x; tz = b.z + b.vz * lead - p.z;
      }
      steer(p, tx, tz, lv.cpuSpeed, dt, 9);
    }
    moveP(p, dt);
  }

  function updKeeper(k, dt) {
    const b = g.ball, home = k.team === 'J' ? 1.4 : LEN - 1.4, lv = L();
    const speed = k.team === 'J' ? lv.myKeep : lv.keep;
    if (b.owner === k) {
      k.holdT += dt; steer(k, 0, 0, 0, dt); moveP(k, dt);
      if (k.holdT > 0.9) { const mate = k.team === 'J' ? g.jude : g.cpu; const dx = mate.x - k.x, dz = mate.z + (k.team === 'J' ? 3 : -3) - k.z; kick(k, dx, dz, clamp(Math.hypot(dx, dz) * 0.9, 16, 30), 5); k.holdT = 0; }
      return;
    }
    k.holdT = 0;
    const tx = clamp(b.x * 0.75, -GOAL_W + 0.8, GOAL_W - 0.8);
    let tz = home + (k.team === 'J' ? 1 : -1) * clamp(Math.abs(b.z - home) * 0.06, 0, 2.5);
    if (k.diveT > 0) { moveP(k, dt); return; }
    steer(k, (tx - k.x) * 0.9, (tz - k.z), speed, dt, 10); moveP(k, dt);
    // shot coming? decide the save about half a second out, then dive
    const toward = k.team === 'J' ? b.vz < -6 : b.vz > 6;
    if (!b.owner && toward && !b.saveRoll && b.last !== k.team) {
      const t = (k.z - b.z) / b.vz;
      if (t > 0 && t < 0.5) {
        b.saveRoll = true;
        const px = b.x + b.vx * t, py = b.y + b.vy * t - 0.5 * G * t * t, dx = px - k.x, sp = Math.hypot(b.vx, b.vz);
        const reach = k.team === 'C' ? lv.keepReach : 1.6, cover = reach + (k.team === 'C' ? lv.dive : lv.myDive) * t;
        if (Math.abs(dx) < cover + 1.5 && Math.abs(px) < GOAL_W + 1.5) { k.dive = Math.sign(dx) || 1; k.diveT = Math.max(0.35, t + 0.25); k.vx = clamp(dx / Math.max(t, 0.12), -14, 14); k.vz = 0; }
        const chance = Math.abs(dx) < cover && py < 3.4 ? (sp > 42 ? 0.45 : sp > 34 ? 0.68 : 0.92) : 0;
        if (Math.random() < chance) b.saveBy = k;
      }
    }
  }
  function applySave(k) {
    const b = g.ball, sp = Math.hypot(b.vx, b.vz); b.saveBy = null;
    if (sp < 31) { b.owner = k; b.vx = b.vz = b.vy = 0; k.holdT = 0; flash(k.team === 'C' ? 'Saved!' : 'Great save, keeper!'); }
    else { b.vz *= -0.35; b.vx = (Math.random() - 0.5) * 16; b.vy = 5; b.last = k.team; k.kickCD = 0.5; flash(k.team === 'C' ? 'Parried!' : 'Keeper tips it away!'); }
    sfx.kick(0.5);
  }

  function updBall(dt) {
    const b = g.ball;
    if (b.owner) {
      const p = b.owner, off = p.role === 'keeper' ? 0.6 : 1.05;
      const tx = p.x + p.fx * off + (p.role === 'field' ? 0.3 : 0), tz = p.z + p.fz * off;
      b.x += (tx - b.x) * Math.min(1, 18 * dt); b.z += (tz - b.z) * Math.min(1, 18 * dt);
      b.y = p.role === 'keeper' ? 1.6 : 0; b.vx = p.vx; b.vz = p.vz; b.vy = 0;
      b.spin += Math.hypot(p.vx, p.vz) * dt * 1.2;
      return;
    }
    b.x += b.vx * dt; b.z += b.vz * dt; b.y += b.vy * dt;
    if (b.y > 0) b.vy -= G * dt;
    if (b.y <= 0) { b.y = 0; if (b.vy < -3) { b.vy = -b.vy * 0.45; } else b.vy = 0; const f = Math.pow(0.35, dt); b.vx *= f; b.vz *= f; }
    b.spin += Math.hypot(b.vx, b.vz) * dt * 1.2;
    if (b.saveBy) { const k = b.saveBy; if (k.team === 'J' ? b.z <= k.z + 0.6 : b.z >= k.z - 0.6) { applySave(k); return; } }

    // posts & crossbar
    for (const gz of [0, LEN]) {
      const crossing = (gz === LEN && b.z > LEN - 0.3 && b.z < LEN + 0.6) || (gz === 0 && b.z < 0.3 && b.z > -0.6);
      if (!crossing) continue;
      const nearPost = Math.abs(Math.abs(b.x) - GOAL_W) < 0.45 && b.y < GOAL_H;
      const nearBar = Math.abs(b.x) < GOAL_W && Math.abs(b.y - GOAL_H) < 0.4;
      if (nearPost || nearBar) { b.vz = -b.vz * 0.55; b.z = gz === LEN ? LEN - 0.35 : 0.35; if (nearBar) b.vy = -Math.abs(b.vy) * 0.5; flash('Off the woodwork!'); sfx.post(); }
    }
    // goals / out
    if (b.z > LEN || b.z < 0) {
      const team = b.z > LEN ? 'J' : 'C';
      if (Math.abs(b.x) < GOAL_W && b.y < GOAL_H) { goal(team); return; }
      restartWith(team === 'J' ? g.kC : g.kJ, 'Goal kick'); return;
    }
    if (Math.abs(b.x) > W2) { restartWith(b.last === 'J' ? g.kC : g.kJ, 'Out of play'); return; }

    // pickups
    if (b.y < 1.7) {
      let best = null, bd = 1.45;
      for (const p of players) {
        if (p.kickCD > 0 || p.stunT > 0 || p.diveT > 0.3) continue;
        if (p.role === 'keeper' && Math.abs(p.z - (p.team === 'J' ? 1.4 : LEN - 1.4)) > 4) continue;
        const d = dist(p, b); if (p.role === 'field' && Math.hypot(b.vx, b.vz) > 28 && d > 0.8) continue; if (d < bd) { bd = d; best = p; }
      }
      if (best) { b.owner = best; b.last = best.team; b.saveRoll = false; if (best === g.jude) buzz(8); }
    }
  }
  function restartWith(k, msg) {
    const b = g.ball; b.saveBy = null; b.owner = k; b.vx = b.vz = b.vy = 0; b.y = 1.6; k.x = 0; k.z = k.team === 'J' ? 1.4 : LEN - 1.4; k.holdT = -0.4; b.x = k.x; b.z = k.z; flash(msg);
    const mate = k.team === 'J' ? g.jude : g.cpu; mate.z = clamp(mate.z, k.team === 'J' ? 0 : 55, k.team === 'J' ? 45 : LEN);
  }
  function separate() {
    const a = g.jude, c = g.cpu, d = dist(a, c);
    if (d < 1.15) { if (d < 0.001) { a.x += 0.05; return; } const push = (1.15 - d) / 2, nx = (a.x - c.x) / d, nz = (a.z - c.z) / d; a.x += nx * push; a.z += nz * push; c.x -= nx * push; c.z -= nz * push; }
  }

  function step(dt) {
    g.t += dt;
    if (toastT > 0) { toastT -= dt; if (toastT <= 0) $('toast').hidden = true; }
    updParts(dt);
    if (g.state === 'menu' || g.state === 'paused' || g.state === 'over') return;
    if (g.state === 'kickoff') { g.timer -= dt; if (g.timer <= 0) { g.state = 'play'; } }
    if (g.state === 'goal') {
      g.timer -= dt; const b = g.ball; b.vx *= 0.9; b.vz *= 0.9; b.x += b.vx * dt; b.z = clamp(b.z + b.vz * dt, -GOAL_D + 0.4, LEN + GOAL_D - 0.4); b.y = Math.max(0, b.y - 3 * dt);
      for (const p of players) { p.vx *= 0.9; p.vz *= 0.9; moveP(p, dt); }
      if (g.timer <= 0) {
        $('banner').hidden = true; const { J, C } = g.score;
        if (J >= 5 || C >= 5 || g.golden) endMatch(); else kickoff(lastGoalTeam === 'J' ? 'C' : 'J');
      }
      return;
    }
    if (g.state === 'play') {
      g.clock -= dt;
      if (g.clock <= 0) {
        g.clock = 0;
        if (g.score.J !== g.score.C) { endMatch(); return; }
        if (!g.golden) { g.golden = true; flash('Golden goal! Next goal wins'); sfx.whistle(); }
      }
      updJude(dt); updCpu(dt); updKeeper(g.kJ, dt); updKeeper(g.kC, dt); separate(); updBall(dt);
    } else { for (const p of players) { p.vx = p.vz = 0; } updBall(dt); }
    $('clock').textContent = g.golden ? 'GG' : fmt(g.clock);
    const has = g.ball.owner === g.jude;
    btnPass.textContent = has ? 'PASS' : 'TACKLE';
    btnShoot.lastElementChild.textContent = has ? 'SHOOT' : 'TACKLE';
    btnPass.classList.toggle('tackle', !has); btnShoot.classList.toggle('tackle', !has);
  }

  // ---------- particles ----------
  function confetti() {
    const cols = ['#39e05f', '#f2b705', '#ffffff', '#1fbf3f', '#ff5a3c'];
    for (let i = 0; i < 140; i++) g.parts.push({ x: innerWidth * (0.2 + Math.random() * 0.6), y: innerHeight * 0.35, vx: (Math.random() - 0.5) * 900, vy: -Math.random() * 900 - 200, r: Math.random() * 6.28, vr: (Math.random() - 0.5) * 12, c: cols[i % cols.length], life: 2.2 + Math.random() });
  }
  function updParts(dt) { for (const p of g.parts) { p.vy += 1400 * dt; p.vx *= 0.99; p.x += p.vx * dt; p.y += p.vy * dt; p.r += p.vr * dt; p.life -= dt; } g.parts = g.parts.filter((p) => p.life > 0 && p.y < innerHeight + 40); }

  // ---------- rendering ----------
  let W = 0, H = 0, DPR = 1, F = 1, HOR = 0, EYE = 20, FOLLOW = 0.5;
  function resize() {
    DPR = Math.min(2, devicePixelRatio || 1); W = innerWidth; H = innerHeight;
    cv.width = W * DPR | 0; cv.height = H * DPR | 0; ctx.setTransform(DPR, 0, 0, DPR, 0, 0);
    const portrait = H > W;
    F = portrait ? Math.max(W * 0.62, H * 0.52) : Math.max(W * 0.5, H * 1.05);
    HOR = H * (portrait ? 0.1 : 0.06);
    EYE = (H * 0.64 - HOR) * 24 / F;
    FOLLOW = portrait ? 0.88 : 0.45;
  }
  addEventListener('resize', resize); resize();

  const NEAR = 3;
  function P(x, y, z) {
    const d = Math.max(NEAR, z - g.cam.z), s = F / d;
    return { x: W / 2 + (x - g.cam.x) * s, y: HOR + (EYE - y) * s, s };
  }
  function poly(pts, fill) { ctx.beginPath(); pts.forEach((p, i) => (i ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y))); ctx.closePath(); ctx.fillStyle = fill; ctx.fill(); }
  function line3(pts, w, col) {
    ctx.beginPath(); let started = false;
    for (const [x, y, z] of pts) { if (z - g.cam.z < NEAR) { started = false; continue; } const p = P(x, y, z); started ? ctx.lineTo(p.x, p.y) : ctx.moveTo(p.x, p.y); started = true; }
    ctx.lineWidth = w; ctx.strokeStyle = col; ctx.stroke();
  }
  function quad(x0, x1, z0, z1, fill) {
    const zn = Math.max(z0, g.cam.z + NEAR); if (z1 <= zn) return;
    poly([P(x0, 0, zn), P(x1, 0, zn), P(x1, 0, z1), P(x0, 0, z1)], fill);
  }

  function drawWorld() {
    // sky & stadium
    const sky = ctx.createLinearGradient(0, 0, 0, H * 0.4);
    sky.addColorStop(0, '#060b14'); sky.addColorStop(1, '#16263a'); ctx.fillStyle = sky; ctx.fillRect(0, 0, W, H);
    const far = P(0, 0, LEN + 14);
    const standTop = P(0, 14, LEN + 16).y;
    ctx.fillStyle = '#0d1219'; ctx.fillRect(0, standTop, W, far.y - standTop + 2);
    // crowd dots
    ctx.globalAlpha = 0.55;
    for (let i = 0; i < 160; i++) { const sx = (i * 97.3 + (g.t * 2 % 1)) % W, sy = standTop + ((i * 37) % Math.max(4, far.y - standTop)); ctx.fillStyle = ['#c3141f', '#39e05f', '#e6e6e6', '#f2b705'][i % 4]; ctx.fillRect(sx, sy, 2.2, 2.2); }
    ctx.globalAlpha = 1;
    // floodlights
    for (const sx of [W * 0.12, W * 0.88]) { const gl = ctx.createRadialGradient(sx, standTop - 8, 2, sx, standTop - 8, 70); gl.addColorStop(0, 'rgba(255,255,230,.9)'); gl.addColorStop(1, 'rgba(255,255,230,0)'); ctx.fillStyle = gl; ctx.fillRect(sx - 70, standTop - 78, 140, 140); }
    // surround + grass stripes
    quad(-W2 - 14, W2 + 14, -20, LEN + 14, '#1c5a2a');
    const stripe = 6.25;
    for (let z = 0, i = 0; z < LEN; z += stripe, i++) quad(-W2, W2, z, z + stripe, i % 2 ? '#2f8f3e' : '#2a8238');
    // ad boards behind far goal
    const ab0 = P(-W2 - 6, 1.2, LEN + 7), ab1 = P(W2 + 6, 0, LEN + 7);
    const grad = ctx.createLinearGradient(ab0.x, 0, ab1.x, 0); grad.addColorStop(0, '#c3141f'); grad.addColorStop(0.5, '#111'); grad.addColorStop(1, '#c3141f');
    ctx.fillStyle = grad; ctx.fillRect(ab0.x, ab0.y, ab1.x - ab0.x, ab1.y - ab0.y);
    ctx.fillStyle = '#fff'; ctx.font = `900 ${Math.max(8, (ab1.y - ab0.y) * 0.7)}px system-ui`; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('BE FIERCE  •  JUDE SHOOTER  •  BE FIERCE', (ab0.x + ab1.x) / 2, (ab0.y + ab1.y) / 2);
    // lines
    const lw = (z) => Math.max(1, P(0, 0, z).s * 0.18);
    const L3 = (pts) => line3(pts, lw((pts[0][2] + pts[pts.length - 1][2]) / 2), 'rgba(255,255,255,.85)');
    L3([[-W2, 0, 0], [-W2, 0, LEN]]); L3([[W2, 0, 0], [W2, 0, LEN]]);
    L3([[-W2, 0, 0], [W2, 0, 0]]); L3([[-W2, 0, LEN], [W2, 0, LEN]]); L3([[-W2, 0, 50], [W2, 0, 50]]);
    const circ = []; for (let a = 0; a <= 64; a++) circ.push([Math.cos(a / 64 * 6.283) * 8, 0, 50 + Math.sin(a / 64 * 6.283) * 8]); L3(circ);
    for (const [z0, dir] of [[0, 1], [LEN, -1]]) {
      L3([[-16, 0, z0], [-16, 0, z0 + 16 * dir], [16, 0, z0 + 16 * dir], [16, 0, z0]]);
      L3([[-8, 0, z0], [-8, 0, z0 + 6 * dir], [8, 0, z0 + 6 * dir], [8, 0, z0]]);
      const spot = P(0, 0, z0 + 11 * dir); if (z0 + 11 * dir - g.cam.z > NEAR) { ctx.fillStyle = '#fff'; ctx.beginPath(); ctx.arc(spot.x, spot.y, Math.max(1.5, spot.s * 0.2), 0, 7); ctx.fill(); }
    }
  }

  function drawGoal(z0) {
    const dir = z0 === 0 ? -1 : 1, back = z0 + GOAL_D * dir;
    const net = 'rgba(255,255,255,.35)';
    for (let i = 0; i <= 12; i++) { const x = -GOAL_W + i; line3([[x, GOAL_H, z0], [x, GOAL_H * 0.7, back], [x, 0, back]], 1, net); }
    for (let h = 0; h <= GOAL_H; h += 0.8) line3([[-GOAL_W, h, back], [GOAL_W, h, back]], 1, net);
    for (const sx of [-GOAL_W, GOAL_W]) { for (let i = 0; i <= 4; i++) line3([[sx, i, z0], [sx, Math.min(i, GOAL_H * 0.7), back]], 1, net); }
    const pw = Math.max(2, P(0, 0, z0).s * 0.28);
    line3([[-GOAL_W, 0, z0], [-GOAL_W, GOAL_H, z0], [GOAL_W, GOAL_H, z0], [GOAL_W, 0, z0]], pw, '#f4f6f2');
  }

  function rr(x, y, w, h, r) { ctx.beginPath(); ctx.moveTo(x + r, y); ctx.arcTo(x + w, y, x + w, y + h, r); ctx.arcTo(x + w, y + h, x, y + h, r); ctx.arcTo(x, y + h, x, y, r); ctx.arcTo(x, y, x + w, y, r); ctx.closePath(); }

  function drawPlayer(p) {
    if (p.z - g.cam.z < NEAR + 0.5) return;
    const f = P(p.x, 0, p.z), s = f.s, k = p.kit, isJude = p === g.jude;
    const lean = p.diveT > 0 ? p.dive * Math.min(1, (0.55 - p.diveT) * 5) : 0;
    const sp = Math.hypot(p.vx, p.vz), ph = Math.sin(p.run * 2.2) * Math.min(1, sp / 6);
    // shadow + owner ring
    ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.beginPath(); ctx.ellipse(f.x, f.y, s * 0.9, s * 0.32, 0, 0, 7); ctx.fill();
    if (g.ball.owner === p) { ctx.strokeStyle = isJude ? '#39e05f' : p.team === 'C' ? '#ff4a4a' : '#ffffff'; ctx.lineWidth = Math.max(1.5, s * 0.1); ctx.beginPath(); ctx.ellipse(f.x, f.y, s * 1.15, s * 0.42, 0, 0, 7); ctx.stroke(); }
    ctx.save(); ctx.translate(f.x, f.y);
    if (lean) { ctx.rotate(lean * 1.1); }
    const hip = -1.55 * s, shoulder = -2.85 * s;
    // legs
    ctx.lineCap = 'round';
    for (const side of [-1, 1]) {
      const swing = ph * side * 0.45 * s, kx = side * 0.24 * s;
      ctx.strokeStyle = '#e9b48e'; ctx.lineWidth = s * 0.26; ctx.beginPath(); ctx.moveTo(kx, hip); ctx.lineTo(kx + swing * 0.5, -0.9 * s); ctx.stroke();
      ctx.strokeStyle = k.socks; ctx.lineWidth = s * 0.3; ctx.beginPath(); ctx.moveTo(kx + swing * 0.5, -0.95 * s); ctx.lineTo(kx + swing, -0.18 * s + Math.abs(swing) * 0.2); ctx.stroke();
      ctx.fillStyle = k.boots; ctx.beginPath(); ctx.ellipse(kx + swing, -0.1 * s + Math.abs(swing) * 0.2, s * 0.24, s * 0.13, 0, 0, 7); ctx.fill();
    }
    // shorts
    const sg = ctx.createLinearGradient(-0.6 * s, 0, 0.6 * s, 0); sg.addColorStop(0, shade(k.shorts, -30)); sg.addColorStop(0.45, k.shorts); sg.addColorStop(1, shade(k.shorts, -45));
    ctx.fillStyle = sg; rr(-0.58 * s, hip - 0.15 * s, 1.16 * s, 0.75 * s, s * 0.12); ctx.fill();
    // arms
    for (const side of [-1, 1]) {
      const sw = -ph * side * 0.4 * s, up = p.diveT > 0 ? -1.2 * s : 0;
      ctx.strokeStyle = k.shirt; ctx.lineWidth = s * 0.3; ctx.beginPath(); ctx.moveTo(side * 0.55 * s, shoulder + 0.15 * s); ctx.lineTo(side * 0.72 * s + sw * 0.4, shoulder + 0.55 * s + up * 0.4); ctx.stroke();
      ctx.strokeStyle = k.skin || '#e9b48e'; ctx.lineWidth = s * 0.22; ctx.beginPath(); ctx.moveTo(side * 0.72 * s + sw * 0.4, shoulder + 0.55 * s + up * 0.4); ctx.lineTo(side * 0.8 * s + sw, shoulder + 1.15 * s + up); ctx.stroke();
      if (k.gloves) { ctx.fillStyle = k.gloves; ctx.beginPath(); ctx.arc(side * 0.8 * s + sw, shoulder + 1.2 * s + up, s * 0.17, 0, 7); ctx.fill(); }
    }
    // torso
    const tg = ctx.createLinearGradient(-0.65 * s, shoulder, 0.65 * s, hip);
    tg.addColorStop(0, k.shirt2); tg.addColorStop(0.5, k.shirt); tg.addColorStop(1, shade(k.shirt, -35));
    ctx.fillStyle = tg; rr(-0.62 * s, shoulder, 1.24 * s, hip - shoulder + 0.1 * s, s * 0.22); ctx.fill();
    ctx.strokeStyle = k.trim; ctx.lineWidth = Math.max(1, s * 0.08); ctx.beginPath(); ctx.moveTo(-0.22 * s, shoulder + 0.02 * s); ctx.lineTo(0, shoulder + 0.25 * s); ctx.lineTo(0.22 * s, shoulder + 0.02 * s); ctx.stroke();
    if (k.crest) { ctx.fillStyle = k.crest; rr(-0.2 * s, shoulder + 0.4 * s, 0.4 * s, 0.42 * s, s * 0.08); ctx.fill(); ctx.fillStyle = k.shirt; ctx.beginPath(); ctx.arc(0, shoulder + 0.68 * s, s * 0.09, 0, 7); ctx.fill(); }
    // head (big-head arcade style)
    const hy = shoulder - 0.75 * s, hr = 0.78 * s;
    if (isJude && headImg.complete && headImg.naturalWidth) {
      const hw = hr * 2.05, hh = hw * headImg.naturalHeight / headImg.naturalWidth;
      ctx.drawImage(headImg, -hw / 2, hy - hh * 0.55, hw, hh);
    } else {
      const skin = k.skin || '#e9b48e';
      const hgd = ctx.createRadialGradient(-hr * 0.3, hy - hr * 0.3, hr * 0.2, 0, hy, hr * 1.1); hgd.addColorStop(0, shade(skin, 18)); hgd.addColorStop(1, shade(skin, -30));
      ctx.fillStyle = hgd; ctx.beginPath(); ctx.ellipse(0, hy, hr * 0.85, hr, 0, 0, 7); ctx.fill();
      ctx.fillStyle = k.hair || '#3a2416'; ctx.beginPath(); ctx.ellipse(0, hy - hr * 0.45, hr * 0.9, hr * 0.62, 0, Math.PI, 0); ctx.fill();
      const look = p.fz < 0 ? 1 : 0.35; // facing camera shows eyes
      ctx.globalAlpha = look; ctx.fillStyle = '#1b1b1b';
      ctx.beginPath(); ctx.arc(-hr * 0.3, hy + hr * 0.05, hr * 0.09, 0, 7); ctx.arc(hr * 0.3, hy + hr * 0.05, hr * 0.09, 0, 7); ctx.fill();
      ctx.strokeStyle = '#6b2b1b'; ctx.lineWidth = Math.max(1, hr * 0.08); ctx.beginPath(); ctx.arc(0, hy + hr * 0.25, hr * 0.28, 0.2, Math.PI - 0.2); ctx.stroke();
      ctx.globalAlpha = 1;
    }
    ctx.restore();
    if (isJude) { // marker
      const m = P(p.x, 5.2 + Math.sin(g.t * 5) * 0.15, p.z); ctx.fillStyle = '#39e05f';
      ctx.beginPath(); ctx.moveTo(m.x, m.y + m.s * 0.5); ctx.lineTo(m.x - m.s * 0.4, m.y); ctx.lineTo(m.x + m.s * 0.4, m.y); ctx.fill();
    }
  }
  function shade(hex, amt) {
    const n = parseInt(hex.slice(1), 16); const c = (v) => clamp(v + amt, 0, 255) | 0;
    return `rgb(${c(n >> 16)},${c((n >> 8) & 255)},${c(n & 255)})`;
  }
  function drawBall() {
    const b = g.ball; if (b.z - g.cam.z < NEAR + 0.3) return;
    const sh = P(b.x, 0, b.z), p = P(b.x, b.y + 0.42, b.z), r = Math.max(2.5, p.s * 0.42);
    ctx.fillStyle = `rgba(0,0,0,${0.35 / (1 + b.y * 0.3)})`; ctx.beginPath(); ctx.ellipse(sh.x, sh.y, r * 1.05, r * 0.38, 0, 0, 7); ctx.fill();
    const gr = ctx.createRadialGradient(p.x - r * 0.35, p.y - r * 0.4, r * 0.1, p.x, p.y, r);
    gr.addColorStop(0, '#fbffcf'); gr.addColorStop(0.55, '#d8f32c'); gr.addColorStop(1, '#7c8f05');
    ctx.fillStyle = gr; ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.fill();
    ctx.save(); ctx.beginPath(); ctx.arc(p.x, p.y, r, 0, 7); ctx.clip(); ctx.fillStyle = '#151515';
    for (let i = 0; i < 3; i++) { const a = b.spin + i * 2.09; ctx.beginPath(); ctx.ellipse(p.x + Math.cos(a) * r * 0.6, p.y + Math.sin(a * 0.7) * r * 0.35, r * 0.32, r * 0.18, a, 0, 7); ctx.fill(); }
    ctx.restore();
    // shot trail
    const sp = Math.hypot(b.vx, b.vz); if (!b.owner && sp > 30) { ctx.strokeStyle = 'rgba(255,240,120,.35)'; ctx.lineWidth = r * 1.2; ctx.lineCap = 'round'; const q = P(b.x - b.vx * 0.05, b.y + 0.42 - b.vy * 0.05, b.z - b.vz * 0.05); ctx.beginPath(); ctx.moveTo(q.x, q.y); ctx.lineTo(p.x, p.y); ctx.stroke(); }
  }
  function draw() {
    // camera follows ball
    const b = g.ball, tz = clamp(b.z - 24, -22, 66), tx = clamp(b.x * FOLLOW, -W2, W2);
    const dt = 1 / 60; g.cam.z += (tz - g.cam.z) * Math.min(1, 4 * dt); g.cam.x += (tx - g.cam.x) * Math.min(1, 4 * dt);
    drawWorld();
    const items = [{ z: LEN + 0.6, d: () => drawGoal(LEN) }, { z: -0.4, d: () => drawGoal(0) }, { z: b.owner ? b.owner.z - 0.05 : b.z - 0.05, d: drawBall }];
    for (const p of players) items.push({ z: p.z, d: () => drawPlayer(p) });
    items.sort((a, c) => c.z - a.z).forEach((it) => it.d());
    // vignette
    const vg = ctx.createRadialGradient(W / 2, H * 0.55, Math.min(W, H) * 0.4, W / 2, H * 0.55, Math.max(W, H) * 0.8);
    vg.addColorStop(0, 'rgba(0,0,0,0)'); vg.addColorStop(1, 'rgba(0,0,0,.45)'); ctx.fillStyle = vg; ctx.fillRect(0, 0, W, H);
    for (const p of g.parts) { ctx.save(); ctx.translate(p.x, p.y); ctx.rotate(p.r); ctx.fillStyle = p.c; ctx.fillRect(-5, -3, 10, 6); ctx.restore(); }
    if (g.state === 'kickoff') { ctx.fillStyle = 'rgba(0,0,0,.35)'; ctx.fillRect(0, H * 0.44, W, 56); ctx.fillStyle = '#fff'; ctx.font = '900 30px system-ui'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillText('READY…', W / 2, H * 0.44 + 28); }
  }

  // ---------- loop ----------
  let last = performance.now(), acc = 0;
  function frame(now) {
    acc += Math.min(0.1, (now - last) / 1000); last = now;
    while (acc >= 1 / 120) { step(1 / 120); acc -= 1 / 120; }
    draw(); requestAnimationFrame(frame);
  }
  document.addEventListener('visibilitychange', () => { if (document.hidden && (g.state === 'play' || g.state === 'kickoff')) togglePause(); });
  // idle demo behind the menu
  kickoff('J'); g.state = 'menu'; $('toast').hidden = true;
  requestAnimationFrame(frame);
  window.JudeShooter = { _game: g, start, kickoff, input, step, actPass, shootDown, shootUp };
})();
