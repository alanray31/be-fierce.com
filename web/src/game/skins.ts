import type { Records } from './storage';

// Cosmetic looks for Polly, unlocked by playing. Kept separate from polly3d.ts so the
// menu can list them without loading Three.js. Order matches SKINS in polly3d.ts.
export const SKIN_UNLOCKS: { index: number; name: string; hint: string; test: (r: Records) => boolean }[] = [
  { index: 0, name: 'Classic', hint: '', test: () => true },
  { index: 1, name: 'Stadium red', hint: 'score 2,000 in one run', test: (r) => r.bestScore >= 2000 },
  { index: 2, name: 'Silver', hint: 'collect 500 coins in total', test: (r) => r.totalCoins >= 500 },
  { index: 3, name: 'Midnight', hint: 'reach Cosmic Frontier', test: (r) => r.achievements.includes('cosmic') },
];
