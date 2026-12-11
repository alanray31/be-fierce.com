import * as THREE from 'three';

// Polly in 3D: a faceted (flat-shaded, low-poly) hairless cat with big eyes, an
// orange headband, red wristbands and a gold medal. Built from primitives so there are
// no model files to download. Animations are procedural: idle, run, jump, fall, land
// squash and a victory spin.

export type PollyAnim = 'idle' | 'run' | 'jump' | 'fall' | 'victory' | 'hurt';

export interface PollyModel {
  root: THREE.Group;
  setSkin(skin: number): void;
  update(dt: number, anim: PollyAnim, speed: number): void;
  squash(amount: number): void;
  dispose(): void;
}

export const SKINS = [
  { name: 'Classic', skin: '#f6c1aa', band: '#ff6a1a' },
  { name: 'Stadium', skin: '#f6c1aa', band: '#d32f3a' },
  { name: 'Silver', skin: '#d9dbe2', band: '#ff6a1a' },
  { name: 'Midnight', skin: '#7a6a8f', band: '#21e6ff' },
];

export function createPolly(): PollyModel {
  const disposables: { dispose(): void }[] = [];
  const mat = (color: string, opts: THREE.MeshStandardMaterialParameters = {}) => {
    const m = new THREE.MeshStandardMaterial({ color, flatShading: true, roughness: 0.65, metalness: 0.05, ...opts });
    disposables.push(m);
    return m;
  };
  const geo = <T extends THREE.BufferGeometry>(g: T) => { disposables.push(g); return g; };

  const skin = mat('#f6c1aa');
  const skinDark = mat('#e39b84');
  const band = mat('#ff6a1a', { emissive: '#ff6a1a', emissiveIntensity: 0.15 });
  const red = mat('#d32f3a');
  const eye = mat('#0f1420', { roughness: 0.25 });
  const white = mat('#ffffff', { emissive: '#ffffff', emissiveIntensity: 0.6 });
  const gold = mat('#f5b301', { metalness: 0.6, roughness: 0.3, emissive: '#7a5200', emissiveIntensity: 0.2 });
  const nose = mat('#b0574d');

  const root = new THREE.Group();
  const body = new THREE.Group();     // squash/stretch pivot at the feet
  root.add(body);

  // Torso
  const torso = new THREE.Mesh(geo(new THREE.IcosahedronGeometry(0.34, 0)), skin);
  torso.scale.set(1, 1.1, 0.9);
  torso.position.y = 0.5;
  body.add(torso);
  const belly = new THREE.Mesh(geo(new THREE.IcosahedronGeometry(0.22, 0)), skinDark);
  belly.position.set(0, 0.46, 0.16);
  belly.scale.set(1, 1.1, 0.6);
  body.add(belly);

  // Head
  const head = new THREE.Group();
  head.position.y = 0.98;
  body.add(head);
  const skull = new THREE.Mesh(geo(new THREE.IcosahedronGeometry(0.36, 1)), skin);
  skull.scale.set(1.12, 0.95, 1);
  head.add(skull);
  const earGeo = geo(new THREE.ConeGeometry(0.15, 0.42, 4));
  for (const s of [-1, 1]) {
    const ear = new THREE.Mesh(earGeo, skin);
    ear.position.set(0.22 * s, 0.34, -0.02);
    ear.rotation.set(-0.15, 0, -0.38 * s);
    head.add(ear);
    const inner = new THREE.Mesh(earGeo, nose);
    inner.scale.setScalar(0.55);
    inner.position.set(0.215 * s, 0.32, 0.04);
    inner.rotation.copy(ear.rotation);
    head.add(inner);
    // Eyes: big and dark with a bright catch-light
    const e = new THREE.Mesh(geo(new THREE.SphereGeometry(0.105, 10, 8)), eye);
    e.position.set(0.14 * s, 0.02, 0.29);
    e.scale.set(1, 1.2, 0.6);
    head.add(e);
    const glint = new THREE.Mesh(geo(new THREE.SphereGeometry(0.03, 6, 5)), white);
    glint.position.set(0.16 * s, 0.07, 0.35);
    head.add(glint);
  }
  const snout = new THREE.Mesh(geo(new THREE.TetrahedronGeometry(0.05, 0)), nose);
  snout.position.set(0, -0.08, 0.36);
  head.add(snout);
  const headband = new THREE.Mesh(geo(new THREE.TorusGeometry(0.37, 0.05, 4, 10)), band);
  headband.rotation.x = Math.PI / 2 - 0.25;
  headband.position.y = 0.16;
  headband.scale.set(1.1, 1, 1);
  head.add(headband);
  const tail1 = new THREE.Mesh(geo(new THREE.BoxGeometry(0.06, 0.06, 0.22)), band);
  tail1.position.set(0.22, 0.16, -0.38);
  tail1.rotation.set(0.3, 0.6, 0);
  head.add(tail1);

  // Medal
  const medal = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.07, 0.07, 0.025, 8)), gold);
  medal.rotation.x = Math.PI / 2;
  medal.position.set(0, 0.62, 0.31);
  body.add(medal);

  // Limbs
  const limbGeo = geo(new THREE.CapsuleGeometry(0.075, 0.24, 2, 6));
  const mkLimb = (x: number, y: number, isArm: boolean) => {
    const pivot = new THREE.Group();
    pivot.position.set(x, y, 0);
    const m = new THREE.Mesh(limbGeo, skin);
    m.position.y = -0.17;
    pivot.add(m);
    if (isArm) {
      const cuff = new THREE.Mesh(geo(new THREE.CylinderGeometry(0.085, 0.085, 0.07, 6)), red);
      cuff.position.y = -0.28;
      pivot.add(cuff);
    }
    body.add(pivot);
    return pivot;
  };
  const armL = mkLimb(0.34, 0.66, true), armR = mkLimb(-0.34, 0.66, true);
  const legL = mkLimb(0.15, 0.3, false), legR = mkLimb(-0.15, 0.3, false);

  // Tail
  const tail = new THREE.Group();
  tail.position.set(0, 0.36, -0.28);
  const tailMesh = new THREE.Mesh(geo(new THREE.CapsuleGeometry(0.045, 0.42, 2, 5)), skinDark);
  tailMesh.position.y = 0.2;
  tail.add(tailMesh);
  tail.rotation.x = -0.9;
  body.add(tail);

  root.traverse((o) => { if ((o as THREE.Mesh).isMesh) { o.castShadow = true; } });

  let t = 0;
  let squashV = 0;
  let squashY = 1;

  return {
    root,
    setSkin(i: number) {
      const s = SKINS[i % SKINS.length];
      skin.color.set(s.skin);
      skinDark.color.set(s.skin).multiplyScalar(0.85);
      band.color.set(s.band);
      band.emissive.set(s.band);
    },
    squash(amount: number) { squashV -= amount; },
    update(dt, anim, speed) {
      t += dt;
      const run = Math.min(1, speed / 7);
      let swing = 0, armUp = 0, bob = 0, lean = 0;
      switch (anim) {
        case 'run':
          swing = Math.sin(t * (9 + speed)) * 0.9 * run;
          bob = Math.abs(Math.sin(t * (9 + speed))) * 0.06 * run;
          lean = 0.12 * run;
          break;
        case 'jump': armUp = -2.4; swing = 0.4; lean = 0.05; break;
        case 'fall': armUp = -1.6; swing = Math.sin(t * 20) * 0.25; break;
        case 'victory': armUp = -2.8; root.rotation.y += dt * 6; bob = Math.abs(Math.sin(t * 8)) * 0.15; break;
        case 'hurt': swing = Math.sin(t * 40) * 0.4; lean = -0.3; break;
        default: bob = Math.sin(t * 2.4) * 0.02; swing = Math.sin(t * 1.2) * 0.08;
      }
      legL.rotation.x = swing; legR.rotation.x = -swing;
      armL.rotation.x = -swing * 0.8 + armUp * 0.5; armR.rotation.x = swing * 0.8 + armUp * 0.5;
      armL.rotation.z = armUp ? 0.3 : 0.1; armR.rotation.z = armUp ? -0.3 : -0.1;
      body.rotation.x = lean;
      head.rotation.z = anim === 'idle' ? Math.sin(t * 0.9) * 0.08 : 0;
      tail.rotation.z = Math.sin(t * 3) * 0.4;
      // Spring for squash and stretch on landing
      squashV += (1 - squashY) * 180 * dt;
      squashV *= Math.exp(-14 * dt);
      squashY += squashV * dt;
      const sy = Math.min(1.25, Math.max(0.7, squashY));
      body.scale.set(1 / Math.sqrt(sy), sy, 1 / Math.sqrt(sy));
      body.position.y = bob;
    },
    dispose() { disposables.forEach((d) => d.dispose()); },
  };
}
