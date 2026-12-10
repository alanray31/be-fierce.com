// Keyboard, touch and mouse input for Fierce Polly. Keys and gestures are only captured
// while the game is active, so the page scrolls and navigates normally otherwise.

export interface Frame {
  x: number;          // -1 left .. 1 right (screen space)
  y: number;          // -1 back .. 1 forward
  jumpPressed: boolean;
  jumpHeld: boolean;
  sprint: boolean;
  powerPressed: boolean;
  pausePressed: boolean;
  restartPressed: boolean;
  camYaw: number;     // radians to add this frame
}

const KEYS = {
  forward: ['KeyW', 'ArrowUp'],
  back: ['KeyS', 'ArrowDown'],
  left: ['KeyA', 'ArrowLeft'],
  right: ['KeyD', 'ArrowRight'],
  jump: ['Space'],
  sprint: ['ShiftLeft', 'ShiftRight'],
  power: ['KeyE'],
  pause: ['Escape', 'KeyP'],
  restart: ['KeyR'],
};
const GAME_KEYS = new Set(Object.values(KEYS).flat());

export class Input {
  active = false;
  invertCamera = false;
  private down = new Set<string>();
  private pressed = new Set<string>();
  private touch = { x: 0, y: 0, jump: false, jumpEdge: false, sprint: false, powerEdge: false, pauseEdge: false };
  private stickId = -1;
  private stickOrigin = { x: 0, y: 0 };
  private camDrag = { id: -1, lastX: 0, yaw: 0 };
  private cleanup: (() => void)[] = [];

  constructor(surface: HTMLElement, controls: HTMLElement | null) {
    const on = <K extends keyof WindowEventMap>(t: EventTarget, type: K | string, fn: (e: never) => void, opts?: AddEventListenerOptions) => {
      t.addEventListener(type, fn as EventListener, opts);
      this.cleanup.push(() => t.removeEventListener(type, fn as EventListener, opts));
    };

    on(window, 'keydown', (e: KeyboardEvent) => {
      if (!this.active && !KEYS.pause.includes(e.code)) return;
      if (!GAME_KEYS.has(e.code)) return;
      const target = e.target as HTMLElement | null;
      if (target && ['INPUT', 'SELECT', 'TEXTAREA'].includes(target.tagName)) return;
      if (this.active) e.preventDefault();
      if (!e.repeat) this.pressed.add(e.code);
      this.down.add(e.code);
    });
    on(window, 'keyup', (e: KeyboardEvent) => { this.down.delete(e.code); });
    on(window, 'blur', () => { this.down.clear(); this.resetTouch(); });

    // Mouse drag on the game surface turns the camera.
    on(surface, 'pointerdown', (e: PointerEvent) => {
      if (!this.active || e.pointerType === 'touch') return;
      this.camDrag.id = e.pointerId; this.camDrag.lastX = e.clientX;
      surface.setPointerCapture?.(e.pointerId);
    });
    on(surface, 'pointermove', (e: PointerEvent) => {
      if (e.pointerId !== this.camDrag.id) return;
      this.camDrag.yaw += ((e.clientX - this.camDrag.lastX) / 300) * (this.invertCamera ? -1 : 1);
      this.camDrag.lastX = e.clientX;
    });
    const endDrag = (e: PointerEvent) => { if (e.pointerId === this.camDrag.id) this.camDrag.id = -1; };
    on(surface, 'pointerup', endDrag);
    on(surface, 'pointercancel', endDrag);

    if (controls) this.bindTouch(controls, on);
  }

  private bindTouch(root: HTMLElement, on: (t: EventTarget, type: string, fn: (e: never) => void, opts?: AddEventListenerOptions) => void): void {
    const zone = root.querySelector<HTMLElement>('[data-stick-zone]');
    const knob = root.querySelector<HTMLElement>('[data-stick-knob]');
    const base = root.querySelector<HTMLElement>('[data-stick-base]');
    const RADIUS = 56;
    if (zone && knob && base) {
      on(zone, 'pointerdown', (e: PointerEvent) => {
        if (this.stickId !== -1) return;
        e.preventDefault();
        this.stickId = e.pointerId;
        zone.setPointerCapture?.(e.pointerId);
        const r = zone.getBoundingClientRect();
        this.stickOrigin = { x: e.clientX, y: e.clientY };
        base.style.transform = `translate(${e.clientX - r.left - 70}px, ${e.clientY - r.top - 70}px)`;
        base.classList.add('on');
        knob.style.transform = 'translate(0,0)';
      });
      on(zone, 'pointermove', (e: PointerEvent) => {
        if (e.pointerId !== this.stickId) return;
        e.preventDefault();
        let dx = e.clientX - this.stickOrigin.x, dy = e.clientY - this.stickOrigin.y;
        const d = Math.hypot(dx, dy);
        if (d > RADIUS) { dx = (dx / d) * RADIUS; dy = (dy / d) * RADIUS; }
        knob.style.transform = `translate(${dx}px, ${dy}px)`;
        const dead = 0.15;
        const nx = dx / RADIUS, ny = -dy / RADIUS;
        const mag = Math.hypot(nx, ny);
        const k = mag < dead ? 0 : (mag - dead) / (1 - dead) / (mag || 1);
        this.touch.x = nx * k; this.touch.y = ny * k;
      });
      const end = (e: PointerEvent) => {
        if (e.pointerId !== this.stickId) return;
        this.stickId = -1; this.touch.x = 0; this.touch.y = 0;
        knob.style.transform = 'translate(0,0)'; base.classList.remove('on');
      };
      on(zone, 'pointerup', end);
      on(zone, 'pointercancel', end);
    }
    const btn = (sel: string, downFn: () => void, upFn?: () => void) => {
      const el = root.querySelector<HTMLElement>(sel);
      if (!el) return;
      on(el, 'pointerdown', (e: PointerEvent) => { e.preventDefault(); el.setPointerCapture?.(e.pointerId); el.classList.add('down'); downFn(); });
      const up = () => { el.classList.remove('down'); upFn?.(); };
      on(el, 'pointerup', up); on(el, 'pointercancel', up); on(el, 'lostpointercapture', up);
      on(el, 'contextmenu', (e: Event) => e.preventDefault());
    };
    btn('[data-btn="jump"]', () => { this.touch.jump = true; this.touch.jumpEdge = true; }, () => { this.touch.jump = false; });
    btn('[data-btn="sprint"]', () => { this.touch.sprint = true; }, () => { this.touch.sprint = false; });
    btn('[data-btn="power"]', () => { this.touch.powerEdge = true; });
  }

  private resetTouch(): void { this.touch = { x: 0, y: 0, jump: false, jumpEdge: false, sprint: false, powerEdge: false, pauseEdge: false }; }

  requestPause(): void { this.touch.pauseEdge = true; }

  private any(list: string[], set: Set<string>) { return list.some((k) => set.has(k)); }

  /** Reads and clears this frame's input. */
  read(): Frame {
    const kx = (this.any(KEYS.right, this.down) ? 1 : 0) - (this.any(KEYS.left, this.down) ? 1 : 0);
    const ky = (this.any(KEYS.forward, this.down) ? 1 : 0) - (this.any(KEYS.back, this.down) ? 1 : 0);
    const f: Frame = {
      x: Math.max(-1, Math.min(1, kx + this.touch.x)),
      y: Math.max(-1, Math.min(1, ky + this.touch.y)),
      jumpPressed: this.any(KEYS.jump, this.pressed) || this.touch.jumpEdge,
      jumpHeld: this.any(KEYS.jump, this.down) || this.touch.jump,
      sprint: this.any(KEYS.sprint, this.down) || this.touch.sprint,
      powerPressed: this.any(KEYS.power, this.pressed) || this.touch.powerEdge,
      pausePressed: this.any(KEYS.pause, this.pressed) || this.touch.pauseEdge,
      restartPressed: this.any(KEYS.restart, this.pressed),
      camYaw: this.camDrag.yaw,
    };
    this.pressed.clear();
    this.touch.jumpEdge = false; this.touch.powerEdge = false; this.touch.pauseEdge = false;
    this.camDrag.yaw = 0;
    return f;
  }

  clear(): void { this.down.clear(); this.pressed.clear(); this.resetTouch(); }

  dispose(): void { this.cleanup.forEach((c) => c()); this.cleanup = []; }
}
