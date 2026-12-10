// Lightweight 2D ember particles behind the hero. Plain canvas (no WebGL needed),
// capped device pixel ratio, particle count scaled to screen area, and paused when
// the hero is off screen or the tab is hidden. Reduced motion draws one still frame.

interface Ember { x: number; y: number; vx: number; vy: number; r: number; life: number; max: number; hue: number; }

export function initEmbers(canvas: HTMLCanvasElement | null, reduced: boolean): void {
  if (!canvas) return;
  const ctx = canvas.getContext('2d');
  if (!ctx) return;

  let w = 0, h = 0, dpr = 1;
  let embers: Ember[] = [];
  let running = false;
  let visible = true;
  let last = 0;
  let raf = 0;

  const spawn = (e?: Ember): Ember => {
    const n = e ?? ({} as Ember);
    n.x = Math.random() * w;
    n.y = h + Math.random() * h * 0.3;
    n.vx = (Math.random() - 0.5) * 14;
    n.vy = -(18 + Math.random() * 46);
    n.r = 0.6 + Math.random() * 2.2;
    n.max = 5 + Math.random() * 7;
    n.life = Math.random() * n.max;
    n.hue = 12 + Math.random() * 26;
    return n;
  };

  const resize = () => {
    const rect = canvas.getBoundingClientRect();
    dpr = Math.min(window.devicePixelRatio || 1, 1.5);
    w = rect.width; h = rect.height;
    canvas.width = Math.round(w * dpr);
    canvas.height = Math.round(h * dpr);
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    const target = Math.min(140, Math.round((w * h) / 9000));
    while (embers.length < target) embers.push(spawn());
    embers.length = target;
    for (const e of embers) { if (e.y > h * 1.3) spawn(e); e.y = Math.random() * h; }
  };

  const draw = (dt: number) => {
    ctx.clearRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'lighter';
    for (const e of embers) {
      e.life += dt;
      e.x += (e.vx + Math.sin((e.life + e.hue) * 1.3) * 6) * dt;
      e.y += e.vy * dt;
      if (e.life > e.max || e.y < -10) spawn(e);
      const t = e.life / e.max;
      const a = Math.sin(Math.PI * t) * 0.8;
      const g = ctx.createRadialGradient(e.x, e.y, 0, e.x, e.y, e.r * 4);
      g.addColorStop(0, `hsla(${e.hue}, 100%, 70%, ${a})`);
      g.addColorStop(1, `hsla(${e.hue}, 100%, 50%, 0)`);
      ctx.fillStyle = g;
      ctx.beginPath();
      ctx.arc(e.x, e.y, e.r * 4, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.globalCompositeOperation = 'source-over';
  };

  const loop = (t: number) => {
    if (!running) return;
    const dt = Math.min(0.05, (t - last) / 1000 || 0.016);
    last = t;
    draw(dt);
    raf = requestAnimationFrame(loop);
  };

  const start = () => {
    if (running || reduced || !visible || document.hidden) return;
    running = true;
    last = performance.now();
    raf = requestAnimationFrame(loop);
  };
  const stop = () => { running = false; cancelAnimationFrame(raf); };

  resize();
  if (reduced) { draw(0); return; }

  window.addEventListener('resize', () => { resize(); if (!running) draw(0); }, { passive: true });
  document.addEventListener('visibilitychange', () => (document.hidden ? stop() : start()));
  if ('IntersectionObserver' in window) {
    new IntersectionObserver(([en]) => {
      visible = en.isIntersecting;
      if (visible) start(); else stop();
    }).observe(canvas);
  }
  start();
}
