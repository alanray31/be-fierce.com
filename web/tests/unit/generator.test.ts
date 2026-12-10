import { describe, expect, it } from 'vitest';
import { CHUNK_LENGTH, CourseGenerator, Platform, checkHop, validateChunk } from '../../src/game/generator';
import { WORLDS, WORLD_LENGTH, difficultyAt, levelAt, worldIndexAt } from '../../src/game/worlds';

const CHUNKS = Math.ceil((WORLD_LENGTH * WORLDS.length * 1.5) / CHUNK_LENGTH); // 1.5 full world cycles

describe('course generator', () => {
  it('is deterministic for a seed', () => {
    const a = new CourseGenerator(1234), b = new CourseGenerator(1234);
    for (let i = 0; i < 20; i++) expect(JSON.stringify(a.next())).toBe(JSON.stringify(b.next()));
  });

  it('produces different courses for different seeds', () => {
    const a = new CourseGenerator(1).next(), b = new CourseGenerator(2).next();
    expect(JSON.stringify(a.platforms)).not.toBe(JSON.stringify(b.platforms));
  });

  it('keeps every required platform reachable across 200 seeds and every world', () => {
    let hops = 0, chunks = 0, movers = 0, enemies = 0, hazards = 0, coins = 0;
    const worldsSeen = new Set<number>();
    for (let seed = 1; seed <= 200; seed++) {
      const gen = new CourseGenerator(seed * 7919);
      let prev: Platform | null = null;
      for (let i = 0; i < CHUNKS; i++) {
        const c = gen.next();
        chunks++;
        worldsSeen.add(c.worldIndex);
        const v = validateChunk(c, prev);
        if (!v.ok) throw new Error(`seed ${seed * 7919} chunk ${i}: ${v.problems.join('; ')}`);
        const req = c.platforms.filter((p) => p.required);
        hops += req.length;
        movers += c.platforms.filter((p) => p.motion).length;
        enemies += c.enemies.length; hazards += c.hazards.length; coins += c.coins.length;
        expect(c.start).toBe(i * CHUNK_LENGTH);
        prev = req[req.length - 1];
      }
    }
    expect(worldsSeen.size).toBe(WORLDS.length);
    expect(movers).toBeGreaterThan(chunks * 0.3);
    expect(enemies).toBeGreaterThan(chunks * 0.3);
    expect(hazards).toBeGreaterThan(chunks * 0.1);
    expect(coins).toBeGreaterThan(chunks * 8);
    console.log(`validated ${chunks} chunks, ${hops} required platforms, ${movers} moving, ${enemies} enemies, ${hazards} hazards, ${coins} coins`);
  });

  it('always reaches the end of each chunk', () => {
    for (let seed = 1; seed <= 50; seed++) {
      const gen = new CourseGenerator(seed);
      for (let i = 0; i < 40; i++) {
        const c = gen.next();
        const last = c.platforms.filter((p) => p.required).at(-1)!;
        expect(last.base.z + last.d / 2).toBeGreaterThan(c.end - 6);
        expect(last.base.z + last.d / 2).toBeLessThan(c.end + 40);
      }
    }
  });

  it('rejects an impossible hop', () => {
    const a = { id: 1, x: 0, y: 0, z: 0, w: 4, h: 1, d: 4, required: true, style: 'float', base: { x: 0, y: 0, z: 0 } } as Platform;
    const far = { ...a, id: 2, z: 20, base: { x: 0, y: 0, z: 20 } } as Platform;
    const high = { ...a, id: 3, z: 5, y: 4, base: { x: 0, y: 4, z: 5 } } as Platform;
    expect(checkHop(a, far, 1).ok).toBe(false);
    expect(checkHop(a, high, 1).ok).toBe(false);
  });
});

describe('worlds and difficulty', () => {
  it('maps distance to worlds and cycles after the stadium', () => {
    expect(worldIndexAt(0)).toBe(0);
    expect(worldIndexAt(WORLD_LENGTH)).toBe(1);
    expect(worldIndexAt(WORLD_LENGTH * 6 + 1)).toBe(6);
    expect(worldIndexAt(WORLD_LENGTH * 7)).toBe(0);
    expect(levelAt(WORLD_LENGTH * 7)).toBe(8);
  });

  it('rises gradually with no spikes', () => {
    let prev = difficultyAt(0);
    for (let p = 10; p < 8000; p += 10) {
      const d = difficultyAt(p);
      expect(d).toBeGreaterThanOrEqual(prev);
      expect(d - prev).toBeLessThan(0.01);
      prev = d;
    }
    expect(prev).toBeLessThan(1);
  });
});
