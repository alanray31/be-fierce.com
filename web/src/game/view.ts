import * as THREE from 'three';
import type { Chunk, Decor, Enemy, Hazard, Platform, PowerType, PowerUp } from './generator';
import { WORLDS } from './worlds';

// Turns generated chunks into Three.js objects. Everything is pooled: geometries are
// shared, meshes are borrowed from pools and returned when a chunk scrolls away, so a
// long run reuses the same objects instead of allocating new ones.

class Pool<T extends THREE.Object3D> {
  private free: T[] = [];
  created = 0;
  constructor(private make: () => T) {}
  get(): T { const o = this.free.pop() ?? (this.created++, this.make()); o.visible = true; return o; }
  put(o: T): void { o.visible = false; o.parent?.remove(o); this.free.push(o); }
  get size() { return this.free.length; }
}

export interface EnemyView { data: Enemy; obj: THREE.Object3D; alive: boolean; t: number; squash: number; }
export interface ChunkView {
  chunk: Chunk;
  platformMeshes: Map<number, THREE.Object3D>;
  coins: Map<number, THREE.Object3D>;
  enemies: EnemyView[];
  powerups: Map<number, THREE.Object3D>;
  flag: THREE.Object3D | null;
  borrowed: { pool: Pool<THREE.Object3D>; obj: THREE.Object3D }[];
}

export const POWER_COLORS: Record<PowerType, string> = { magnet: '#ff3b5c', shield: '#4fc3ff', boots: '#b8ff3a', turbo: '#ffb020' };

export class WorldView {
  readonly scene: THREE.Scene;
  readonly group = new THREE.Group();
  private disposables: { dispose(): void }[] = [];
  private unitBox: THREE.BoxGeometry;
  private platformPool: Pool<THREE.Object3D>;
  private coinPool: Pool<THREE.Object3D>;
  private flagPool: Pool<THREE.Object3D>;
  private spikePool: Pool<THREE.Object3D>;
  private enemyPools = new Map<string, Pool<THREE.Object3D>>();
  private powerPools = new Map<PowerType, Pool<THREE.Object3D>>();
  private decorPools = new Map<string, Pool<THREE.Object3D>>();
  private worldMats: { top: THREE.MeshStandardMaterial; side: THREE.MeshStandardMaterial; mover: THREE.MeshStandardMaterial; hazard: THREE.MeshStandardMaterial; decor: THREE.MeshStandardMaterial; glow: THREE.MeshStandardMaterial }[] = [];
  private coinMat: THREE.MeshStandardMaterial;
  shadows = true;

  constructor(scene: THREE.Scene) {
    this.scene = scene;
    scene.add(this.group);
    this.unitBox = this.keep(new THREE.BoxGeometry(1, 1, 1));
    for (const w of WORLDS) {
      this.worldMats.push({
        top: this.keep(new THREE.MeshStandardMaterial({ color: w.ground, flatShading: true, roughness: 0.85 })),
        side: this.keep(new THREE.MeshStandardMaterial({ color: w.side, flatShading: true, roughness: 0.9 })),
        mover: this.keep(new THREE.MeshStandardMaterial({ color: w.accent, emissive: w.accent, emissiveIntensity: 0.35, flatShading: true, roughness: 0.5 })),
        hazard: this.keep(new THREE.MeshStandardMaterial({ color: w.hazard, emissive: w.hazard, emissiveIntensity: 0.25, flatShading: true, roughness: 0.4, metalness: 0.3 })),
        decor: this.keep(new THREE.MeshStandardMaterial({ color: w.side, flatShading: true, roughness: 0.9 })),
        glow: this.keep(new THREE.MeshStandardMaterial({ color: w.accent, emissive: w.accent, emissiveIntensity: 0.9, flatShading: true })),
      });
    }
    this.coinMat = this.keep(new THREE.MeshStandardMaterial({ color: '#ffc928', emissive: '#a86b00', emissiveIntensity: 0.45, metalness: 0.7, roughness: 0.25, flatShading: true }));

    const top = this.unitBox;
    this.platformPool = new Pool(() => {
      const g = new THREE.Group();
      const side = new THREE.Mesh(top, this.worldMats[0].side);
      const cap = new THREE.Mesh(top, this.worldMats[0].top);
      cap.name = 'cap'; side.name = 'side';
      side.receiveShadow = true; cap.receiveShadow = true; cap.castShadow = true;
      g.add(side, cap);
      return g;
    });
    const coinGeo = this.keep(new THREE.CylinderGeometry(0.32, 0.32, 0.08, 10));
    coinGeo.rotateX(Math.PI / 2);
    this.coinPool = new Pool(() => { const m = new THREE.Mesh(coinGeo, this.coinMat); m.castShadow = true; return m; });

    const poleGeo = this.keep(new THREE.CylinderGeometry(0.06, 0.06, 2.6, 6));
    const flagGeo = this.keep(new THREE.BufferGeometry());
    flagGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1.1, -0.35, 0, 0, -0.7, 0], 3));
    flagGeo.computeVertexNormals();
    const poleMat = this.keep(new THREE.MeshStandardMaterial({ color: '#c9ccd3', metalness: 0.6, roughness: 0.3 }));
    const flagMat = this.keep(new THREE.MeshStandardMaterial({ color: '#ff6a1a', emissive: '#ff6a1a', emissiveIntensity: 0.4, side: THREE.DoubleSide }));
    this.flagPool = new Pool(() => {
      const g = new THREE.Group();
      const pole = new THREE.Mesh(poleGeo, poleMat); pole.position.y = 1.3;
      const flag = new THREE.Mesh(flagGeo, flagMat); flag.position.set(0.05, 2.55, 0); flag.name = 'flag';
      g.add(pole, flag);
      return g;
    });

    // Spike tile: a 3x3 grid of cones on a 1x1 footprint, scaled to each hazard's size.
    const cone = new THREE.ConeGeometry(0.16, 1, 4);
    const tile: THREE.BufferGeometry[] = [];
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) { const c = cone.clone(); c.translate(-0.33 + i * 0.33, 0, -0.33 + j * 0.33); tile.push(c); }
    const spikeGeo = this.keep(mergeGeometries(tile));
    cone.dispose(); tile.forEach((t) => t.dispose());
    this.spikePool = new Pool(() => { const m = new THREE.Mesh(spikeGeo, this.worldMats[0].hazard); m.castShadow = true; return m; });
  }

  private keep<T extends { dispose(): void }>(d: T): T { this.disposables.push(d); return d; }

  // ---------- builders ----------
  private enemyPool(kind: Enemy['kind'], worldIndex: number): Pool<THREE.Object3D> {
    const key = kind;
    let pool = this.enemyPools.get(key);
    if (pool) return pool;
    const w = WORLDS[worldIndex];
    const body = this.keep(new THREE.MeshStandardMaterial({ color: w.hazard, flatShading: true, roughness: 0.5, emissive: w.hazard, emissiveIntensity: 0.15 }));
    const spikeM = this.keep(new THREE.MeshStandardMaterial({ color: '#f4f4f6', flatShading: true }));
    const eyeM = this.keep(new THREE.MeshStandardMaterial({ color: '#ffffff', emissive: '#ffffff', emissiveIntensity: 0.4 }));
    const pupilM = this.keep(new THREE.MeshStandardMaterial({ color: '#111' }));
    const bodyGeo = this.keep(kind === 'drone' || kind === 'orbiter' ? new THREE.OctahedronGeometry(0.45, 0) : new THREE.DodecahedronGeometry(0.45, 0));
    const spikeGeo = this.keep(new THREE.ConeGeometry(0.1, 0.32, 4));
    const eyeGeo = this.keep(new THREE.SphereGeometry(0.11, 8, 6));
    const pupilGeo = this.keep(new THREE.SphereGeometry(0.05, 6, 5));
    pool = new Pool(() => {
      const g = new THREE.Group();
      const inner = new THREE.Group(); inner.name = 'inner';
      const b = new THREE.Mesh(bodyGeo, body); b.castShadow = true;
      inner.add(b);
      const n = kind === 'grumbler' || kind === 'frostling' || kind === 'blitzer' ? 6 : 3;
      for (let i = 0; i < n; i++) {
        const s = new THREE.Mesh(spikeGeo, spikeM);
        const a = (i / n) * Math.PI * 2;
        s.position.set(Math.cos(a) * 0.42, 0.18, Math.sin(a) * 0.42);
        s.lookAt(Math.cos(a) * 2, 0.5, Math.sin(a) * 2); s.rotateX(Math.PI / 2);
        inner.add(s);
      }
      for (const sx of [-1, 1]) {
        const e = new THREE.Mesh(eyeGeo, eyeM); e.position.set(0.16 * sx, 0.12, -0.36); inner.add(e);
        const p = new THREE.Mesh(pupilGeo, pupilM); p.position.set(0.16 * sx, 0.12, -0.46); inner.add(p);
      }
      inner.position.y = 0.45;
      g.add(inner);
      return g;
    });
    this.enemyPools.set(key, pool);
    return pool;
  }

  private powerPool(type: PowerType): Pool<THREE.Object3D> {
    let pool = this.powerPools.get(type);
    if (pool) return pool;
    const col = POWER_COLORS[type];
    const m = this.keep(new THREE.MeshStandardMaterial({ color: col, emissive: col, emissiveIntensity: 0.6, flatShading: true, metalness: 0.3, roughness: 0.3 }));
    const ringM = this.keep(new THREE.MeshBasicMaterial({ color: col, transparent: true, opacity: 0.45 }));
    const core = this.keep(new THREE.IcosahedronGeometry(0.34, 0));
    const ring = this.keep(new THREE.TorusGeometry(0.55, 0.04, 4, 20));
    pool = new Pool(() => {
      const g = new THREE.Group();
      g.add(new THREE.Mesh(core, m));
      const r = new THREE.Mesh(ring, ringM); r.name = 'ring'; g.add(r);
      return g;
    });
    this.powerPools.set(type, pool);
    return pool;
  }

  private decorPool(kind: Decor['kind'], worldIndex: number): Pool<THREE.Object3D> {
    const key = `${kind}`;
    let pool = this.decorPools.get(key);
    if (pool) return pool;
    const mats = this.worldMats[worldIndex];
    const leaf = this.keep(new THREE.MeshStandardMaterial({ color: '#3fae4a', flatShading: true }));
    const white = this.keep(new THREE.MeshStandardMaterial({ color: '#ffffff', flatShading: true, roughness: 1, transparent: true, opacity: 0.92 }));
    let make: () => THREE.Object3D;
    switch (kind) {
      case 'trees': {
        const trunk = this.keep(new THREE.CylinderGeometry(0.4, 0.6, 6, 5));
        const crown = this.keep(new THREE.ConeGeometry(3, 7, 6));
        make = () => { const g = new THREE.Group(); const t = new THREE.Mesh(trunk, mats.side); t.position.y = 3; const c = new THREE.Mesh(crown, leaf); c.position.y = 8; g.add(t, c); return g; };
        break;
      }
      case 'rocks': {
        const rock = this.keep(new THREE.DodecahedronGeometry(3, 0));
        const vent = this.keep(new THREE.ConeGeometry(0.8, 2, 5));
        make = () => { const g = new THREE.Group(); g.add(new THREE.Mesh(rock, mats.side)); const v = new THREE.Mesh(vent, mats.glow); v.position.y = 2.8; g.add(v); return g; };
        break;
      }
      case 'towers': {
        const tower = this.keep(new THREE.BoxGeometry(4, 30, 4));
        const strip = this.keep(new THREE.BoxGeometry(4.1, 0.25, 4.1));
        make = () => { const g = new THREE.Group(); const t = new THREE.Mesh(tower, mats.side); t.position.y = 10; g.add(t); for (let i = 0; i < 6; i++) { const s = new THREE.Mesh(strip, mats.glow); s.position.y = i * 4 + 2; g.add(s); } return g; };
        break;
      }
      case 'icicles': {
        const ice = this.keep(new THREE.ConeGeometry(1.4, 9, 5));
        make = () => { const g = new THREE.Group(); for (let i = 0; i < 3; i++) { const c = new THREE.Mesh(ice, mats.side); c.position.set(i * 1.8 - 1.8, 3 + i, 0); c.scale.y = 0.6 + i * 0.3; g.add(c); } return g; };
        break;
      }
      case 'clouds': {
        const puff = this.keep(new THREE.IcosahedronGeometry(2.4, 1));
        make = () => { const g = new THREE.Group(); for (let i = 0; i < 4; i++) { const c = new THREE.Mesh(puff, white); c.position.set(i * 2.6 - 4, Math.sin(i) * 0.6, (i % 2) * 1.2); c.scale.setScalar(0.8 + (i % 3) * 0.25); g.add(c); } return g; };
        break;
      }
      case 'stars': {
        const planet = this.keep(new THREE.IcosahedronGeometry(3, 1));
        const ring = this.keep(new THREE.TorusGeometry(5, 0.25, 3, 24));
        make = () => { const g = new THREE.Group(); g.add(new THREE.Mesh(planet, mats.top)); const r = new THREE.Mesh(ring, mats.glow); r.rotation.x = 1.2; g.add(r); return g; };
        break;
      }
      default: {
        // 'stands': stepped stadium seating with a light rig
        const step = this.keep(new THREE.BoxGeometry(14, 2, 3));
        const lamp = this.keep(new THREE.BoxGeometry(3, 1, 0.6));
        make = () => { const g = new THREE.Group(); for (let i = 0; i < 5; i++) { const s = new THREE.Mesh(step, i % 2 ? mats.side : mats.decor); s.position.set(0, i * 2, i * 3); g.add(s); } const l = new THREE.Mesh(lamp, mats.glow); l.position.set(0, 14, 14); g.add(l); return g; };
      }
    }
    pool = new Pool(make);
    this.decorPools.set(key, pool);
    return pool;
  }

  // ---------- chunks ----------
  addChunk(chunk: Chunk, collected: Set<number>): ChunkView {
    const mats = this.worldMats[chunk.worldIndex];
    const view: ChunkView = { chunk, platformMeshes: new Map(), coins: new Map(), enemies: [], powerups: new Map(), flag: null, borrowed: [] };
    const borrow = <T extends THREE.Object3D>(pool: Pool<T>): T => { const o = pool.get(); view.borrowed.push({ pool: pool as unknown as Pool<THREE.Object3D>, obj: o }); this.group.add(o); return o; };

    for (const p of chunk.platforms) {
      const g = borrow(this.platformPool);
      this.stylePlatform(g, p, mats);
      view.platformMeshes.set(p.id, g);
      if (p.checkpoint && chunk.index > 0) {
        const f = borrow(this.flagPool);
        f.position.set(p.base.x - p.w / 2 + 0.6, p.base.y + p.h / 2, p.base.z - p.d / 2 + 1.5);
        view.flag = f;
      }
    }
    for (const h of chunk.hazards) this.placeSpikes(borrow(this.spikePool) as THREE.Mesh, h, mats.hazard);
    for (const c of chunk.coins) {
      if (collected.has(c.id)) continue;
      const m = borrow(this.coinPool);
      m.position.set(c.x, c.y, c.z);
      view.coins.set(c.id, m);
    }
    for (const e of chunk.enemies) {
      const o = borrow(this.enemyPool(e.kind, chunk.worldIndex));
      o.position.set(e.x, e.y, e.z);
      o.scale.setScalar(1);
      view.enemies.push({ data: e, obj: o, alive: true, t: Math.random() * 10, squash: 0 });
    }
    for (const pu of chunk.powerups) {
      if (collected.has(pu.id)) continue;
      const o = borrow(this.powerPool(pu.type));
      o.position.set(pu.x, pu.y, pu.z);
      view.powerups.set(pu.id, o);
    }
    for (const d of chunk.decor) {
      const o = borrow(this.decorPool(d.kind, chunk.worldIndex));
      o.position.set(d.x, d.y, d.z);
      o.rotation.set(0, d.r, 0);
      o.scale.setScalar(d.s);
      o.traverse((m) => { if ((m as THREE.Mesh).isMesh) { (m as THREE.Mesh).castShadow = false; } });
    }
    return view;
  }

  private stylePlatform(g: THREE.Object3D, p: Platform, mats: WorldView['worldMats'][number]): void {
    const side = g.getObjectByName('side') as THREE.Mesh;
    const cap = g.getObjectByName('cap') as THREE.Mesh;
    side.material = p.motion ? mats.mover : mats.side;
    cap.material = p.motion ? mats.mover : mats.top;
    const capH = Math.min(0.35, p.h * 0.35);
    side.scale.set(p.w, p.h - capH, p.d);
    side.position.set(0, -capH / 2, 0);
    cap.scale.set(p.w + 0.08, capH, p.d + 0.08);
    cap.position.set(0, p.h / 2 - capH / 2, 0);
    g.position.set(p.x, p.y, p.z);
    cap.castShadow = this.shadows;
  }

  private placeSpikes(m: THREE.Mesh, h: Hazard, mat: THREE.Material): void {
    m.material = mat;
    m.position.set(h.x, h.y, h.z);
    m.scale.set(h.w, h.h, h.d);
  }

  removeChunk(view: ChunkView): void {
    for (const b of view.borrowed) b.pool.put(b.obj);
    view.borrowed.length = 0;
    view.platformMeshes.clear(); view.coins.clear(); view.powerups.clear(); view.enemies.length = 0;
  }

  /** Number of live pooled objects, for leak checks. */
  stats(): { created: number; free: number } {
    let created = this.platformPool.created + this.coinPool.created + this.flagPool.created + this.spikePool.created;
    let free = this.platformPool.size + this.coinPool.size + this.flagPool.size + this.spikePool.size;
    for (const p of [...this.enemyPools.values(), ...this.powerPools.values(), ...this.decorPools.values()]) { created += p.created; free += p.size; }
    return { created, free };
  }

  setShadows(on: boolean): void {
    this.shadows = on;
    this.group.traverse((o) => { if (o.name === 'cap') o.castShadow = on; });
  }

  dispose(): void {
    this.scene.remove(this.group);
    this.disposables.forEach((d) => d.dispose());
    this.disposables = [];
  }
}

export type { PowerUp };

/** Minimal geometry merge (positions and normals) to avoid pulling in addons. */
function mergeGeometries(list: THREE.BufferGeometry[]): THREE.BufferGeometry {
  const pos: number[] = [], nor: number[] = [];
  for (const g0 of list) {
    const g = g0.index ? g0.toNonIndexed() : g0;
    g.computeVertexNormals();
    pos.push(...(g.getAttribute('position').array as Float32Array));
    nor.push(...(g.getAttribute('normal').array as Float32Array));
    if (g !== g0) g.dispose();
  }
  const out = new THREE.BufferGeometry();
  out.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  out.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
  out.translate(0, 0, 0);
  return out;
}
