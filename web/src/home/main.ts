import { initReveal, initSite, prefersReducedMotion } from '../shared/site';
import { ACHIEVEMENTS, loadRecords } from '../game/storage';
import { initEmbers } from './embers';
import { initInlineGame } from './inline-game';
import { initNflPreview } from './nfl-preview';

initSite();
initReveal();

const reduced = prefersReducedMotion();

// ---- Parallax: layers with data-depth move at different speeds while scrolling ----
function initParallax(): void {
  if (reduced) return;
  const layers = [...document.querySelectorAll<HTMLElement>('[data-depth]')];
  if (!layers.length) return;
  let ticking = false;
  const update = () => {
    ticking = false;
    const vh = window.innerHeight;
    for (const el of layers) {
      const section = el.closest('section') ?? el;
      const r = section.getBoundingClientRect();
      if (r.bottom < -100 || r.top > vh + 100) continue;
      const depth = Number(el.dataset.depth) || 0;
      const offset = (r.top + r.height / 2 - vh / 2) * depth;
      el.style.transform = `translate3d(0, ${offset.toFixed(1)}px, 0)`;
    }
  };
  window.addEventListener('scroll', () => {
    if (!ticking) { ticking = true; requestAnimationFrame(update); }
  }, { passive: true });
  window.addEventListener('resize', update, { passive: true });
  update();
}

// ---- Logo responds gently to the cursor on desktop ----
function initTilt(): void {
  const stage = document.querySelector<HTMLElement>('[data-tilt]');
  if (!stage || reduced || !window.matchMedia('(hover: hover) and (pointer: fine)').matches) return;
  let raf = 0;
  window.addEventListener('pointermove', (e) => {
    cancelAnimationFrame(raf);
    raf = requestAnimationFrame(() => {
      const x = e.clientX / window.innerWidth - 0.5;
      const y = e.clientY / window.innerHeight - 0.5;
      stage.style.transform = `perspective(900px) rotateY(${(x * 10).toFixed(2)}deg) rotateX(${(-y * 8).toFixed(2)}deg)`;
    });
  }, { passive: true });
}

// ---- Polly preview: eyes follow the pointer, tap to jump ----
function initPolly(): void {
  const btn = document.querySelector<HTMLButtonElement>('[data-polly]');
  if (!btn) return;
  const pupils = btn.querySelector<SVGGElement>('.pl-pupils');
  const head = btn.querySelector<SVGGElement>('.pl-head');
  btn.addEventListener('click', () => {
    btn.classList.remove('jump');
    void btn.offsetWidth; // restart the animation
    btn.classList.add('jump');
  });
  btn.addEventListener('animationend', (e) => {
    if ((e as AnimationEvent).animationName === 'bf-jump') btn.classList.remove('jump');
  });
  if (reduced || !pupils) return;
  window.addEventListener('pointermove', (e) => {
    const r = btn.getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2);
    const dy = e.clientY - (r.top + r.height * 0.4);
    const d = Math.hypot(dx, dy) || 1;
    const k = Math.min(1, d / 400);
    pupils.style.transform = `translate(${((dx / d) * 5 * k).toFixed(2)}px, ${((dy / d) * 5 * k).toFixed(2)}px)`;
    if (head) head.style.transform = `rotate(${((dx / d) * 4 * k).toFixed(2)}deg)`;
  }, { passive: true });
}

// ---- Personal bests and achievements from this device ----
function initRecords(): void {
  const r = loadRecords();
  const fmt = (n: number) => n.toLocaleString();
  const set = (sel: string, v: string) => { const el = document.querySelector(sel); if (el) el.textContent = v; };
  if (r.runs > 0) {
    set('[data-best-score]', fmt(r.bestScore));
    set('[data-pb-score]', fmt(r.bestScore));
    set('[data-pb-dist]', `${fmt(r.bestDistance)} m`);
    set('[data-pb-coins]', fmt(r.totalCoins));
  }
  const list = document.querySelector('[data-ach]');
  if (list) {
    list.innerHTML = '';
    for (const a of ACHIEVEMENTS.slice(0, 6)) {
      const li = document.createElement('li');
      li.textContent = a.name;
      if (r.achievements.includes(a.id)) { li.classList.add('got'); li.setAttribute('aria-label', `${a.name}, unlocked`); }
      list.appendChild(li);
    }
  }
}

initParallax();
initTilt();
initPolly();
initRecords();
initEmbers(document.querySelector<HTMLCanvasElement>('[data-embers]'), reduced);
initNflPreview();
initInlineGame();
