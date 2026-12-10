// The seven worlds of Fierce Polly. Pure data: colours, physics tweaks and what the
// generator may place. The renderer reads the colours; the generator reads the rest.

export interface World {
  id: string;
  name: string;
  sky: [string, string];     // top, horizon
  fog: string;
  ground: string;            // platform top
  side: string;              // platform side
  accent: string;            // emissive details, moving platforms
  hazard: string;
  ambient: number;
  gravityScale: number;      // < 1 means floatier jumps
  friction: number;          // 1 normal, lower is slippery
  movingChance: number;      // base share of moving platforms
  bridgeChance: number;
  enemy: 'grumbler' | 'ember' | 'drone' | 'frostling' | 'puff' | 'orbiter' | 'blitzer';
  decor: 'trees' | 'rocks' | 'towers' | 'icicles' | 'clouds' | 'stars' | 'stands';
}

export const WORLD_LENGTH = 450; // metres of forward progress per world

export const WORLDS: World[] = [
  { id: 'forest', name: 'Fierce Forest', sky: ['#5fb8ff', '#c9f0ff'], fog: '#bfe8ff', ground: '#5ccf5a', side: '#7a4e2d', accent: '#ffcf3a', hazard: '#6b3f8f', ambient: 0.75, gravityScale: 1, friction: 1, movingChance: 0.08, bridgeChance: 0.18, enemy: 'grumbler', decor: 'trees' },
  { id: 'lava', name: 'Lava Valley', sky: ['#2a0b0b', '#ff6a1a'], fog: '#5a1a10', ground: '#3b3330', side: '#1f1a19', accent: '#ff6a1a', hazard: '#ff3b1a', ambient: 0.55, gravityScale: 1, friction: 1, movingChance: 0.3, bridgeChance: 0.1, enemy: 'ember', decor: 'rocks' },
  { id: 'neon', name: 'Neon City', sky: ['#07041a', '#3a1a6b'], fog: '#1a0d33', ground: '#24243a', side: '#14142a', accent: '#21e6ff', hazard: '#ff2bd6', ambient: 0.5, gravityScale: 1, friction: 1, movingChance: 0.25, bridgeChance: 0.22, enemy: 'drone', decor: 'towers' },
  { id: 'arctic', name: 'Arctic Adventure', sky: ['#7fb2e6', '#eef6ff'], fog: '#e3efff', ground: '#f4fbff', side: '#9cc7e8', accent: '#5ad1ff', hazard: '#2f6fb8', ambient: 0.85, gravityScale: 1, friction: 0.35, movingChance: 0.18, bridgeChance: 0.15, enemy: 'frostling', decor: 'icicles' },
  { id: 'sky', name: 'Sky Kingdom', sky: ['#4f8dff', '#ffe2f1'], fog: '#ffe9f4', ground: '#ffffff', side: '#f3c8a8', accent: '#ffd45c', hazard: '#ff7aa8', ambient: 0.9, gravityScale: 0.92, friction: 1, movingChance: 0.32, bridgeChance: 0.12, enemy: 'puff', decor: 'clouds' },
  { id: 'cosmic', name: 'Cosmic Frontier', sky: ['#020210', '#1b0b3a'], fog: '#0b0620', ground: '#6b5bd6', side: '#2a2160', accent: '#b8ff3a', hazard: '#ff4fd8', ambient: 0.55, gravityScale: 0.62, friction: 1, movingChance: 0.35, bridgeChance: 0.08, enemy: 'orbiter', decor: 'stars' },
  { id: 'stadium', name: 'Fierce Stadium', sky: ['#0a0a14', '#2b1a14'], fog: '#1a120e', ground: '#2f9e44', side: '#c9ccd3', accent: '#ff6a1a', hazard: '#d32f3a', ambient: 0.7, gravityScale: 1, friction: 1, movingChance: 0.3, bridgeChance: 0.2, enemy: 'blitzer', decor: 'stands' },
];

/** World for a forward position. After Fierce Stadium the cycle repeats at higher difficulty. */
export function worldIndexAt(progress: number): number {
  return Math.floor(Math.max(0, progress) / WORLD_LENGTH) % WORLDS.length;
}

/** 1-based level that keeps counting through repeated cycles. */
export function levelAt(progress: number): number {
  return Math.floor(Math.max(0, progress) / WORLD_LENGTH) + 1;
}

/** Smooth 0..1 difficulty. Rises gradually with distance and never jumps at a world boundary. */
export function difficultyAt(progress: number): number {
  const p = Math.max(0, progress);
  return 1 - Math.exp(-p / 2200);
}
