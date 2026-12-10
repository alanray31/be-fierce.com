import { describe, expect, it } from 'vitest';
import { Box, PHYS, StepParams, newPlayer, safeGap, safeRise, stepPlayer } from '../../src/game/physics';
import { CourseGenerator, Platform, extremes, updatePlatform } from '../../src/game/generator';
import { WORLDS } from '../../src/game/worlds';

const params = (gs = 1): StepParams => ({ gravityScale: gs, friction: 1, speedBoost: 1, maxAirJumps: 0 });

/** Runs the real integrator like a careful player: start on box a, run toward the
 *  nearest landing spot on b, jump just before leaving a, and hold jump. */
function attemptHop(a: Box, b: Box, gs: number, dt = 1 / 120): boolean {
  const p = newPlayer(a.x, a.y + a.h / 2, a.z - a.d / 2 + Math.min(1.2, a.d / 2));
  p.grounded = true; p.groundId = a.id;
  let jumped = false;
  for (let t = 0; t < 6; t += dt) {
    const tx = Math.max(b.x - b.w / 2 + 0.7, Math.min(b.x + b.w / 2 - 0.7, p.x));
    const tz = Math.max(b.z - b.d / 2 + 0.8, Math.min(b.z + b.d / 2 - 0.8, p.z));
    const dx = tx - p.x, dz = tz - p.z;
    const len = Math.hypot(dx, dz) || 1;
    const nx = p.x + p.vx * dt * 3, nz = p.z + p.vz * dt * 3;
    const leaving = Math.abs(nx - a.x) > a.w / 2 + PHYS.halfWidth * 0.5 || Math.abs(nz - a.z) > a.d / 2 + PHYS.halfWidth * 0.5;
    const blocked = t > 0.3 && Math.hypot(p.vx, p.vz) < 1;
    const jumpPressed = !jumped && p.grounded && (leaving || blocked);
    if (jumpPressed) jumped = true;
    stepPlayer(p, { moveX: dx / len, moveZ: dz / len, jumpPressed, jumpHeld: true, sprint: false }, dt, [a, b], params(gs));
    if (p.grounded && p.groundId === b.id) return true;
    if (p.y < -20) return false;
  }
  return false;
}

describe('player physics', () => {
  it('lands the largest gap the generator may make, at every world gravity', () => {
    for (const w of WORLDS) {
      for (const rise of [0, safeRise(w.gravityScale) * 0.5, safeRise(w.gravityScale)]) {
        const gap = safeGap(w.gravityScale, rise);
        const a: Box = { id: 1, x: 0, y: -0.5, z: 0, w: 4, h: 1, d: 6 };
        const b: Box = { id: 2, x: 0, y: -0.5 + rise, z: 3 + gap + 1.5, w: 3, h: 1, d: 3 };
        expect(attemptHop(a, b, w.gravityScale), `${w.name} rise ${rise.toFixed(2)} gap ${gap.toFixed(2)}`).toBe(true);
      }
    }
  });

  it('cannot clear a gap well beyond the theoretical reach', () => {
    const a: Box = { id: 1, x: 0, y: -0.5, z: 0, w: 4, h: 1, d: 6 };
    const b: Box = { id: 2, x: 0, y: -0.5, z: 3 + safeGap(1, 0) * 2 + 1.5, w: 3, h: 1, d: 3 };
    expect(attemptHop(a, b, 1)).toBe(false);
  });

  it('walks up low ledges and is blocked by tall walls', () => {
    const floor: Box = { id: 1, x: 0, y: -0.5, z: 5, w: 6, h: 1, d: 20 };
    const step: Box = { id: 2, x: 0, y: -0.5 + PHYS.stepUp * 0.8, z: 12, w: 6, h: 1, d: 4 };
    const p = newPlayer(0, 0, 0); p.grounded = true; p.groundId = 1;
    for (let i = 0; i < 240; i++) stepPlayer(p, { moveX: 0, moveZ: 1, jumpPressed: false, jumpHeld: false, sprint: false }, 1 / 120, [floor, step], params());
    expect(p.z).toBeGreaterThan(10.5);
    const wall: Box = { id: 3, x: 0, y: 1.5, z: 6, w: 6, h: 3, d: 1 };
    const q = newPlayer(0, 0, 0); q.grounded = true; q.groundId = 1;
    for (let i = 0; i < 240; i++) stepPlayer(q, { moveX: 0, moveZ: 1, jumpPressed: false, jumpHeld: false, sprint: false }, 1 / 120, [floor, wall], params());
    expect(q.z).toBeLessThan(5.5 - PHYS.halfWidth + 0.01);
  });

  it('carries the player on a moving platform', () => {
    const mover = { id: 9, x: 0, y: -0.4, z: 0, w: 4, h: 0.8, d: 4, required: true, style: 'mover', base: { x: 0, y: -0.4, z: 0 }, motion: { axis: 'x', amp: 2, period: 4, phase: 0 } } as Platform;
    const p = newPlayer(0, 0, 0); p.grounded = true; p.groundId = 9;
    let t = 0;
    for (let i = 0; i < 120; i++) { t += 1 / 120; updatePlatform(mover, t); stepPlayer(p, { moveX: 0, moveZ: 0, jumpPressed: false, jumpHeld: false, sprint: false }, 1 / 120, [mover], params()); }
    expect(p.grounded).toBe(true);
    expect(Math.abs(p.x - mover.x)).toBeLessThan(0.15);
  });

  it('a bot reaches the end of generated chunks using only the real physics', () => {
    // Plays the generated course hop by hop with the same integrator the game uses.
    let hops = 0;
    for (let seed = 1; seed <= 25; seed++) {
      const gen = new CourseGenerator(seed * 31);
      let prev: Platform | null = null;
      for (let i = 0; i < 70; i++) { // 3.5 km: every world
        const c = gen.next();
        const gs = WORLDS[c.worldIndex].gravityScale;
        const path: Platform[] = (prev ? [prev, ...c.platforms.filter((p) => p.required)] : c.platforms.filter((p) => p.required));
        for (let k = 1; k < path.length; k++) {
          const a = path[k - 1], b = path[k];
          // Use the worst-case positions of moving platforms (static copies).
          for (const ea of extremes(a)) for (const eb of extremes(b)) {
            const flushWalk = Math.abs((eb.z - eb.d / 2) - (ea.z + ea.d / 2)) < 0.01 && (eb.y + eb.h / 2) - (ea.y + ea.h / 2) <= PHYS.stepUp;
            if (flushWalk) continue;
            const ok = attemptHop({ ...ea, id: 1 }, { ...eb, id: 2 }, gs);
            if (!ok) throw new Error(`seed ${seed * 31} chunk ${i} hop ${k} failed (${a.style} -> ${b.style})`);
            hops++;
          }
        }
        prev = path[path.length - 1];
      }
    }
    console.log(`bot completed ${hops} simulated hops`);
    expect(hops).toBeGreaterThan(1000);
  });
});
