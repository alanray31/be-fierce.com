// Procedural course generation for Fierce Polly. Pure TypeScript (no Three.js), so it
// is tested headlessly across many seeds. The course is built in 50 m chunks, each
// seeded from the run seed and the chunk index. Every required platform is checked
// against the player's real jump reach (physics.ts) before the chunk is accepted.

import { Box, PHYS, safeGap, safeRise } from './physics';
import { Rng, chance, hashSeed, mulberry32, pick, range } from './rng';
import { WORLDS, WORLD_LENGTH, World, difficultyAt, worldIndexAt } from './worlds';

export const CHUNK_LENGTH = 50;
const LANE_LIMIT = 10; // the path stays within |x| <= 10

export interface Motion { axis: 'x' | 'y' | 'z'; amp: number; period: number; phase: number; }
export interface Platform extends Box {
  required: boolean;
  checkpoint?: boolean;
  motion?: Motion;
  base: { x: number; y: number; z: number };
  style: 'slab' | 'float' | 'bridge' | 'mover';
}
export interface Coin { id: number; x: number; y: number; z: number; }
export interface Enemy { id: number; kind: World['enemy']; platformId: number; x: number; y: number; z: number; axis: 'x' | 'z'; min: number; max: number; speed: number; }
export interface Hazard extends Box { kind: 'spikes'; platformId: number; }
export type PowerType = 'magnet' | 'shield' | 'boots' | 'turbo';
export interface PowerUp { id: number; type: PowerType; x: number; y: number; z: number; }
export interface Decor { kind: World['decor']; x: number; y: number; z: number; s: number; r: number; }

export interface Chunk {
  index: number;
  start: number;
  end: number;
  worldIndex: number;
  difficulty: number;
  platforms: Platform[];
  coins: Coin[];
  enemies: Enemy[];
  hazards: Hazard[];
  powerups: PowerUp[];
  decor: Decor[];
  checkpoint: { x: number; y: number; z: number };
}

interface Cursor { x: number; y: number; z: number; last: Platform | null; }

/** Position and velocity of a moving platform at time t (seconds). */
export function updatePlatform(p: Platform, t: number): void {
  if (!p.motion) return;
  const { axis, amp, period, phase } = p.motion;
  const w = (Math.PI * 2) / period;
  const off = amp * Math.sin(w * t + phase);
  const vel = amp * w * Math.cos(w * t + phase);
  p.x = p.base.x; p.y = p.base.y; p.z = p.base.z;
  p.vx = 0; p.vy = 0; p.vz = 0;
  if (axis === 'x') { p.x += off; p.vx = vel; }
  else if (axis === 'y') { p.y += off; p.vy = vel; }
  else { p.z += off; p.vz = vel; }
}

/** The two extreme positions a platform reaches (one position for static platforms). */
export function extremes(p: Platform): Box[] {
  if (!p.motion) return [p];
  const a = { ...p, x: p.base.x, y: p.base.y, z: p.base.z };
  const b = { ...a };
  a[p.motion.axis] += p.motion.amp;
  b[p.motion.axis] -= p.motion.amp;
  return [a, b];
}

/** Edge-to-edge distance between two boxes on the ground plane (0 if they touch or overlap). */
export function planGap(a: Box, b: Box): number {
  const dx = Math.max(0, Math.abs(a.x - b.x) - (a.w + b.w) / 2);
  const dz = Math.max(0, Math.abs(a.z - b.z) - (a.d + b.d) / 2);
  return Math.hypot(dx, dz);
}

export const top = (b: Box) => b.y + b.h / 2;

export interface HopCheck { ok: boolean; gap: number; rise: number; maxGap: number; maxRise: number; }

/** Can the player get from platform a to platform b without a power-up? Uses the worst
 *  case of any motion, so a moving platform is reachable wherever it is when you jump. */
export function checkHop(a: Platform, b: Platform, gravityScale: number): HopCheck {
  let worst: HopCheck = { ok: true, gap: 0, rise: 0, maxGap: 0, maxRise: safeRise(gravityScale) };
  for (const ea of extremes(a)) {
    for (const eb of extremes(b)) {
      const gap = planGap(ea, eb);
      const rise = top(eb) - top(ea);
      const walk = gap < 0.01 && rise <= PHYS.stepUp;
      const maxGap = safeGap(gravityScale, Math.max(rise, 0));
      const ok = walk || (rise <= worst.maxRise + 1e-6 && gap <= maxGap + 1e-6);
      if (!ok || gap > worst.gap) worst = { ok: ok && worst.ok, gap, rise, maxGap, maxRise: worst.maxRise };
      if (!ok) return worst;
    }
  }
  return worst;
}

/** Validates the required path of a chunk, including the link from the previous chunk. */
export function validateChunk(chunk: Chunk, prevLast: Platform | null): { ok: boolean; problems: string[] } {
  const gs = WORLDS[chunk.worldIndex].gravityScale;
  const req = chunk.platforms.filter((p) => p.required);
  const problems: string[] = [];
  const path = prevLast ? [prevLast, ...req] : req;
  for (let i = 1; i < path.length; i++) {
    const c = checkHop(path[i - 1], path[i], gs);
    if (!c.ok) problems.push(`hop ${i}: gap ${c.gap.toFixed(2)} (max ${c.maxGap.toFixed(2)}), rise ${c.rise.toFixed(2)} (max ${c.maxRise.toFixed(2)})`);
  }
  for (const p of req) if (Math.abs(p.x) - p.w / 2 > LANE_LIMIT + 4) problems.push(`platform ${p.id} outside lane`);
  // Hazards must never block a slab completely: a lane of 1.6 m or a jumpable length.
  for (const h of chunk.hazards) {
    const host = chunk.platforms.find((p) => p.id === h.platformId);
    if (!host) { problems.push(`hazard ${h.id} has no platform`); continue; }
    const freeLane = host.w - h.w;
    if (freeLane < 1.6 && h.d > 1.6) problems.push(`hazard ${h.id} blocks platform ${host.id}`);
    if (host.checkpoint && Math.abs(h.z - host.z) < host.d / 2 && h.z - (host.z - host.d / 2) < 4) problems.push(`hazard ${h.id} at checkpoint`);
  }
  return { ok: problems.length === 0, problems };
}

export class CourseGenerator {
  readonly seed: number;
  private nextIndex = 0;
  private nextId = 1;
  private cursor: Cursor = { x: 0, y: 0, z: 0, last: null };

  constructor(seed: number) { this.seed = seed >>> 0; }

  /** Generates the next chunk. Retries with gentler settings if validation ever fails. */
  next(): Chunk {
    const index = this.nextIndex++;
    const saved = { ...this.cursor };
    const savedId = this.nextId;
    for (let attempt = 0; attempt < 6; attempt++) {
      this.cursor = { ...saved };
      this.nextId = savedId;
      const rng = mulberry32(hashSeed(this.seed, index * 7 + attempt));
      const chunk = this.build(index, rng, attempt);
      if (validateChunk(chunk, saved.last).ok) return chunk;
    }
    // Last resort: a flat, plainly safe chunk.
    this.cursor = { ...saved };
    this.nextId = savedId;
    return this.build(index, mulberry32(hashSeed(this.seed, index)), 99);
  }

  private id(): number { return this.nextId++; }

  private platform(x: number, yTop: number, zStart: number, w: number, d: number, style: Platform['style'], h = 1.6, extra: Partial<Platform> = {}): Platform {
    const y = yTop - h / 2;
    const z = zStart + d / 2;
    return { id: this.id(), x, y, z, w, h, d, required: true, style, base: { x, y, z }, ...extra };
  }

  private build(index: number, rng: Rng, attempt: number): Chunk {
    const start = index * CHUNK_LENGTH;
    const end = start + CHUNK_LENGTH;
    const worldIndex = worldIndexAt(start);
    const world = WORLDS[worldIndex];
    const cycle = Math.floor(start / (WORLD_LENGTH * WORLDS.length));
    const d = Math.min(1, difficultyAt(start) + cycle * 0.08) * (attempt >= 99 ? 0 : 1 - attempt * 0.15);
    const friction = world.friction;
    const chunk: Chunk = { index, start, end, worldIndex, difficulty: d, platforms: [], coins: [], enemies: [], hazards: [], powerups: [], decor: [], checkpoint: { x: 0, y: 0, z: 0 } };
    const c = this.cursor;

    // 1. Checkpoint slab, joined flush to the previous chunk at the same height.
    const cpLen = index === 0 ? 20 : range(rng, 9, 13);
    const cpZ = index === 0 ? -6 : c.z;
    const cp = this.platform(index === 0 ? 0 : c.x, index === 0 ? 0 : c.y, cpZ, index === 0 ? 10 : range(rng, 7, 10), cpLen, 'slab', 3, { checkpoint: true, friction });
    chunk.platforms.push(cp);
    chunk.checkpoint = { x: cp.x, y: top(cp), z: cpZ + 2.5 };
    this.advance(cp);
    this.coinLine(chunk, cp, rng, 3);

    // 2. Segments until the chunk is full.
    let guard = 0;
    while (c.z < end - 4 && guard++ < 40) {
      const room = end - c.z;
      const roll = rng();
      const moverChance = attempt >= 99 ? 0 : world.movingChance + d * 0.2;
      if (roll < moverChance && room > 10) this.moverSegment(chunk, rng, world, d);
      else if (roll < moverChance + world.bridgeChance && room > 12) this.bridgeSegment(chunk, rng, world, d);
      else if (roll < moverChance + world.bridgeChance + 0.35 && room > 10) this.hopSegment(chunk, rng, world, d);
      else this.groundSegment(chunk, rng, world, d, Math.min(room, 22));
    }

    // 3. Enemies, hazards and power-ups on suitable slabs.
    this.populate(chunk, rng, world, d, attempt >= 99);
    // 4. Scenery off the path.
    this.decorate(chunk, rng, world);
    return chunk;
  }

  private advance(p: Platform): void {
    const c = this.cursor;
    c.x = p.base.x;
    c.y = top({ ...p, y: p.base.y });
    c.z = p.base.z + p.d / 2;
    c.last = p;
  }

  /** Gap to use for the next jump, scaled by difficulty and capped by the safe reach. */
  private gapFor(rng: Rng, gs: number, rise: number, d: number, lateral: number): number {
    const maxGap = safeGap(gs, Math.max(0, rise));
    const forward = Math.sqrt(Math.max(0, Math.pow(maxGap * range(rng, 0.42 + d * 0.33, 0.6 + d * 0.38), 2) - lateral * lateral));
    return Math.max(0.6, Math.min(forward, Math.sqrt(Math.max(0, maxGap * maxGap * 0.98 - lateral * lateral))));
  }

  private nextX(rng: Rng, spread: number): number {
    const c = this.cursor;
    let x = c.x + range(rng, -spread, spread);
    if (Math.abs(x) > LANE_LIMIT) x = Math.sign(x) * LANE_LIMIT - (x - Math.sign(x) * LANE_LIMIT) * 0.5;
    return x;
  }

  private riseFor(rng: Rng, gs: number, d: number): number {
    const r = rng();
    const maxUp = safeRise(gs);
    if (r < 0.4) return 0;
    if (r < 0.7) return range(rng, 0.4, maxUp * (0.5 + d * 0.5));
    if (this.cursor.y < -6) return range(rng, 0.4, maxUp * 0.8); // don't sink forever
    return -range(rng, 0.5, 3);
  }

  private groundSegment(chunk: Chunk, rng: Rng, world: World, _d: number, room: number): void {
    // A run of slabs forming hills and valleys: small steps you walk, bigger ones you jump.
    const steps = 1 + Math.floor(rng() * 3);
    const w = range(rng, 5, 9);
    for (let i = 0; i < steps && this.cursor.z < chunk.end - 4; i++) {
      const len = Math.max(5, Math.min(room / steps, range(rng, 6, 12)));
      const step = chance(rng, 0.5) ? range(rng, -0.35, 0.35) : (chance(rng, 0.5) ? range(rng, 0.6, safeRise(world.gravityScale) * 0.9) : -range(rng, 0.6, 2));
      const yTop = this.cursor.y + step;
      const p = this.platform(this.nextX(rng, 1.5), yTop, this.cursor.z, w, len, 'slab', 3, { friction: world.friction });
      // keep within the previous slab's width so the step is flush
      p.x = p.base.x = this.cursor.x + Math.max(-(w / 2), Math.min(w / 2, p.x - this.cursor.x)) * 0.4;
      chunk.platforms.push(p);
      this.advance(p);
      this.coinLine(chunk, p, rng, 4);
    }
  }

  private hopSegment(chunk: Chunk, rng: Rng, world: World, d: number): void {
    const n = 2 + Math.floor(rng() * (2 + d * 3));
    const iceBonus = world.friction < 0.6 ? 1.2 : 1;
    for (let i = 0; i < n && this.cursor.z < chunk.end - 6; i++) {
      const size = range(rng, 4.2 - d * 1.6, 5 - d * 1.8) * iceBonus;
      const rise = this.riseFor(rng, world.gravityScale, d);
      const x = this.nextX(rng, 2.6);
      const lateralEdge = Math.max(0, Math.abs(x - this.cursor.x) - (size + (this.cursor.last?.w ?? size)) / 2);
      const gap = this.gapFor(rng, world.gravityScale, rise, d, lateralEdge);
      const from = this.cursor.last;
      const p = this.platform(x, this.cursor.y + rise, this.cursor.z + gap, size, size, 'float', 1.2, { friction: world.friction });
      chunk.platforms.push(p);
      if (from) this.coinArc(chunk, from, p);
      this.advance(p);
    }
  }

  private bridgeSegment(chunk: Chunk, rng: Rng, world: World, d: number): void {
    const gap = this.gapFor(rng, world.gravityScale, 0, d * 0.6, 0);
    const len = range(rng, 8, 14);
    const w = range(rng, 2.4 - d * 0.8, 3 - d * 0.8) * (world.friction < 0.6 ? 1.3 : 1);
    const from = this.cursor.last;
    const p = this.platform(this.cursor.x, this.cursor.y, this.cursor.z + gap, w, len, 'bridge', 0.6, { friction: world.friction });
    chunk.platforms.push(p);
    if (from) this.coinArc(chunk, from, p);
    this.advance(p);
    this.coinLine(chunk, p, rng, 5);
  }

  private moverSegment(chunk: Chunk, rng: Rng, world: World, d: number): void {
    const axis: Motion['axis'] = pick(rng, ['x', 'x', 'y', 'z'] as const);
    const amp = axis === 'y' ? range(rng, 0.8, 1.6) : range(rng, 1.2, 2.2 + d);
    const size = range(rng, 3.4, 4.4) * (world.friction < 0.6 ? 1.15 : 1);
    const motion: Motion = { axis, amp, period: range(rng, 3.2, 5.2 - d), phase: range(rng, 0, Math.PI * 2) };
    const from = this.cursor.last;
    // Size the gap for the worst case of the motion.
    const worstRise = axis === 'y' ? amp : 0;
    const maxGap = safeGap(world.gravityScale, worstRise);
    const slack = axis === 'z' ? amp * 2 : axis === 'x' ? amp : 0;
    const gap = Math.max(0.8, Math.min(maxGap * range(rng, 0.5, 0.8), maxGap * 0.95 - slack));
    const z0 = this.cursor.z + gap + (axis === 'z' ? amp : 0);
    const p = this.platform(this.cursor.x, this.cursor.y, z0, size, size, 'mover', 0.8, { motion, friction: world.friction });
    chunk.platforms.push(p);
    if (from) this.coinArc(chunk, from, p);
    this.advance(p);
    // A static landing after a mover keeps the next hop sized from a known edge.
    const back = axis === 'z' ? amp : 0;
    const exitMax = safeGap(world.gravityScale, axis === 'y' ? amp : 0);
    const exitGap = Math.max(0.8, Math.min(exitMax * 0.7, exitMax * 0.95 - (axis === 'x' ? amp : 0) - 2 * back));
    const land = this.platform(this.cursor.x, this.cursor.y, this.cursor.z + exitGap + back, range(rng, 5, 7), range(rng, 5, 8), 'slab', 2, { friction: world.friction });
    chunk.platforms.push(land);
    this.advance(land);
  }

  private coinLine(chunk: Chunk, p: Platform, rng: Rng, max: number): void {
    if (!chance(rng, 0.7)) return;
    const n = Math.min(max, Math.floor(p.d / 2));
    const x = p.base.x + range(rng, -p.w / 4, p.w / 4);
    for (let i = 0; i < n; i++) {
      chunk.coins.push({ id: this.id(), x, y: top({ ...p, y: p.base.y }) + 0.9, z: p.base.z - p.d / 2 + 1.5 + (i * (p.d - 3)) / Math.max(1, n - 1) });
    }
  }

  /** Coins along the jump between two platforms, at a height a normal jump passes through. */
  private coinArc(chunk: Chunk, a: Platform, b: Platform): void {
    const ay = top({ ...a, y: a.base.y }), by = top({ ...b, y: b.base.y });
    const az = a.base.z + a.d / 2, bz = b.base.z - b.d / 2;
    const n = 3;
    for (let i = 1; i <= n; i++) {
      const t = i / (n + 1);
      const arc = Math.sin(Math.PI * t) * 1.4;
      chunk.coins.push({ id: this.id(), x: a.base.x + (b.base.x - a.base.x) * t, y: ay + (by - ay) * t + 0.8 + arc, z: az + (bz - az) * t });
    }
  }

  private populate(chunk: Chunk, rng: Rng, world: World, d: number, safe: boolean): void {
    if (safe) return;
    const slabs = chunk.platforms.filter((p) => !p.motion && p.d >= 7 && p.w >= 4.5);
    for (const s of slabs) {
      const z0 = s.base.z - s.d / 2 + 3.5; // keep the landing zone clear
      const z1 = s.base.z + s.d / 2 - 1.5;
      if (z1 - z0 < 2) continue;
      const roll = rng();
      if (roll < 0.25 + d * 0.4) {
        const axis = chance(rng, 0.5) ? 'x' : 'z';
        const ez = range(rng, z0, z1);
        const span = axis === 'x' ? s.w / 2 - 0.6 : Math.min(2.5, (z1 - z0) / 2);
        chunk.enemies.push({ id: this.id(), kind: world.enemy, platformId: s.id, x: s.base.x, y: top({ ...s, y: s.base.y }), z: ez, axis, min: -span, max: span, speed: 1.2 + d * 1.6 });
      } else if (roll < 0.4 + d * 0.45 && !s.checkpoint) {
        // Spikes: either a short strip you jump, or a strip that leaves a lane.
        const short = chance(rng, 0.5);
        const hw = short ? s.w : Math.max(0.8, s.w - range(rng, 2, 2.8));
        const hd = short ? range(rng, 0.8, 1.4) : range(rng, 1.5, Math.min(3, z1 - z0));
        const hx = short ? s.base.x : s.base.x + (chance(rng, 0.5) ? 1 : -1) * (s.w - hw) / 2;
        const hz = range(rng, z0 + hd / 2, Math.max(z0 + hd / 2, z1 - hd / 2));
        chunk.hazards.push({ id: this.id(), kind: 'spikes', platformId: s.id, x: hx, y: top({ ...s, y: s.base.y }) + 0.25, z: hz, w: hw, h: 0.5, d: hd });
      }
    }
    if (chance(rng, 0.3 + d * 0.1) && slabs.length) {
      const s = pick(rng, slabs);
      chunk.powerups.push({ id: this.id(), type: pick(rng, ['magnet', 'shield', 'boots', 'turbo'] as const), x: s.base.x, y: top({ ...s, y: s.base.y }) + 1.2, z: s.base.z + s.d / 4 });
    }
  }

  private decorate(chunk: Chunk, rng: Rng, world: World): void {
    // Distance from the path and size per scenery type, so nothing blocks the view.
    const layout: Record<World['decor'], { near: number; far: number; smin: number; smax: number; n: number }> = {
      trees: { near: 14, far: 34, smin: 0.8, smax: 2.0, n: 10 },
      rocks: { near: 17, far: 38, smin: 0.7, smax: 1.6, n: 8 },
      towers: { near: 20, far: 42, smin: 0.8, smax: 1.6, n: 8 },
      icicles: { near: 15, far: 34, smin: 0.8, smax: 1.8, n: 10 },
      clouds: { near: 15, far: 36, smin: 0.8, smax: 1.8, n: 9 },
      stars: { near: 28, far: 50, smin: 0.8, smax: 1.6, n: 6 },
      stands: { near: 36, far: 46, smin: 0.9, smax: 1.2, n: 4 },
    };
    const L = layout[world.decor];
    for (let i = 0; i < L.n; i++) {
      const side = i % 2 === 0 ? 1 : -1;
      chunk.decor.push({ kind: world.decor, x: this.cursor.x * 0.3 + side * range(rng, L.near, L.far), y: range(rng, -14, -5), z: chunk.start + range(rng, 0, CHUNK_LENGTH), s: range(rng, L.smin, L.smax), r: world.decor === 'stands' ? (side > 0 ? -Math.PI / 2 : Math.PI / 2) : range(rng, 0, Math.PI * 2) });
    }
  }
}
