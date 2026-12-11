import { initSite, prefersReducedMotion } from '../shared/site';
import type { Game, GameState, HudData, RunResult } from './game';
import type { PowerType } from './generator';
import { SKIN_UNLOCKS } from './skins';
import { Settings, loadRecords, loadSettings, recordRun, saveSettings } from './storage';

// Fierce Polly page: menus, HUD, settings and the WebGL check. The 3D engine is
// loaded only after the page is up, so the start screen appears immediately.

initSite();

const $ = <T extends HTMLElement = HTMLElement>(sel: string) => document.querySelector<T>(sel)!;
const root = $('[data-canvas]').parentElement as HTMLElement;
const canvas = $<HTMLCanvasElement>('[data-canvas]');
const hud = $('[data-hud]');
const touch = $('[data-touch]');
const toast = $('[data-toast]');
const banner = $('[data-banner]');
const announcer = $('[data-announce]');
const screens = new Map([...document.querySelectorAll<HTMLElement>('[data-screen]')].map((el) => [el.dataset.screen!, el]));
const params = new URLSearchParams(location.search);
const isTouch = window.matchMedia('(pointer: coarse)').matches || 'ontouchstart' in window;
const reduced = prefersReducedMotion();
const embedded = params.get('embed') === '1' && window.self !== window.top;
if (embedded) {
  document.documentElement.classList.add('embed');
  document.querySelectorAll<HTMLAnchorElement>('a[href]').forEach((a) => { a.target = '_top'; });
}

let settings: Settings & { skin?: number } = { ...loadSettings(), skin: Number(localStorageGet('bf.polly.skin') ?? 0) };
let game: Game | null = null;
let settingsReturn: string = 'start';
let lastFocus: HTMLElement | null = null;

function localStorageGet(k: string): string | null { try { return localStorage.getItem(k); } catch { return null; } }
function localStorageSet(k: string, v: string): void { try { localStorage.setItem(k, v); } catch { /* ignore */ } }

function show(name: string | null): void {
  for (const [k, el] of screens) el.hidden = k !== name;
  if (game) game.allowKeyResume = name === 'pause' || name === null;
  if (name) {
    const el = screens.get(name)!;
    requestAnimationFrame(() => el.querySelector<HTMLElement>('button:not([disabled]), [href], select, input')?.focus({ preventScroll: true }));
  }
}

function webglAvailable(): boolean {
  try {
    const c = document.createElement('canvas');
    return !!(c.getContext('webgl2') || c.getContext('webgl'));
  } catch { return false; }
}

// ---------- HUD ----------
const H = (k: string) => hud.querySelector<HTMLElement>(`[data-h="${k}"]`)!;
const POWER_LABEL: Record<PowerType, string> = { magnet: 'Magnet', shield: 'Shield', boots: 'Rocket boots', turbo: 'Turbo' };
const POWER_COL: Record<PowerType, string> = { magnet: '#ff3b5c', shield: '#4fc3ff', boots: '#b8ff3a', turbo: '#ffb020' };
let lastWorld = '';
let shownTips = false;
let lastDistanceAnnounce = 0;

function renderHud(h: HudData): void {
  H('score').textContent = h.score.toLocaleString();
  H('best').textContent = h.best.toLocaleString();
  H('coins').textContent = String(h.coins);
  H('distance').textContent = String(h.distance);
  H('level').textContent = String(h.level);
  H('world').textContent = h.world;
  const combo = H('combo');
  combo.hidden = h.combo < 3;
  combo.textContent = `Combo ${h.combo} · ${h.multiplier}×`;
  const lives = H('lives');
  if (lives.childElementCount !== h.maxLives) lives.innerHTML = '<span></span>'.repeat(h.maxLives);
  [...lives.children].forEach((s, i) => s.classList.toggle('off', i >= h.lives));
  lives.setAttribute('aria-label', `${h.lives} of ${h.maxLives} lives`);
  const power = H('power');
  power.innerHTML = '';
  if (h.power) {
    const s = document.createElement('div');
    s.className = 'slot';
    s.style.setProperty('--c', POWER_COL[h.power]);
    s.innerHTML = `${POWER_LABEL[h.power]} ${isTouch ? '&#9733;' : '<kbd>E</kbd>'}`;
    power.appendChild(s);
  }
  for (const a of h.active) {
    const s = document.createElement('span');
    s.className = 'act';
    s.style.setProperty('--c', POWER_COL[a.type]);
    s.textContent = `${POWER_LABEL[a.type]} ${a.left}s`;
    power.appendChild(s);
  }
  if (h.world !== lastWorld) { lastWorld = h.world; }
  if (h.distance - lastDistanceAnnounce >= 250) { lastDistanceAnnounce = h.distance; announcer.textContent = `${h.distance} metres, score ${h.score}`; }
}

let toastTimer = 0;
function announce(text: string, kind: 'world' | 'info' | 'warn' = 'info'): void {
  announcer.textContent = text;
  if (kind === 'world') {
    const [lv, name] = text.split(': ');
    banner.innerHTML = `<small>${lv}</small>${name ?? text}`;
    banner.classList.remove('show'); void banner.offsetWidth; banner.classList.add('show');
    return;
  }
  toast.textContent = text;
  toast.classList.toggle('warn', kind === 'warn');
  toast.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => toast.classList.remove('show'), text.length > 60 ? 5000 : 2200);
}

function onState(s: GameState): void {
  const playing = s === 'playing';
  document.body.classList.toggle('is-playing', playing || s === 'paused');
  hud.hidden = s === 'ready';
  touch.hidden = !(playing && isTouch);
  if (s === 'playing') {
    show(null);
    canvas.focus({ preventScroll: true });
    if (!shownTips) {
      shownTips = true;
      setTimeout(() => announce(isTouch
        ? 'Drag the left side to move · tap JUMP · hold » to sprint · ★ uses a power-up'
        : 'WASD or arrows to move · Space jumps · Shift sprints · E power-up · Esc pauses'), 400);
    }
  }
  if (s === 'paused') show('pause');
}

function onGameOver(r: RunResult): void {
  const { records, unlocked, newBest } = recordRun(r);
  const set = (k: string, v: string) => { $(`[data-r="${k}"]`).textContent = v; };
  set('score', r.score.toLocaleString());
  set('best', records.bestScore.toLocaleString());
  set('distance', `${r.distance.toLocaleString()} m`);
  set('coins', String(r.coins));
  set('stomps', String(r.stomps));
  set('combo', String(r.bestCombo));
  set('seed', String(r.seed));
  $('[data-newbest]').hidden = !newBest;
  const ul = $('[data-unlocked]');
  const skins = SKIN_UNLOCKS.filter((s) => s.test(records) && !settingsSkinSeen.has(s.index) && s.index > 0);
  const items = [...unlocked, ...skins.map((s) => `New look unlocked: ${s.name}`)];
  skins.forEach((s) => settingsSkinSeen.add(s.index));
  localStorageSet('bf.polly.skinsSeen', JSON.stringify([...settingsSkinSeen]));
  ul.innerHTML = items.map((u) => `<li>${u.replace(/</g, '&lt;')}</li>`).join('');
  ul.hidden = items.length === 0;
  game?.setBest(records.bestScore);
  touch.hidden = true;
  setTimeout(() => show('over'), 700);
  announcer.textContent = `Run over. Score ${r.score}. ${newBest ? 'New personal best.' : ''}`;
}

const settingsSkinSeen = new Set<number>(JSON.parse(localStorageGet('bf.polly.skinsSeen') ?? '[0]') as number[]);

// ---------- settings ----------
const form = $<HTMLFormElement>('[data-settings]');
function fillSettings(): void {
  const r = loadRecords();
  (form.elements.namedItem('quality') as HTMLSelectElement).value = settings.quality;
  (form.elements.namedItem('sound') as HTMLInputElement).checked = settings.sound;
  (form.elements.namedItem('volume') as HTMLInputElement).value = String(settings.volume);
  (form.elements.namedItem('vibration') as HTMLInputElement).checked = settings.vibration;
  (form.elements.namedItem('leftHanded') as HTMLInputElement).checked = settings.leftHanded;
  (form.elements.namedItem('invertCamera') as HTMLInputElement).checked = settings.invertCamera;
  const skin = form.querySelector<HTMLSelectElement>('[data-skin]')!;
  skin.innerHTML = SKIN_UNLOCKS.map((s) => {
    const open = s.test(r);
    return `<option value="${s.index}" ${open ? '' : 'disabled'}>${s.name}${open ? '' : ` (locked: ${s.hint})`}</option>`;
  }).join('');
  skin.value = String(settings.skin ?? 0);
}
function applySettings(): void {
  game?.configureAudio(settings.sound, settings.volume);
  if (game) { game.vibrationOn = settings.vibration; game.input.invertCamera = settings.invertCamera; game.setSkin(settings.skin ?? 0); }
  touch.classList.toggle('left-handed', settings.leftHanded);
  const snd = hud.querySelector<HTMLButtonElement>('[data-act="sound"]')!;
  snd.setAttribute('aria-pressed', String(settings.sound));
  snd.setAttribute('aria-label', settings.sound ? 'Sound on' : 'Sound off');
}
form.addEventListener('submit', (e) => {
  e.preventDefault();
  const q = (form.elements.namedItem('quality') as HTMLSelectElement).value as Settings['quality'];
  const qualityChanged = q !== settings.quality;
  settings = {
    quality: q,
    sound: (form.elements.namedItem('sound') as HTMLInputElement).checked,
    volume: Number((form.elements.namedItem('volume') as HTMLInputElement).value),
    vibration: (form.elements.namedItem('vibration') as HTMLInputElement).checked,
    leftHanded: (form.elements.namedItem('leftHanded') as HTMLInputElement).checked,
    invertCamera: (form.elements.namedItem('invertCamera') as HTMLInputElement).checked,
    skin: Number(form.querySelector<HTMLSelectElement>('[data-skin]')!.value) || 0,
  };
  saveSettings(settings);
  localStorageSet('bf.polly.skin', String(settings.skin));
  if (qualityChanged) game?.setQuality(q);
  applySettings();
  show(settingsReturn);
  lastFocus?.focus({ preventScroll: true });
});

// ---------- actions ----------
document.addEventListener('click', (e) => {
  const btn = (e.target as HTMLElement).closest<HTMLElement>('[data-act]');
  if (!btn) return;
  const act = btn.dataset.act;
  switch (act) {
    case 'play': game?.start(params.has('seed') ? Number(params.get('seed')) : undefined); break;
    case 'again': game?.start((Math.random() * 2 ** 32) >>> 0); break;
    case 'resume': game?.resume(); break;
    case 'pause': game?.pause(); break;
    case 'restart': show('confirm'); break;
    case 'confirm-restart': game?.restart(); break;
    case 'cancel-restart': show('pause'); break;
    case 'settings':
      lastFocus = btn;
      settingsReturn = game?.state === 'paused' ? 'pause' : game?.state === 'over' ? 'over' : 'start';
      fillSettings(); show('settings'); break;
    case 'howto': {
      const box = $('#howto');
      box.hidden = !box.hidden;
      btn.setAttribute('aria-expanded', String(!box.hidden));
      break;
    }
    case 'sound':
      settings.sound = !settings.sound; saveSettings(settings); applySettings();
      announce(settings.sound ? 'Sound on' : 'Sound off');
      break;
    case 'fullscreen': toggleFullscreen(); break;
  }
});

function toggleFullscreen(): void {
  const doc = document as Document & { webkitFullscreenElement?: Element; webkitExitFullscreen?: () => void };
  const el = root as HTMLElement & { webkitRequestFullscreen?: () => void };
  if (doc.fullscreenElement || doc.webkitFullscreenElement) { (document.exitFullscreen?.bind(document) ?? doc.webkitExitFullscreen)?.(); return; }
  const req = el.requestFullscreen?.bind(el) ?? el.webkitRequestFullscreen?.bind(el);
  if (!req) { announce('Full screen is not supported on this device. Add the page to your home screen for a full-screen view.'); return; }
  Promise.resolve(req()).then(() => {
    const o = screen.orientation as ScreenOrientation & { lock?: (o: string) => Promise<void> };
    if (isTouch && o?.lock) o.lock('landscape').catch(() => { /* not allowed on this device */ });
  }).catch(() => announce('Full screen was blocked by the browser.'));
}
if (!(document.fullscreenEnabled || (document as unknown as { webkitFullscreenEnabled?: boolean }).webkitFullscreenEnabled)) {
  hud.querySelector<HTMLElement>('[data-act="fullscreen"]')!.hidden = true;
}

// Close dialogs with Escape (pause/resume is handled by the game itself).
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (!screens.get('settings')!.hidden) { e.preventDefault(); form.requestSubmit(); }
  else if (!screens.get('confirm')!.hidden) { e.preventDefault(); show('pause'); }
});

// Recommend landscape on phones held upright, once.
if (isTouch && window.matchMedia('(orientation: portrait)').matches) {
  setTimeout(() => announce('Tip: turn your phone sideways for the best view'), 1200);
}

// ---------- boot ----------
const best = loadRecords();
$('[data-best-line]').textContent = best.runs ? `Your best: ${best.bestScore.toLocaleString()} points, ${best.bestDistance.toLocaleString()} m` : '';
applySettings();

async function boot(): Promise<void> {
  if (!webglAvailable()) { show('nogl'); return; }
  const loading = $('[data-loading]');
  try {
    const { Game } = await import('./game');
    game = new Game(canvas, touch, {
      onHud: renderHud,
      onAnnounce: announce,
      onGameOver,
      onStateChange: onState,
      onContextLost: (lost) => announce(lost ? 'Graphics paused by the device. Waiting to recover…' : 'Graphics restored', lost ? 'warn' : 'info'),
    }, { quality: settings.quality, antialias: !isTouch && (window.devicePixelRatio || 1) < 2, reducedMotion: reduced });
    game.setBest(best.bestScore);
    applySettings();
    loading.textContent = '';
    const play = $<HTMLButtonElement>('[data-act="play"]');
    play.disabled = false;
    play.focus({ preventScroll: true });
    if (params.get('test') === '1') {
      (window as unknown as { __polly: unknown }).__polly = { game, debug: () => game!.debug() };
    }
  } catch (err) {
    console.error(err);
    loading.textContent = 'The game could not start on this device.';
    show('nogl');
  }
}
void boot();
