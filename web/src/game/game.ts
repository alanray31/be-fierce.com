import * as THREE from 'three';
import { GameAudio } from './audio';
import { CHUNK_LENGTH, Chunk, CourseGenerator, PowerType, top, updatePlatform } from './generator';
import { Input } from './input';
import { Box, PHYS, PlayerState, newPlayer, stepPlayer } from './physics';
import { PollyAnim, createPolly } from './polly3d';
import { ChunkView, POWER_COLORS, WorldView } from './view';
import { WORLDS, WORLD_LENGTH, levelAt, worldIndexAt } from './worlds';

// The Fierce Polly game: renderer, fixed-step simulation, camera, scoring and the
// course window. UI lives in main.ts; this class reports through callbacks.

export type Quality = 'high' | 'medium' | 'low';
export type GameState = 'ready' | 'playing' | 'paused' | 'over';

export interface HudData {
  score: number; best: number; coins: number; distance: number; level: number; world: string;
  lives: number; maxLives: number; power: PowerType | null; active: { type: PowerType; left: number }[]; combo: number; multiplier: number;
}
export interface RunResult { score: number; distance: number; coins: number; stomps: number; bestCombo: number; worldIndex: number; seed: number; }

export interface GameCallbacks {
  onHud(h: HudData): void;
  onAnnounce(text: string, kind?: 'world' | 'info' | 'warn'): void;
  onGameOver(r: RunResult): void;
  onStateChange(s: GameState): void;
  onContextLost(lost: boolean): void;
}

const QUALITY = {
  high: { shadow: 2048, particles: 520, far: 210, maxPR: 2, ahead: 170 },
  medium: { shadow: 1024, particles: 280, far: 170, maxPR: 1.5, ahead: 150 },
  low: { shadow: 0, particles: 110, far: 120, maxPR: 1, ahead: 110 },
} as const;

const STEP = 1 / 120;
const MAX_LIVES = 3;
const POWER_TIME: Record<PowerType, number> = { magnet: 10, shield: 15, boots: 12, turbo: 8 };

export class Game {
  state: GameState = 'ready';
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private sun: THREE.DirectionalLight;
  private hemi: THREE.HemisphereLight;
  private sky: THREE.Mesh;
  private skyMat: THREE.ShaderMaterial;
  private floor: THREE.Mesh;
  private ambient: THREE.Points;
  private bursts: THREE.Points;
  private burstVel: Float32Array;
  private burstLife: Float32Array;
  private burstNext = 0;
  private view: WorldView;
  private polly = createPolly();
  private audio = new GameAudio();
  readonly input: Input;

  private gen!: CourseGenerator;
  private chunks: { chunk: Chunk; view: ChunkView }[] = [];
  private collected = new Set<number>();
  private passed = new Set<number>();
  private player: PlayerState = newPlayer();
  private time = 0;
  private acc = 0;
  private last = 0;
  private raf = 0;
  private running = false;

  // Run state
  seed = 1;
  private score = 0;
  private bonus = 0;
  private maxZ = 0;
  private coins = 0;
  private stomps = 0;
  private combo = 0;
  private bestCombo = 0;
  private comboTimer = 0;
  private lives = MAX_LIVES;
  private invuln = 0;
  private slot: PowerType | null = null;
  private active = new Map<PowerType, number>();
  private worldIndex = 0;
  private blend = { from: 0, to: 0, t: 1 };
  private checkpoint = { x: 0, y: 0, z: 2 };
  private lastGround = -1;
  private hurtTimer = 0;
  private best = 0;
  private yawOffset = 0;
  private yawIdle = 0;
  private shake = 0;
  private facing = 0;
  private god = false;
  private lastR = 0;
  private pendingJump = false;
  private pendingPower = false;

  // Rendering quality
  quality: Quality = 'medium';
  private autoQuality = true;
  private pixelRatio = 1;
  private fpsEma = 60;
  private slowFor = 0;
  private fastFor = 0;
  private frameSkip = 0;
  private reducedMotion: boolean;
  private lastHud = '';

  constructor(private canvas: HTMLCanvasElement, controls: HTMLElement | null, private cb: GameCallbacks, opts: { quality: 'auto' | Quality; antialias: boolean; reducedMotion: boolean }) {
    this.reducedMotion = opts.reducedMotion;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: opts.antialias, powerPreference: 'high-performance', alpha: false });
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.shadowMap.type = THREE.PCFSoftShadowMap;

    this.camera = new THREE.PerspectiveCamera(62, 1, 0.1, 220);
    this.scene.fog = new THREE.Fog(WORLDS[0].fog, 40, 170);

    this.hemi = new THREE.HemisphereLight('#ffffff', '#444455', 0.9);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight('#fff3e0', 2.1);
    this.sun.position.set(-12, 24, -8);
    this.sun.shadow.camera.left = -22; this.sun.shadow.camera.right = 22;
    this.sun.shadow.camera.top = 22; this.sun.shadow.camera.bottom = -22;
    this.sun.shadow.camera.near = 1; this.sun.shadow.camera.far = 80;
    this.sun.shadow.bias = -0.0008;
    this.scene.add(this.sun, this.sun.target);

    this.skyMat = new THREE.ShaderMaterial({
      side: THREE.BackSide, depthWrite: false, fog: false,
      uniforms: { top: { value: new THREE.Color(WORLDS[0].sky[0]) }, horizon: { value: new THREE.Color(WORLDS[0].sky[1]) } },
      vertexShader: 'varying vec3 vP; void main(){ vP = normalize(position); gl_Position = projectionMatrix * modelViewMatrix * vec4(position,1.0); }',
      fragmentShader: 'uniform vec3 top; uniform vec3 horizon; varying vec3 vP; void main(){ float h = clamp(vP.y*1.4+0.15,0.0,1.0); gl_FragColor = vec4(mix(horizon, top, h), 1.0); }',
    });
    this.sky = new THREE.Mesh(new THREE.SphereGeometry(1, 24, 12), this.skyMat);
    this.sky.frustumCulled = false;
    this.scene.add(this.sky);

    this.floor = new THREE.Mesh(new THREE.PlaneGeometry(600, 600), new THREE.MeshStandardMaterial({ color: '#000', emissive: '#000', roughness: 1, transparent: true, opacity: 0 }));
    this.floor.rotation.x = -Math.PI / 2;
    this.scene.add(this.floor);

    this.view = new WorldView(this.scene);
    this.scene.add(this.polly.root);

    // Ambient particles (stars, snow, embers, pollen) that wrap around the player.
    this.ambient = new THREE.Points(new THREE.BufferGeometry(), new THREE.PointsMaterial({ size: 0.18, transparent: true, opacity: 0.8, depthWrite: false, color: '#ffffff' }));
    this.ambient.frustumCulled = false;
    this.scene.add(this.ambient);

    // Burst particles for coins and stomps (fixed-size pool).
    const N = 240;
    const bg = new THREE.BufferGeometry();
    bg.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(N * 3).fill(-9999), 3));
    bg.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(N * 3).fill(1), 3));
    this.bursts = new THREE.Points(bg, new THREE.PointsMaterial({ size: 0.22, vertexColors: true, transparent: true, depthWrite: false, blending: THREE.AdditiveBlending }));
    this.bursts.frustumCulled = false;
    this.burstVel = new Float32Array(N * 3);
    this.burstLife = new Float32Array(N);
    this.scene.add(this.bursts);

    this.input = new Input(canvas.parentElement ?? canvas, controls);
    this.setQuality(opts.quality);

    canvas.addEventListener('webglcontextlost', this.onLost, false);
    canvas.addEventListener('webglcontextrestored', this.onRestored, false);
    document.addEventListener('visibilitychange', this.onVisibility);
    window.addEventListener('resize', this.resize);
    this.resize();
    this.newRun(this.seed);
    this.loopStart();
  }

  // ---------- lifecycle ----------
  private onLost = (e: Event) => { e.preventDefault(); this.loopStop(); if (this.state === 'playing') this.pause(); this.cb.onContextLost(true); };
  private onRestored = () => { this.cb.onContextLost(false); this.loopStart(); };
  private onVisibility = () => {
    if (document.hidden) { if (this.state === 'playing') this.pause(); this.audio.suspend(); this.loopStop(); }
    else { this.audio.resume(); this.loopStart(); }
  };

  resize = () => {
    const w = this.canvas.clientWidth || window.innerWidth, h = this.canvas.clientHeight || window.innerHeight;
    this.renderer.setPixelRatio(this.pixelRatio);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.fov = w < h ? 72 : 62;
    this.camera.updateProjectionMatrix();
  };

  setQuality(q: 'auto' | Quality): void {
    this.autoQuality = q === 'auto';
    const coarse = window.matchMedia('(pointer: coarse)').matches;
    this.quality = q === 'auto' ? (coarse ? 'low' : 'medium') : q;
    this.applyQuality();
  }

  private applyQuality(): void {
    const Q = QUALITY[this.quality];
    this.pixelRatio = Math.min(window.devicePixelRatio || 1, Q.maxPR);
    const shadows = Q.shadow > 0;
    this.renderer.shadowMap.enabled = shadows;
    this.sun.castShadow = shadows;
    if (shadows) { this.sun.shadow.mapSize.set(Q.shadow, Q.shadow); this.sun.shadow.map?.dispose(); this.sun.shadow.map = null; }
    this.view.setShadows(shadows);
    this.camera.far = Q.far;
    this.sky.scale.setScalar(Q.far * 0.92);
    const fog = this.scene.fog as THREE.Fog;
    fog.far = Q.far - 10; fog.near = Q.far * 0.25;
    this.buildAmbient(Q.particles);
    this.resize();
  }

  configureAudio(on: boolean, vol: number): void { this.audio.configure(on, vol); }
  setSkin(i: number): void { this.polly.setSkin(i); }
  setBest(b: number): void { this.best = b; }

  // ---------- run control ----------
  newRun(seed: number): void {
    for (const c of this.chunks) this.view.removeChunk(c.view);
    this.chunks = [];
    this.collected.clear(); this.passed.clear();
    this.seed = seed >>> 0;
    this.gen = new CourseGenerator(this.seed);
    this.player = newPlayer(0, 0, 2);
    this.player.grounded = true;
    this.time = 0; this.score = 0; this.bonus = 0; this.maxZ = 0; this.coins = 0; this.stomps = 0;
    this.combo = 0; this.bestCombo = 0; this.lives = MAX_LIVES; this.invuln = 0; this.slot = null; this.active.clear();
    this.worldIndex = 0; this.blend = { from: 0, to: 0, t: 1 };
    this.checkpoint = { x: 0, y: 0, z: 2 }; this.lastGround = -1; this.yawOffset = 0; this.facing = 0;
    this.applyWorldColors(0, 0, 1);
    this.ensureChunks();
    this.polly.root.position.set(0, 0, 2);
    this.polly.root.rotation.set(0, 0, 0);
    this.lastHud = '';
    this.pushHud();
  }

  start(seed?: number): void {
    this.audio.unlock();
    if (seed !== undefined || this.state === 'over') this.newRun(seed ?? (Math.random() * 2 ** 32) >>> 0);
    this.setState('playing');
    this.audio.play('click');
  }
  pause(): void { if (this.state === 'playing') { this.setState('paused'); this.input.clear(); } }
  resume(): void { if (this.state === 'paused') { this.audio.unlock(); this.setState('playing'); this.last = performance.now(); } }
  restart(): void { this.newRun((Math.random() * 2 ** 32) >>> 0); this.setState('playing'); }

  private setState(s: GameState): void {
    this.state = s;
    this.input.active = s === 'playing';
    this.cb.onStateChange(s);
    if (s === 'playing') this.loopStart();
  }

  // ---------- loop ----------
  private loopStart(): void {
    if (this.running || document.hidden) return;
    this.running = true;
    this.last = performance.now();
    this.raf = requestAnimationFrame(this.frame);
  }
  private loopStop(): void { this.running = false; cancelAnimationFrame(this.raf); }

  private frame = (now: number) => {
    if (!this.running) return;
    this.raf = requestAnimationFrame(this.frame);
    // Menus and pause screens only need a gentle background: about 15 frames a second.
    if (this.state !== 'playing' && now - this.last < 66) return;
    const dt = Math.min(0.1, (now - this.last) / 1000);
    this.last = now;
    this.trackFps(dt);

    const f = this.input.read();
    if (f.pausePressed) { if (this.state === 'playing') this.pause(); else if (this.state === 'paused' && this.allowKeyResume) this.resume(); }
    if (f.restartPressed && this.state === 'playing') {
      if (now - this.lastR < 2000) { this.lastR = 0; this.restart(); this.cb.onAnnounce('New run', 'info'); }
      else { this.lastR = now; this.cb.onAnnounce('Press R again within 2 seconds to restart', 'warn'); }
    }
    if (f.jumpPressed) this.pendingJump = true;
    if (f.powerPressed) this.pendingPower = true;

    if (this.state === 'playing') {
      this.acc += dt;
      let steps = 0;
      while (this.acc >= STEP && steps < 12) {
        const jp = this.pendingJump, pp = this.pendingPower;
        this.pendingJump = false; this.pendingPower = false;
        this.simulate(STEP, { ...f, jumpPressed: jp, powerPressed: pp }, true);
        f.jumpPressed = false; f.powerPressed = false;
        this.acc -= STEP; steps++;
      }
      if (steps >= 12) this.acc = 0;
    } else {
      // Idle scene: Polly breathes, the world keeps moving.
      this.time += dt;
      for (const c of this.chunks) for (const p of c.chunk.platforms) if (p.motion) { updatePlatform(p, this.time); c.view.platformMeshes.get(p.id)?.position.set(p.x, p.y, p.z); }
      this.polly.update(dt, this.state === 'over' ? 'hurt' : 'idle', 0);
    }
    this.animate(dt);
    this.updateCamera(dt, f.camYaw);

    // Low quality targets a steady 30 FPS to save battery.
    if (this.quality === 'low') { this.frameSkip ^= 1; if (this.frameSkip && this.fpsEma > 40) return; }
    this.renderer.render(this.scene, this.camera);
  };

  private trackFps(dt: number): void {
    if (dt <= 0) return;
    this.fpsEma += (1 / dt - this.fpsEma) * 0.05;
    if (!this.autoQuality || this.state !== 'playing') return;
    if (this.fpsEma < 45) { this.slowFor += dt; this.fastFor = 0; } else if (this.fpsEma > 58) { this.fastFor += dt; this.slowFor = 0; } else { this.slowFor = 0; this.fastFor = 0; }
    const maxPR = Math.min(window.devicePixelRatio || 1, QUALITY[this.quality].maxPR);
    if (this.slowFor > 1.5) {
      this.slowFor = 0;
      if (this.pixelRatio > 0.65) { this.pixelRatio = Math.max(0.6, this.pixelRatio * 0.85); this.resize(); }
      else if (this.quality !== 'low') { this.quality = this.quality === 'high' ? 'medium' : 'low'; this.applyQuality(); }
    } else if (this.fastFor > 4 && this.pixelRatio < maxPR) {
      this.fastFor = 0; this.pixelRatio = Math.min(maxPR, this.pixelRatio * 1.1); this.resize();
    }
  }

  // ---------- simulation ----------
  private nearbySolids(): Box[] {
    const out: Box[] = [];
    const pz = this.player.z;
    for (const c of this.chunks) {
      if (c.chunk.end < pz - 25 || c.chunk.start > pz + 25) continue; // spatial cull by chunk
      for (const p of c.chunk.platforms) if (Math.abs(p.z - pz) < p.d / 2 + 6 && Math.abs(p.x - this.player.x) < p.w / 2 + 6) out.push(p);
    }
    return out;
  }

  private simulate(dt: number, f: ReturnType<Input['read']>, _first: boolean): void {
    void _first;
    this.time += dt;
    const p = this.player;
    const world = WORLDS[worldIndexAt(p.z)];

    for (const c of this.chunks) for (const pl of c.chunk.platforms) if (pl.motion) updatePlatform(pl, this.time);

    // Camera-relative movement.
    const yaw = this.yawOffset;
    const fx = Math.sin(yaw), fz = Math.cos(yaw), rx = -Math.cos(yaw), rz = Math.sin(yaw);
    const moveX = fx * f.y + rx * f.x, moveZ = fz * f.y + rz * f.x;

    if (f.powerPressed) this.activatePower();

    const wasGrounded = p.grounded;
    stepPlayer(p, { moveX, moveZ, jumpPressed: f.jumpPressed, jumpHeld: f.jumpHeld, sprint: f.sprint }, dt, this.nearbySolids(), {
      gravityScale: world.gravityScale, friction: world.friction,
      speedBoost: this.active.has('turbo') ? 1.35 : 1,
      maxAirJumps: this.active.has('boots') ? 1 : 0,
    });
    if (f.jumpPressed && (wasGrounded || p.vy > PHYS.jumpSpeed * 0.8)) { this.audio.play('jump'); this.vibrate(8); }
    if (p.landed) {
      this.polly.squash(Math.min(0.5, p.landSpeed / 40));
      if (p.landSpeed > 6) this.audio.play('land');
      this.onLand();
    }

    // Timers
    this.invuln = Math.max(0, this.invuln - dt);
    this.hurtTimer = Math.max(0, this.hurtTimer - dt);
    this.comboTimer -= dt;
    if (this.comboTimer <= 0 && this.combo > 0) this.combo = 0;
    for (const [k, v] of this.active) { const left = v - dt; if (left <= 0) { this.active.delete(k); this.cb.onAnnounce(`${powerName(k)} wore off`, 'info'); } else this.active.set(k, left); }

    // Progress and worlds
    if (p.z > this.maxZ) this.maxZ = p.z;
    const wi = worldIndexAt(this.maxZ);
    if (wi !== this.worldIndex) {
      this.blend = { from: this.worldIndex, to: wi, t: 0 };
      this.worldIndex = wi;
      this.bonus += 500;
      this.audio.play('world');
      this.cb.onAnnounce(`Level ${levelAt(this.maxZ)}: ${WORLDS[wi].name}`, 'world');
    }

    this.interact(dt);
    this.ensureChunks();

    // Falling off the course
    const floorY = this.lowestNearbyTop() - 14;
    if (p.y < floorY) this.loseLife(true);

    this.score = Math.floor(this.maxZ) + this.bonus;
    this.pushHud();
  }

  private lowestNearbyTop(): number {
    let lo = Infinity;
    for (const c of this.chunks) {
      if (c.chunk.end < this.player.z - 30 || c.chunk.start > this.player.z + 30) continue;
      for (const pl of c.chunk.platforms) lo = Math.min(lo, top(pl));
    }
    return Number.isFinite(lo) ? lo : this.checkpoint.y;
  }

  private onLand(): void {
    const id = this.player.groundId;
    if (id === this.lastGround) return;
    this.lastGround = id;
    for (const c of this.chunks) {
      const pl = c.chunk.platforms.find((q) => q.id === id);
      if (!pl) continue;
      if (pl.required) this.addCombo();
      if (pl.checkpoint && c.chunk.index > 0 && this.checkpoint.z < c.chunk.checkpoint.z) {
        this.checkpoint = { ...c.chunk.checkpoint };
        this.audio.play('checkpoint');
        this.cb.onAnnounce('Checkpoint', 'info');
      }
      break;
    }
  }

  private addCombo(): void {
    this.combo++;
    this.bestCombo = Math.max(this.bestCombo, this.combo);
    this.comboTimer = 4;
  }
  private get multiplier(): number { return Math.min(4, 1 + Math.floor(this.combo / 5) * 0.5); }

  private interact(dt: number): void {
    const p = this.player;
    const pc = new THREE.Vector3(p.x, p.y + PHYS.height / 2, p.z);
    const magnet = this.active.has('magnet');
    for (const c of this.chunks) {
      if (c.chunk.end < p.z - 12 || c.chunk.start > p.z + 12) continue;
      // Coins
      for (const coin of c.chunk.coins) {
        const m = c.view.coins.get(coin.id);
        if (!m) continue;
        const dx = m.position.x - pc.x, dy = m.position.y - pc.y, dz = m.position.z - pc.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (magnet && d2 < 49) { const k = Math.min(1, dt * 10); m.position.x -= dx * k; m.position.y -= dy * k; m.position.z -= dz * k; }
        if (d2 < 0.9) {
          this.collected.add(coin.id);
          c.view.coins.delete(coin.id);
          m.visible = false;
          this.coins++;
          this.addCombo();
          this.bonus += Math.round(10 * this.multiplier);
          this.burst(m.position, '#ffd23f', 10);
          this.audio.play('coin');
        }
      }
      // Power-ups
      for (const pu of c.chunk.powerups) {
        const o = c.view.powerups.get(pu.id);
        if (!o) continue;
        if (o.position.distanceToSquared(pc) < 1.1) {
          this.collected.add(pu.id); c.view.powerups.delete(pu.id); o.visible = false;
          const replaced = this.slot;
          this.slot = pu.type;
          this.audio.play('power');
          this.burst(o.position, POWER_COLORS[pu.type], 18);
          this.cb.onAnnounce(`${powerName(pu.type)} ready. Press E or the star button to use it${replaced ? ` (replaced ${powerName(replaced)})` : ''}`, 'info');
        }
      }
      // Enemies
      for (const ev of c.view.enemies) {
        if (!ev.alive) continue;
        const ex = ev.obj.position.x, ey = ev.obj.position.y + 0.45, ez = ev.obj.position.z;
        const dx = pc.x - ex, dy = pc.y - ey, dz = pc.z - ez;
        if (dx * dx + dz * dz < 0.85 * 0.85 && Math.abs(dy) < 1.05) {
          if (p.vy < 0 && p.y > ey - 0.1) {
            ev.alive = false; ev.squash = 0.0001;
            p.vy = PHYS.jumpSpeed * 0.75; p.grounded = false;
            this.stomps++; this.addCombo();
            this.bonus += Math.round(50 * this.multiplier);
            this.burst(ev.obj.position, WORLDS[c.chunk.worldIndex].hazard, 16);
            this.audio.play('stomp'); this.vibrate(20);
            this.shake = 0.25;
          } else {
            this.hurt(ex, ez);
          }
        } else if (!this.passed.has(ev.data.id) && pc.z > ez + 2) {
          this.passed.add(ev.data.id); this.bonus += 25;
        }
      }
      // Hazards
      for (const h of c.chunk.hazards) {
        const inX = Math.abs(p.x - h.x) < h.w / 2 + PHYS.halfWidth - 0.15;
        const inZ = Math.abs(p.z - h.z) < h.d / 2 + PHYS.halfWidth - 0.15;
        const inY = p.y < h.y + h.h / 2 - 0.05 && p.y + PHYS.height > h.y - h.h / 2;
        if (inX && inZ && inY) { this.hurt(h.x, h.z); p.vy = Math.max(p.vy, 8); }
        else if (!this.passed.has(h.id) && p.z > h.z + h.d / 2 + 0.5 && Math.abs(p.x - h.x) < h.w / 2 + 3) { this.passed.add(h.id); this.bonus += 25; }
      }
    }
  }

  private hurt(fromX: number, fromZ: number): void {
    if (this.invuln > 0 || this.god) return;
    const p = this.player;
    const dx = p.x - fromX, dz = p.z - fromZ;
    const d = Math.hypot(dx, dz) || 1;
    p.vx = (dx / d) * 7; p.vz = (dz / d) * 7; p.vy = Math.max(p.vy, 7); p.grounded = false;
    this.combo = 0;
    if (this.active.has('shield')) {
      this.active.delete('shield');
      this.invuln = 1.2;
      this.cb.onAnnounce('Shield blocked a hit', 'info');
      this.audio.play('stomp');
      return;
    }
    this.lives--;
    this.invuln = 1.6; this.hurtTimer = 0.5;
    this.audio.play('hurt'); this.vibrate([30, 40, 30]);
    this.shake = 0.4;
    this.cb.onAnnounce(this.lives > 0 ? `Ouch! ${this.lives} ${this.lives === 1 ? 'life' : 'lives'} left` : 'Out of lives', 'warn');
    if (this.lives <= 0) this.gameOver();
  }

  private loseLife(fell: boolean): void {
    if (this.god) { this.respawn(); return; }
    this.lives--;
    this.combo = 0;
    this.audio.play('hurt'); this.vibrate([30, 40, 30]);
    if (this.lives <= 0) { this.gameOver(); return; }
    this.cb.onAnnounce(`${fell ? 'Fell!' : 'Ouch!'} ${this.lives} ${this.lives === 1 ? 'life' : 'lives'} left. Back to the checkpoint`, 'warn');
    this.respawn();
  }

  private respawn(): void {
    const p = this.player;
    p.x = this.checkpoint.x; p.y = this.checkpoint.y + 0.05; p.z = this.checkpoint.z;
    p.vx = p.vy = p.vz = 0; p.grounded = false;
    this.invuln = 2;
    this.lastGround = -1;
  }

  private gameOver(): void {
    this.setState('over');
    this.audio.play('over');
    this.cb.onGameOver({ score: this.score, distance: Math.floor(this.maxZ), coins: this.coins, stomps: this.stomps, bestCombo: this.bestCombo, worldIndex: Math.min(WORLDS.length - 1, Math.floor(this.maxZ / WORLD_LENGTH)), seed: this.seed });
  }

  private activatePower(): void {
    if (!this.slot) { this.cb.onAnnounce('No power-up stored', 'info'); return; }
    const t = this.slot;
    this.slot = null;
    this.active.set(t, POWER_TIME[t]);
    this.audio.play('power');
    this.burst(this.polly.root.position, POWER_COLORS[t], 24);
    this.cb.onAnnounce(`${powerName(t)} on`, 'info');
  }

  private vibrate(pattern: number | number[]): void {
    if (this.vibrationOn && 'vibrate' in navigator) { try { navigator.vibrate(pattern); } catch { /* not supported */ } }
  }
  vibrationOn = true;
  allowKeyResume = true;

  // ---------- course window ----------
  private ensureChunks(): void {
    const ahead = QUALITY[this.quality].ahead;
    const pz = Math.max(this.player.z, this.maxZ);
    while (!this.chunks.length || this.chunks[this.chunks.length - 1].chunk.end < pz + ahead) {
      const chunk = this.gen.next();
      this.chunks.push({ chunk, view: this.view.addChunk(chunk, this.collected) });
    }
    while (this.chunks.length && this.chunks[0].chunk.end < this.player.z - 40 && this.chunks[0].chunk.end < this.checkpoint.z - CHUNK_LENGTH) {
      const old = this.chunks.shift()!;
      this.view.removeChunk(old.view);
      for (const c of old.chunk.coins) this.collected.delete(c.id);
      for (const c of old.chunk.powerups) this.collected.delete(c.id);
      for (const e of old.chunk.enemies) this.passed.delete(e.id);
      for (const h of old.chunk.hazards) this.passed.delete(h.id);
    }
  }

  // ---------- visuals ----------
  private animate(dt: number): void {
    const p = this.player;
    const t = this.time;
    // Platforms, coins, enemies, power-ups
    for (const c of this.chunks) {
      if (c.chunk.end < p.z - 60 || c.chunk.start > p.z + 220) continue;
      for (const pl of c.chunk.platforms) if (pl.motion) c.view.platformMeshes.get(pl.id)?.position.set(pl.x, pl.y, pl.z);
      for (const [, m] of c.view.coins) m.rotation.y += dt * 3;
      for (const [, o] of c.view.powerups) { o.rotation.y += dt * 1.6; const r = o.getObjectByName('ring'); if (r) r.rotation.x += dt * 2; }
      if (c.view.flag) { const fl = c.view.flag.getObjectByName('flag'); if (fl) fl.rotation.y = Math.sin(t * 3) * 0.3; }
      for (const ev of c.view.enemies) {
        const e = ev.data;
        if (!ev.alive) {
          if (ev.obj.visible) { ev.squash += dt * 4; ev.obj.scale.set(1 + ev.squash, Math.max(0.05, 1 - ev.squash * 2), 1 + ev.squash); if (ev.squash > 0.5) ev.obj.visible = false; }
          continue;
        }
        ev.t += dt * (this.state === 'playing' ? 1 : 0.3);
        const span = e.max - e.min;
        const u = span > 0 ? (Math.sin((ev.t * e.speed) / Math.max(0.5, span / 2)) * 0.5 + 0.5) : 0.5;
        const off = e.min + u * span;
        ev.obj.position.set(e.axis === 'x' ? e.x + off : e.x, e.y + Math.abs(Math.sin(ev.t * 6)) * 0.12, e.axis === 'z' ? e.z + off : e.z);
        const inner = ev.obj.getObjectByName('inner');
        if (inner) inner.rotation.y = Math.atan2(p.x - ev.obj.position.x, p.z - ev.obj.position.z) + Math.PI;
      }
    }

    // Polly
    const speed = Math.hypot(p.vx, p.vz);
    if (speed > 0.5) this.facing = lerpAngle(this.facing, Math.atan2(p.vx, p.vz), Math.min(1, dt * 12));
    this.polly.root.position.set(p.x, p.y, p.z);
    if (this.state === 'playing') {
      this.polly.root.rotation.y = this.facing;
      let anim: PollyAnim = 'idle';
      if (this.hurtTimer > 0) anim = 'hurt';
      else if (!p.grounded) anim = p.vy > 0 ? 'jump' : 'fall';
      else if (speed > 0.6) anim = 'run';
      this.polly.update(dt, anim, speed);
    }
    this.polly.root.visible = this.invuln <= 0 || Math.floor(this.time * 12) % 2 === 0 || this.state !== 'playing';

    // World colour transition
    if (this.blend.t < 1) { this.blend.t = Math.min(1, this.blend.t + dt / 2.5); this.applyWorldColors(this.blend.from, this.blend.to, this.blend.t); }

    // Lights and environment follow the player
    this.sun.position.set(p.x - 12, p.y + 24, p.z - 8);
    this.sun.target.position.set(p.x, p.y, p.z + 6);
    this.sky.position.copy(this.camera.position);
    this.floor.position.set(p.x, this.lowestNearbyTop() - 16, p.z + 40);
    this.updateAmbient(dt);
    this.updateBursts(dt);
  }

  private applyWorldColors(a: number, b: number, t: number): void {
    const A = WORLDS[a], B = WORLDS[b];
    const mix = (x: string, y: string) => new THREE.Color(x).lerp(new THREE.Color(y), t);
    this.skyMat.uniforms.top.value.copy(mix(A.sky[0], B.sky[0]));
    this.skyMat.uniforms.horizon.value.copy(mix(A.sky[1], B.sky[1]));
    (this.scene.fog as THREE.Fog).color.copy(mix(A.fog, B.fog));
    this.hemi.intensity = A.ambient + (B.ambient - A.ambient) * t + 0.3;
    this.hemi.groundColor.copy(mix(A.side, B.side));
    const fm = this.floor.material as THREE.MeshStandardMaterial;
    const floorStyle = (w: typeof A) => (w.id === 'lava' ? { c: '#ff4a10', o: 0.95 } : w.id === 'stadium' ? { c: '#1f7a34', o: 0.95 } : w.id === 'arctic' ? { c: '#cfe6ff', o: 0.6 } : { c: w.fog, o: 0 });
    const fa = floorStyle(A), fb = floorStyle(B);
    fm.color.copy(mix(fa.c, fb.c));
    fm.emissive.copy(mix(fa.c, fb.c)).multiplyScalar(B.id === 'lava' || A.id === 'lava' ? 0.8 : 0.15);
    fm.opacity = fa.o + (fb.o - fa.o) * t;
    const am = this.ambient.material as THREE.PointsMaterial;
    am.color.copy(mix(ambientColor(A.id), ambientColor(B.id)));
  }

  private buildAmbient(n: number): void {
    const pos = new Float32Array(n * 3);
    for (let i = 0; i < n; i++) { pos[i * 3] = (Math.random() - 0.5) * 80; pos[i * 3 + 1] = (Math.random() - 0.3) * 40; pos[i * 3 + 2] = (Math.random() - 0.2) * 120; }
    this.ambient.geometry.dispose();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    this.ambient.geometry = g;
  }

  private updateAmbient(dt: number): void {
    const id = WORLDS[this.worldIndex].id;
    const attr = this.ambient.geometry.getAttribute('position') as THREE.BufferAttribute;
    const a = attr.array as Float32Array;
    const fall = id === 'arctic' ? -3 : id === 'lava' ? 2.5 : id === 'forest' || id === 'sky' ? 0.4 : 0;
    const p = this.player;
    for (let i = 0; i < a.length; i += 3) {
      a[i + 1] += fall * dt * (0.6 + ((i * 7) % 10) / 10);
      if (id === 'arctic') a[i] += Math.sin(this.time + i) * dt * 0.6;
      // wrap around the player
      if (a[i + 2] < p.z - 30) a[i + 2] += 120; else if (a[i + 2] > p.z + 90) a[i + 2] -= 120;
      if (a[i] < p.x - 40) a[i] += 80; else if (a[i] > p.x + 40) a[i] -= 80;
      if (a[i + 1] < p.y - 15) a[i + 1] += 40; else if (a[i + 1] > p.y + 25) a[i + 1] -= 40;
    }
    attr.needsUpdate = true;
    const m = this.ambient.material as THREE.PointsMaterial;
    m.size = id === 'cosmic' || id === 'neon' ? 0.22 : id === 'arctic' ? 0.16 : 0.12;
    m.opacity = id === 'stadium' ? 0.5 : 0.85;
  }

  private burst(at: THREE.Vector3, color: string, n: number): void {
    const pos = this.bursts.geometry.getAttribute('position') as THREE.BufferAttribute;
    const col = this.bursts.geometry.getAttribute('color') as THREE.BufferAttribute;
    const c = new THREE.Color(color);
    const N = this.burstLife.length;
    const count = this.quality === 'low' ? Math.ceil(n / 2) : n;
    for (let k = 0; k < count; k++) {
      const i = this.burstNext; this.burstNext = (this.burstNext + 1) % N;
      pos.setXYZ(i, at.x, at.y, at.z);
      col.setXYZ(i, c.r, c.g, c.b);
      this.burstVel[i * 3] = (Math.random() - 0.5) * 6;
      this.burstVel[i * 3 + 1] = Math.random() * 6 + 1;
      this.burstVel[i * 3 + 2] = (Math.random() - 0.5) * 6;
      this.burstLife[i] = 0.7;
    }
    pos.needsUpdate = true; col.needsUpdate = true;
  }

  private updateBursts(dt: number): void {
    const pos = this.bursts.geometry.getAttribute('position') as THREE.BufferAttribute;
    const a = pos.array as Float32Array;
    let any = false;
    for (let i = 0; i < this.burstLife.length; i++) {
      if (this.burstLife[i] <= 0) continue;
      any = true;
      this.burstLife[i] -= dt;
      this.burstVel[i * 3 + 1] -= 14 * dt;
      a[i * 3] += this.burstVel[i * 3] * dt; a[i * 3 + 1] += this.burstVel[i * 3 + 1] * dt; a[i * 3 + 2] += this.burstVel[i * 3 + 2] * dt;
      if (this.burstLife[i] <= 0) a[i * 3 + 1] = -9999;
    }
    if (any) pos.needsUpdate = true;
  }

  private updateCamera(dt: number, camYaw: number): void {
    if (camYaw) { this.yawOffset += camYaw; this.yawIdle = 0; } else this.yawIdle += dt;
    if (this.yawIdle > 2.5) this.yawOffset *= Math.exp(-dt * 1.5); // drift back behind Polly
    const p = this.player;
    const yaw = this.yawOffset;
    const dist = this.camera.aspect < 1 ? 8.8 : 7.6;
    const target = new THREE.Vector3(p.x - Math.sin(yaw) * dist, p.y + 4.2, p.z - Math.cos(yaw) * dist);
    const k = 1 - Math.exp(-dt * 6);
    this.camera.position.lerp(target, this.state === 'ready' ? 1 : k);
    if (this.shake > 0 && !this.reducedMotion) {
      this.camera.position.x += (Math.random() - 0.5) * this.shake;
      this.camera.position.y += (Math.random() - 0.5) * this.shake;
    }
    this.shake = Math.max(0, this.shake - dt * 1.5);
    this.camera.lookAt(p.x + Math.sin(yaw) * 5, p.y + 1, p.z + Math.cos(yaw) * 5);
  }

  private pushHud(): void {
    const active = [...this.active].map(([type, left]) => ({ type, left: Math.ceil(left) }));
    const h: HudData = {
      score: this.score, best: Math.max(this.best, this.score), coins: this.coins, distance: Math.floor(this.maxZ),
      level: levelAt(this.maxZ), world: WORLDS[worldIndexAt(this.maxZ)].name, lives: this.lives, maxLives: MAX_LIVES,
      power: this.slot, active, combo: this.combo, multiplier: this.multiplier,
    };
    const key = JSON.stringify(h);
    if (key === this.lastHud) return;
    this.lastHud = key;
    this.cb.onHud(h);
  }

  // ---------- test hooks ----------
  debug() {
    const info = this.renderer.info;
    return {
      state: this.state, seed: this.seed, z: this.player.z, y: this.player.y, score: this.score, lives: this.lives, coins: this.coins,
      chunks: this.chunks.length, firstChunk: this.chunks[0]?.chunk.index ?? -1,
      geometries: info.memory.geometries, textures: info.memory.textures, calls: info.render.calls, triangles: info.render.triangles,
      pool: this.view.stats(), fps: Math.round(this.fpsEma), quality: this.quality, pixelRatio: this.pixelRatio, world: WORLDS[this.worldIndex].name,
    };
  }
  setGod(on: boolean): void { this.god = on; }
  /** Moves Polly to the checkpoint `n` chunks ahead (testing only). */
  skipAhead(n: number): void {
    for (let i = 0; i < n; i++) {
      const target = this.chunks.find((c) => c.chunk.checkpoint.z > this.player.z + 1);
      if (!target) { this.ensureChunks(); continue; }
      const cp = target.chunk.checkpoint;
      this.player.x = cp.x; this.player.y = cp.y + 0.05; this.player.z = cp.z; this.player.vx = this.player.vy = this.player.vz = 0;
      this.maxZ = Math.max(this.maxZ, cp.z);
      this.checkpoint = { ...cp };
      this.ensureChunks();
    }
  }

  dispose(): void {
    this.loopStop();
    this.input.dispose();
    document.removeEventListener('visibilitychange', this.onVisibility);
    window.removeEventListener('resize', this.resize);
    this.canvas.removeEventListener('webglcontextlost', this.onLost);
    this.canvas.removeEventListener('webglcontextrestored', this.onRestored);
    for (const c of this.chunks) this.view.removeChunk(c.view);
    this.view.dispose();
    this.polly.dispose();
    this.sky.geometry.dispose(); this.skyMat.dispose();
    this.floor.geometry.dispose(); (this.floor.material as THREE.Material).dispose();
    this.ambient.geometry.dispose(); (this.ambient.material as THREE.Material).dispose();
    this.bursts.geometry.dispose(); (this.bursts.material as THREE.Material).dispose();
    this.renderer.dispose();
  }
}

export function powerName(t: PowerType): string {
  return { magnet: 'Coin magnet', shield: 'Shield', boots: 'Rocket boots', turbo: 'Turbo' }[t];
}

function ambientColor(id: string): string {
  return ({ forest: '#fff6b0', lava: '#ff8a3a', neon: '#9be8ff', arctic: '#ffffff', sky: '#ffffff', cosmic: '#e8e4ff', stadium: '#ffd0a0' } as Record<string, string>)[id] ?? '#ffffff';
}

function lerpAngle(a: number, b: number, t: number): number {
  let d = b - a;
  while (d > Math.PI) d -= Math.PI * 2;
  while (d < -Math.PI) d += Math.PI * 2;
  return a + d * t;
}
