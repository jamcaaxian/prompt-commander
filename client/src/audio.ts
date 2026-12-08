// 音效和背景音乐：全部用 WebAudio 现场合成，不用外部素材。

const PREF = "pc.audio";

interface AudioPrefs {
  sfx: boolean;
  bgm: boolean;
  volume: number;
}

class Sound {
  prefs: AudioPrefs;
  private ctx: AudioContext | null = null;
  private master: GainNode | null = null;
  private sfxBus: GainNode | null = null;
  private bgmBus: GainNode | null = null;
  private noise: AudioBuffer | null = null;
  private bgmTimer = 0;
  private bgmStep = 0;
  private bgmNext = 0;
  private bgmMode: "menu" | "battle" = "menu";
  private lastPlay = new Map<string, number>();

  constructor() {
    let p: Partial<AudioPrefs> = {};
    try {
      p = JSON.parse(localStorage.getItem(PREF) ?? "{}");
    } catch {
      /* 默认 */
    }
    this.prefs = { sfx: p.sfx ?? true, bgm: p.bgm ?? true, volume: p.volume ?? 0.7 };
  }

  /** 浏览器要求用户点过页面才能出声：在第一次点击时调用 */
  unlock(): void {
    if (this.ctx) {
      if (this.ctx.state === "suspended") void this.ctx.resume();
      return;
    }
    const ctx = new AudioContext();
    this.ctx = ctx;
    this.master = ctx.createGain();
    this.master.gain.value = this.prefs.volume;
    this.master.connect(ctx.destination);
    this.sfxBus = ctx.createGain();
    this.sfxBus.gain.value = this.prefs.sfx ? 0.55 : 0;
    this.sfxBus.connect(this.master);
    this.bgmBus = ctx.createGain();
    this.bgmBus.gain.value = this.prefs.bgm ? 0.22 : 0;
    this.bgmBus.connect(this.master);
    const len = ctx.sampleRate;
    this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noise.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    this.startBgm();
  }

  save(): void {
    localStorage.setItem(PREF, JSON.stringify(this.prefs));
    if (this.master) this.master.gain.value = this.prefs.volume;
    if (this.sfxBus) this.sfxBus.gain.value = this.prefs.sfx ? 0.55 : 0;
    if (this.bgmBus) this.bgmBus.gain.value = this.prefs.bgm ? 0.22 : 0;
  }

  setBgmMode(mode: "menu" | "battle"): void {
    this.bgmMode = mode;
  }

  // ---------------- 合成小零件 ----------------

  private tone(freq: number, dur: number, opts: { type?: OscillatorType; vol?: number; slide?: number; at?: number; bus?: GainNode | null; attack?: number } = {}): void {
    const ctx = this.ctx;
    if (!ctx) return;
    const t = opts.at ?? ctx.currentTime;
    const o = ctx.createOscillator();
    const g = ctx.createGain();
    o.type = opts.type ?? "sine";
    o.frequency.setValueAtTime(freq, t);
    if (opts.slide) o.frequency.exponentialRampToValueAtTime(Math.max(30, freq * opts.slide), t + dur);
    const vol = opts.vol ?? 0.3;
    const atk = opts.attack ?? 0.005;
    g.gain.setValueAtTime(0.0001, t);
    g.gain.exponentialRampToValueAtTime(vol, t + atk);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    o.connect(g).connect(opts.bus ?? this.sfxBus!);
    o.start(t);
    o.stop(t + dur + 0.02);
  }

  private hiss(dur: number, opts: { vol?: number; freq?: number; q?: number; at?: number; sweep?: number } = {}): void {
    const ctx = this.ctx;
    if (!ctx || !this.noise) return;
    const t = opts.at ?? ctx.currentTime;
    const src = ctx.createBufferSource();
    src.buffer = this.noise;
    const f = ctx.createBiquadFilter();
    f.type = "bandpass";
    f.frequency.setValueAtTime(opts.freq ?? 1200, t);
    if (opts.sweep) f.frequency.exponentialRampToValueAtTime(opts.sweep, t + dur);
    f.Q.value = opts.q ?? 0.8;
    const g = ctx.createGain();
    g.gain.setValueAtTime(opts.vol ?? 0.3, t);
    g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
    src.connect(f).connect(g).connect(this.sfxBus!);
    src.start(t, Math.random() * 0.5);
    src.stop(t + dur + 0.02);
  }

  /** 播放音效；vol 按离镜头的距离衰减 */
  play(name: string, vol = 1): void {
    if (!this.ctx || !this.prefs.sfx || vol <= 0.02) return;
    const now = this.ctx.currentTime;
    const gap = name.startsWith("shoot") ? 0.05 : 0.03;
    if (now - (this.lastPlay.get(name) ?? 0) < gap) return;
    this.lastPlay.set(name, now);
    const v = Math.min(1, vol);
    switch (name) {
      case "shoot":
        this.tone(660, 0.08, { type: "triangle", vol: 0.12 * v, slide: 0.5 });
        break;
      case "shoot_heavy":
        this.tone(220, 0.18, { type: "triangle", vol: 0.2 * v, slide: 0.4 });
        this.hiss(0.08, { vol: 0.08 * v, freq: 900 });
        break;
      case "shoot_laser":
        this.tone(1200, 0.1, { type: "sawtooth", vol: 0.04 * v, slide: 1.3 });
        break;
      case "hit":
        this.tone(320, 0.07, { type: "square", vol: 0.06 * v, slide: 0.6 });
        break;
      case "explosion":
        this.hiss(0.45, { vol: 0.35 * v, freq: 700, sweep: 120, q: 0.5 });
        this.tone(90, 0.35, { type: "sine", vol: 0.3 * v, slide: 0.5 });
        break;
      case "death":
        this.tone(520, 0.5, { type: "triangle", vol: 0.2 * v, slide: 0.3 });
        this.hiss(0.3, { vol: 0.15 * v, freq: 500, sweep: 200 });
        break;
      case "pickup":
        [0, 0.07, 0.14].forEach((d, i) => this.tone([660, 880, 1320][i], 0.12, { type: "sine", vol: 0.15 * v, at: now + d }));
        break;
      case "crate":
        this.hiss(0.15, { vol: 0.2 * v, freq: 1600, sweep: 600 });
        this.tone(440, 0.1, { type: "triangle", vol: 0.12 * v, slide: 1.5 });
        break;
      case "teleport":
        this.tone(300, 0.3, { type: "sine", vol: 0.15 * v, slide: 3 });
        break;
      case "bounce":
        this.tone(180, 0.22, { type: "sine", vol: 0.25 * v, slide: 3.2 });
        break;
      case "heal":
        [0, 0.08].forEach((d, i) => this.tone([523, 784][i], 0.18, { type: "sine", vol: 0.12 * v, at: now + d }));
        break;
      case "kill":
        [0, 0.09, 0.18].forEach((d, i) => this.tone([784, 988, 1568][i], 0.16, { type: "triangle", vol: 0.16 * v, at: now + d }));
        break;
      case "click":
        this.tone(880, 0.05, { type: "sine", vol: 0.1 * v });
        break;
      case "pop":
        this.tone(600, 0.08, { type: "sine", vol: 0.12 * v, slide: 1.6 });
        break;
      case "card":
        [0, 0.06, 0.12, 0.18].forEach((d, i) => this.tone([523, 659, 784, 1047][i], 0.12, { type: "triangle", vol: 0.1 * v, at: now + d }));
        break;
      case "zone":
        [0, 0.25].forEach((d) => this.tone(440, 0.22, { type: "square", vol: 0.06 * v, at: now + d }));
        break;
      case "win":
        [0, 0.12, 0.24, 0.36, 0.52].forEach((d, i) => this.tone([523, 659, 784, 1047, 1319][i], 0.3, { type: "triangle", vol: 0.15 * v, at: now + d }));
        break;
    }
  }

  // ---------------- 背景音乐：轻快的马卡龙小调 ----------------

  private startBgm(): void {
    if (this.bgmTimer) return;
    this.bgmNext = this.ctx!.currentTime + 0.2;
    this.bgmTimer = window.setInterval(() => this.scheduleBgm(), 100);
  }

  private scheduleBgm(): void {
    const ctx = this.ctx;
    if (!ctx || !this.prefs.bgm) {
      if (ctx) this.bgmNext = ctx.currentTime + 0.1;
      return;
    }
    const battle = this.bgmMode === "battle";
    const spb = 60 / (battle ? 112 : 88) / 2; // 八分音符
    // C 大调五声音阶，四个和弦循环：C – Am – F – G
    const chords = [
      [261.63, 329.63, 392.0, 493.88],
      [220.0, 261.63, 329.63, 392.0],
      [174.61, 220.0, 261.63, 329.63],
      [196.0, 246.94, 293.66, 392.0],
    ];
    const scale = [523.25, 587.33, 659.25, 783.99, 880.0, 1046.5];
    while (this.bgmNext < ctx.currentTime + 0.4) {
      const t = this.bgmNext;
      const step = this.bgmStep++;
      const bar = Math.floor(step / 8) % 4;
      const chord = chords[bar];
      const bus = this.bgmBus;
      if (step % 8 === 0) for (const f of chord) this.tone(f / 2, spb * 7.5, { type: "sine", vol: 0.05, at: t, bus, attack: 0.15 });
      if (step % 2 === 0) this.tone(chord[0] / 4, spb * 1.6, { type: "triangle", vol: battle ? 0.12 : 0.08, at: t, bus });
      // 旋律：随机但贴着和弦走
      if (Math.random() < (battle ? 0.7 : 0.5)) {
        const f = Math.random() < 0.6 ? chord[Math.floor(Math.random() * 4)] * 2 : scale[Math.floor(Math.random() * scale.length)];
        this.tone(f, spb * 1.4, { type: "triangle", vol: 0.06, at: t, bus });
      }
      if (battle && step % 4 === 2) {
        const ctx2 = this.ctx!;
        const src = ctx2.createBufferSource();
        src.buffer = this.noise;
        const g = ctx2.createGain();
        const f = ctx2.createBiquadFilter();
        f.type = "highpass";
        f.frequency.value = 6000;
        g.gain.setValueAtTime(0.05, t);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
        src.connect(f).connect(g).connect(bus!);
        src.start(t);
        src.stop(t + 0.06);
      }
      this.bgmNext += spb;
    }
  }
}

export const sound = new Sound();
