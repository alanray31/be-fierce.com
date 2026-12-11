// Player physics, shared by the game and the tests. Pure TypeScript: no Three.js, no
// DOM. Axes: +z is forward along the course, +y is up, x is sideways.
// Solids are axis-aligned boxes, which keeps collision exact and cheap.

export const PHYS = {
  gravity: 30,          // m/s^2 at gravityScale 1
  jumpSpeed: 12,        // m/s upward at take-off
  runSpeed: 7,          // m/s
  sprintSpeed: 10.5,    // m/s
  groundAccel: 70,
  airAccel: 28,
  maxFall: 40,
  coyoteTime: 0.1,      // jump still allowed this long after leaving a ledge
  jumpBuffer: 0.12,     // a jump pressed this long before landing still counts
  jumpCut: 2.2,         // extra gravity while rising with jump released (short hops)
  stepUp: 0.4,          // ledges this low are walked onto
  halfWidth: 0.35,
  height: 1.1,
} as const;

/** Share of the theoretical jump reach the generator is allowed to use. Leaves room for
 *  imperfect timing and run-up, and is checked against the real integrator in tests. */
export const REACH_SAFETY = 0.72;

export interface Box {
  id: number;
  x: number; y: number; z: number;      // centre
  w: number; h: number; d: number;      // full size on x, y, z
  vx?: number; vy?: number; vz?: number; // current velocity (moving platforms)
  friction?: number;
  kind?: string;
}

export interface PlayerState {
  x: number; y: number; z: number;     // feet centre
  vx: number; vy: number; vz: number;
  grounded: boolean;
  groundId: number;
  coyote: number;
  buffer: number;
  airJumps: number;                    // extra jumps available (power-up)
  landed: boolean;                     // set for one step when touching down
  landSpeed: number;
  bumped: boolean;                     // hit a ceiling this step
}

export interface PlayerInput {
  moveX: number;      // -1..1, + is toward +x
  moveZ: number;      // -1..1, + is forward
  jumpPressed: boolean;
  jumpHeld: boolean;
  sprint: boolean;
}

export interface StepParams {
  gravityScale: number;
  friction: number;
  speedBoost: number;  // 1 = none
  maxAirJumps: number;
}

export function newPlayer(x = 0, y = 0, z = 0): PlayerState {
  return { x, y, z, vx: 0, vy: 0, vz: 0, grounded: false, groundId: -1, coyote: 0, buffer: 0, airJumps: 0, landed: false, landSpeed: 0, bumped: false };
}

// ---------- Reach (used by the generator) ----------

/** Horizontal distance covered by a full jump that lands `rise` metres higher (negative = lower). */
export function jumpReach(speed: number, gravityScale: number, rise: number): number {
  const g = PHYS.gravity * gravityScale;
  const v = PHYS.jumpSpeed;
  const disc = v * v - 2 * g * rise;
  if (disc < 0) return 0;
  const t = (v + Math.sqrt(disc)) / g;
  return speed * t;
}

export function maxRise(gravityScale: number): number {
  const g = PHYS.gravity * gravityScale;
  return (PHYS.jumpSpeed * PHYS.jumpSpeed) / (2 * g);
}

/** Largest edge-to-edge gap the generator may create for a given rise. */
export function safeGap(gravityScale: number, rise: number): number {
  return jumpReach(PHYS.runSpeed, gravityScale, rise) * REACH_SAFETY;
}

/** Largest rise the generator may create. */
export function safeRise(gravityScale: number): number {
  return maxRise(gravityScale) * 0.62;
}

// ---------- Step ----------

const overlaps = (p: PlayerState, b: Box, eps = 0) =>
  p.x + PHYS.halfWidth > b.x - b.w / 2 + eps && p.x - PHYS.halfWidth < b.x + b.w / 2 - eps &&
  p.z + PHYS.halfWidth > b.z - b.d / 2 + eps && p.z - PHYS.halfWidth < b.z + b.d / 2 - eps &&
  p.y + PHYS.height > b.y - b.h / 2 + eps && p.y < b.y + b.h / 2 - eps;

function approach(v: number, target: number, rate: number): number {
  if (v < target) return Math.min(target, v + rate);
  if (v > target) return Math.max(target, v - rate);
  return v;
}

/** Advances the player by dt seconds against the given solids. Mutates and returns state. */
export function stepPlayer(p: PlayerState, input: PlayerInput, dt: number, solids: readonly Box[], prm: StepParams): PlayerState {
  p.landed = false;
  p.bumped = false;

  // Ride moving platforms.
  if (p.grounded) {
    const g = solids.find((b) => b.id === p.groundId);
    if (g) { p.x += (g.vx ?? 0) * dt; p.z += (g.vz ?? 0) * dt; p.y += (g.vy ?? 0) * dt; }
  }

  // Horizontal control (diagonal input is normalised so it is never faster).
  let mx = input.moveX, mz = input.moveZ;
  const len = Math.hypot(mx, mz);
  if (len > 1) { mx /= len; mz /= len; }
  const speed = (input.sprint ? PHYS.sprintSpeed : PHYS.runSpeed) * prm.speedBoost;
  const groundFriction = p.grounded ? (solids.find((b) => b.id === p.groundId)?.friction ?? prm.friction) : 1;
  const accel = (p.grounded ? PHYS.groundAccel * groundFriction : PHYS.airAccel) * dt;
  p.vx = approach(p.vx, mx * speed, accel);
  p.vz = approach(p.vz, mz * speed, accel);

  // Jumping: buffered presses, coyote time and optional air jumps.
  p.buffer = input.jumpPressed ? PHYS.jumpBuffer : Math.max(0, p.buffer - dt);
  p.coyote = p.grounded ? PHYS.coyoteTime : Math.max(0, p.coyote - dt);
  if (p.buffer > 0) {
    if (p.grounded || p.coyote > 0) {
      p.vy = PHYS.jumpSpeed; p.grounded = false; p.coyote = 0; p.buffer = 0; p.airJumps = prm.maxAirJumps;
    } else if (p.airJumps > 0 && input.jumpPressed) {
      p.vy = PHYS.jumpSpeed * 0.9; p.airJumps -= 1; p.buffer = 0;
    }
  }

  // Gravity, with a stronger pull when the jump button is released early.
  const g = PHYS.gravity * prm.gravityScale;
  const cut = p.vy > 0 && !input.jumpHeld ? PHYS.jumpCut : 1;
  p.vy = Math.max(-PHYS.maxFall, p.vy - g * cut * dt);

  const wasGrounded = p.grounded;
  p.grounded = false;

  // Move and resolve one axis at a time.
  p.x += p.vx * dt;
  resolveHorizontal(p, solids, 'x', wasGrounded);
  p.z += p.vz * dt;
  resolveHorizontal(p, solids, 'z', wasGrounded);
  const prevY = p.y;
  p.y += p.vy * dt;
  for (const b of solids) {
    if (!overlaps(p, b)) continue;
    const top = b.y + b.h / 2;
    const bottom = b.y - b.h / 2;
    if (p.vy <= (b.vy ?? 0) + 0.001 && prevY >= top - 0.25 - Math.abs(b.vy ?? 0) * dt) {
      if (!wasGrounded) { p.landed = true; p.landSpeed = -p.vy; }
      p.y = top; p.vy = b.vy && b.vy > 0 ? 0 : 0; p.grounded = true; p.groundId = b.id;
    } else if (p.vy > 0) {
      p.y = bottom - PHYS.height; p.vy = 0; p.bumped = true;
    }
  }
  // Keep contact when standing still on a box (no gap from rounding).
  if (!p.grounded && wasGrounded && p.vy <= 0) {
    for (const b of solids) {
      const top = b.y + b.h / 2;
      if (Math.abs(p.y - top) < 0.05 && p.x + PHYS.halfWidth > b.x - b.w / 2 && p.x - PHYS.halfWidth < b.x + b.w / 2 &&
          p.z + PHYS.halfWidth > b.z - b.d / 2 && p.z - PHYS.halfWidth < b.z + b.d / 2) {
        p.y = top; p.vy = 0; p.grounded = true; p.groundId = b.id; break;
      }
    }
  }
  return p;
}

function resolveHorizontal(p: PlayerState, solids: readonly Box[], axis: 'x' | 'z', grounded: boolean): void {
  for (const b of solids) {
    if (!overlaps(p, b, 0.0005)) continue;
    const top = b.y + b.h / 2;
    // Walk up low ledges instead of stopping.
    if (grounded && top - p.y <= PHYS.stepUp && top - p.y > 0) {
      p.y = top;
      continue;
    }
    if (p.y >= top - 0.02) continue;
    if (axis === 'x') {
      p.x = p.x < b.x ? b.x - b.w / 2 - PHYS.halfWidth : b.x + b.w / 2 + PHYS.halfWidth;
      p.vx = 0;
    } else {
      p.z = p.z < b.z ? b.z - b.d / 2 - PHYS.halfWidth : b.z + b.d / 2 + PHYS.halfWidth;
      p.vz = 0;
    }
  }
}
