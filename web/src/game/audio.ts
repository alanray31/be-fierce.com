// Original sound effects, synthesised with the Web Audio API (no audio files, nothing
// licensed). The context starts on the first user gesture, as browsers require.

type Sfx = 'jump' | 'coin' | 'stomp' | 'hurt' | 'power' | 'land' | 'world' | 'over' | 'click' | 'checkpoint';

export class GameAudio {
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private enabled = true;
  private volume = 0.6;

  configure(enabled: boolean, volume: number): void {
    this.enabled = enabled;
    this.volume = volume;
    if (this.master) this.master.gain.value = enabled ? volume * 0.5 : 0;
  }

  unlock(): void {
    if (this.ctx) { if (this.ctx.state === 'suspended') void this.ctx.resume(); return; }
    const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AC) return;
    try {
      this.ctx = new AC();
      this.master = this.ctx.createGain();
      this.master.gain.value = this.enabled ? this.volume * 0.5 : 0;
      this.master.connect(this.ctx.destination);
    } catch { this.ctx = null; }
  }

  suspend(): void { void this.ctx?.suspend(); }
  resume(): void { if (this.ctx?.state === 'suspended') void this.ctx.resume(); }

  private tone(freq: number, dur: number, type: OscillatorType, gain: number, slideTo?: number, delay = 0): void {
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master || !this.enabled) return;
    const t0 = ctx.currentTime + delay;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = type;
    o.frequency.setValueAtTime(freq, t0);
    if (slideTo) o.frequency.exponentialRampToValueAtTime(slideTo, t0 + dur);
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(gain, t0 + 0.012);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g).connect(master);
    o.start(t0);
    o.stop(t0 + dur + 0.02);
  }

  private noise(dur: number, gain: number, freq = 800): void {
    const ctx = this.ctx, master = this.master;
    if (!ctx || !master || !this.enabled) return;
    const len = Math.floor(ctx.sampleRate * dur);
    const buf = ctx.createBuffer(1, len, ctx.sampleRate);
    const data = buf.getChannelData(0);
    for (let i = 0; i < len; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / len);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    const f = ctx.createBiquadFilter();
    f.type = 'lowpass'; f.frequency.value = freq;
    const g = ctx.createGain(); g.gain.value = gain;
    src.connect(f).connect(g).connect(master);
    src.start();
  }

  play(s: Sfx): void {
    switch (s) {
      case 'jump': this.tone(330, 0.16, 'square', 0.12, 660); break;
      case 'coin': this.tone(988, 0.07, 'square', 0.1); this.tone(1319, 0.14, 'square', 0.1, undefined, 0.06); break;
      case 'stomp': this.tone(220, 0.12, 'triangle', 0.3, 80); this.noise(0.08, 0.25, 1200); break;
      case 'hurt': this.tone(300, 0.3, 'sawtooth', 0.18, 90); break;
      case 'power': [523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.12, 'triangle', 0.16, undefined, i * 0.06)); break;
      case 'land': this.noise(0.06, 0.12, 400); break;
      case 'checkpoint': this.tone(660, 0.1, 'triangle', 0.15); this.tone(880, 0.18, 'triangle', 0.15, undefined, 0.09); break;
      case 'world': [392, 523, 659, 784, 1047].forEach((f, i) => this.tone(f, 0.22, 'triangle', 0.14, undefined, i * 0.09)); break;
      case 'over': [392, 330, 262, 196].forEach((f, i) => this.tone(f, 0.28, 'triangle', 0.16, undefined, i * 0.16)); break;
      case 'click': this.tone(700, 0.04, 'square', 0.06); break;
    }
  }
}
