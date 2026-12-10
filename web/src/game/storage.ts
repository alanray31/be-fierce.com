// Local, non-sensitive game records. Shared by the game and the homepage, and kept
// free of Three.js so the homepage can import it cheaply. Every access is guarded:
// storage can be missing, full or blocked (private browsing, iframes).

export interface Records {
  bestScore: number;
  bestDistance: number;
  totalCoins: number;
  runs: number;
  achievements: string[];
}

export interface Settings {
  quality: 'auto' | 'high' | 'medium' | 'low';
  sound: boolean;
  volume: number;
  vibration: boolean;
  invertCamera: boolean;
  leftHanded: boolean;
}

export const ACHIEVEMENTS: { id: string; name: string; test: (r: RunStats) => boolean }[] = [
  { id: 'first-run', name: 'First steps: finish a run', test: () => true },
  { id: 'coins-50', name: 'Coin collector: 50 coins in one run', test: (r) => r.coins >= 50 },
  { id: 'dist-500', name: 'Marathon: run 500 m', test: (r) => r.distance >= 500 },
  { id: 'lava', name: 'Fire walker: reach Lava Valley', test: (r) => r.worldIndex >= 1 },
  { id: 'neon', name: 'City lights: reach Neon City', test: (r) => r.worldIndex >= 2 },
  { id: 'sky', name: 'Head in the clouds: reach Sky Kingdom', test: (r) => r.worldIndex >= 4 },
  { id: 'cosmic', name: 'Star runner: reach Cosmic Frontier', test: (r) => r.worldIndex >= 5 },
  { id: 'stadium', name: 'Fierce finish: reach Fierce Stadium', test: (r) => r.worldIndex >= 6 },
  { id: 'stomp-10', name: 'Pest control: stomp 10 enemies in one run', test: (r) => r.stomps >= 10 },
  { id: 'combo-15', name: 'In the zone: a 15-action combo', test: (r) => r.bestCombo >= 15 },
];

export interface RunStats {
  score: number;
  distance: number;
  coins: number;
  stomps: number;
  bestCombo: number;
  worldIndex: number;
}

const RECORDS_KEY = 'bf.polly.records.v1';
const SETTINGS_KEY = 'bf.polly.settings.v1';

const DEFAULT_RECORDS: Records = { bestScore: 0, bestDistance: 0, totalCoins: 0, runs: 0, achievements: [] };
export const DEFAULT_SETTINGS: Settings = { quality: 'auto', sound: true, volume: 0.6, vibration: true, invertCamera: false, leftHanded: false };

function read<T>(key: string, fallback: T): T {
  try {
    const raw = window.localStorage.getItem(key);
    if (!raw) return { ...fallback };
    const v = JSON.parse(raw) as Partial<T>;
    return { ...fallback, ...v };
  } catch {
    return { ...fallback };
  }
}

function write(key: string, value: unknown): void {
  try { window.localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable: records stay in memory */ }
}

const clampInt = (n: unknown) => (typeof n === 'number' && Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0);

export function loadRecords(): Records {
  const r = read(RECORDS_KEY, DEFAULT_RECORDS);
  return {
    bestScore: clampInt(r.bestScore),
    bestDistance: clampInt(r.bestDistance),
    totalCoins: clampInt(r.totalCoins),
    runs: clampInt(r.runs),
    achievements: Array.isArray(r.achievements) ? r.achievements.filter((a) => typeof a === 'string').slice(0, 50) : [],
  };
}

/** Saves a finished run and returns the updated records plus newly unlocked achievements. */
export function recordRun(run: RunStats): { records: Records; unlocked: string[]; newBest: boolean } {
  const r = loadRecords();
  const newBest = run.score > r.bestScore;
  r.bestScore = Math.max(r.bestScore, Math.floor(run.score));
  r.bestDistance = Math.max(r.bestDistance, Math.floor(run.distance));
  r.totalCoins += Math.floor(run.coins);
  r.runs += 1;
  const unlocked: string[] = [];
  for (const a of ACHIEVEMENTS) {
    if (!r.achievements.includes(a.id) && a.test(run)) {
      r.achievements.push(a.id);
      unlocked.push(a.name);
    }
  }
  write(RECORDS_KEY, r);
  return { records: r, unlocked, newBest };
}

export function loadSettings(): Settings {
  const s = read(SETTINGS_KEY, DEFAULT_SETTINGS);
  const q = ['auto', 'high', 'medium', 'low'].includes(s.quality) ? s.quality : 'auto';
  return { ...DEFAULT_SETTINGS, ...s, quality: q, volume: Math.min(1, Math.max(0, Number(s.volume) || 0)) };
}

export function saveSettings(s: Settings): void { write(SETTINGS_KEY, s); }
