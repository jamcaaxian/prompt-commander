// 声音：原型里全部用 Web Audio 现场合成（正式版会混进 CC0 的录音，枪声和爆炸更真）。
// 按离镜头中心的距离衰减、按左右位置分声道；隔着一层的声音发闷。
import type { WeaponId } from "@pc/sim/rules";

type Where = { dx: number; distance: number; otherLevel: boolean };

const shotStyle: Record<WeaponId, { body: number; tail: number; thump: number; gain: number }> = {
    pistol: { body: 2600, tail: 0.09, thump: 140, gain: 0.5 },
    smg: { body: 2200, tail: 0.07, thump: 120, gain: 0.42 },
    rifle: { body: 1700, tail: 0.14, thump: 95, gain: 0.62 },
    sniper: { body: 1100, tail: 0.45, thump: 60, gain: 0.95 }
};

export class Sound {
    private ctx: AudioContext | null = null;
    private master: GainNode | null = null;
    private noise: AudioBuffer | null = null;
    private hum: { gain: GainNode; filter: BiquadFilterNode } | null = null;
    enabled = false;

    /** 浏览器要求声音必须由一次点击打开。 */
    enable(): boolean {
        if (!this.ctx) {
            try {
                this.ctx = new AudioContext();
            } catch {
                return false;
            }
            const ctx = this.ctx;
            this.master = ctx.createGain();
            this.master.gain.value = 0.7;
            const comp = ctx.createDynamicsCompressor();
            comp.threshold.value = -14;
            comp.ratio.value = 4;
            this.master.connect(comp).connect(ctx.destination);
            const len = ctx.sampleRate * 2;
            this.noise = ctx.createBuffer(1, len, ctx.sampleRate);
            const data = this.noise.getChannelData(0);
            let brown = 0;
            for (let i = 0; i < len; i++) data[i] = Math.random() * 2 - 1;
            // 底噪：滤过的布朗噪声，地下层更闷
            const humBuf = ctx.createBuffer(1, len, ctx.sampleRate);
            const h = humBuf.getChannelData(0);
            for (let i = 0; i < len; i++) {
                brown = (brown + 0.02 * (Math.random() * 2 - 1)) / 1.02;
                h[i] = brown * 3;
            }
            const src = ctx.createBufferSource();
            src.buffer = humBuf;
            src.loop = true;
            const filter = ctx.createBiquadFilter();
            filter.type = "lowpass";
            filter.frequency.value = 420;
            const gain = ctx.createGain();
            gain.gain.value = 0.05;
            src.connect(filter).connect(gain).connect(this.master);
            src.start();
            this.hum = { gain, filter };
        }
        void this.ctx.resume();
        this.enabled = true;
        if (this.master) this.master.gain.value = 0.7;
        return true;
    }

    disable() {
        this.enabled = false;
        if (this.master) this.master.gain.value = 0;
    }

    /** 离开对局：关掉声音设备。 */
    close() {
        this.disable();
        void this.ctx?.close();
        this.ctx = null;
    }

    /** 底噪跟着镜头所在的层变。 */
    setUnderground(under: boolean) {
        if (!this.ctx || !this.hum) return;
        const t = this.ctx.currentTime;
        this.hum.filter.frequency.setTargetAtTime(under ? 220 : 420, t, 0.4);
        this.hum.gain.gain.setTargetAtTime(under ? 0.08 : 0.05, t, 0.4);
    }

    private out(where: Where | null, gain: number): AudioNode | null {
        const ctx = this.ctx;
        if (!ctx || !this.master || !this.enabled) return null;
        const g = ctx.createGain();
        let level = gain;
        let node: AudioNode = g;
        if (where) {
            level *= 1 / (1 + where.distance / 14);
            if (where.distance > 70) return null;
            const pan = ctx.createStereoPanner();
            pan.pan.value = Math.max(-0.9, Math.min(0.9, where.dx / 30));
            g.connect(pan);
            if (where.otherLevel) {
                const lp = ctx.createBiquadFilter();
                lp.type = "lowpass";
                lp.frequency.value = 500;
                pan.connect(lp).connect(this.master);
                level *= 0.6;
            } else pan.connect(this.master);
        } else g.connect(this.master);
        g.gain.value = level;
        return node;
    }

    private burst(dest: AudioNode, freq: number, q: number, attack: number, decay: number, peak: number, delay = 0) {
        const ctx = this.ctx;
        if (!ctx || !this.noise) return;
        const t = ctx.currentTime + delay;
        const src = ctx.createBufferSource();
        src.buffer = this.noise;
        src.playbackRate.value = 0.8 + Math.random() * 0.4;
        const bp = ctx.createBiquadFilter();
        bp.type = "bandpass";
        bp.frequency.value = freq;
        bp.Q.value = q;
        const env = ctx.createGain();
        env.gain.setValueAtTime(0, t);
        env.gain.linearRampToValueAtTime(peak, t + attack);
        env.gain.exponentialRampToValueAtTime(0.0008, t + attack + decay);
        src.connect(bp).connect(env).connect(dest);
        src.start(t, Math.random());
        src.stop(t + attack + decay + 0.05);
    }

    private tone(
        dest: AudioNode,
        from: number,
        to: number,
        decay: number,
        peak: number,
        type: OscillatorType = "sine",
        delay = 0
    ) {
        const ctx = this.ctx;
        if (!ctx) return;
        const t = ctx.currentTime + delay;
        const osc = ctx.createOscillator();
        osc.type = type;
        osc.frequency.setValueAtTime(from, t);
        osc.frequency.exponentialRampToValueAtTime(Math.max(20, to), t + decay);
        const env = ctx.createGain();
        env.gain.setValueAtTime(peak, t);
        env.gain.exponentialRampToValueAtTime(0.0008, t + decay);
        osc.connect(env).connect(dest);
        osc.start(t);
        osc.stop(t + decay + 0.05);
    }

    shot(weapon: WeaponId, where: Where) {
        const s = shotStyle[weapon];
        const out = this.out(where, s.gain);
        if (!out) return;
        this.burst(out, s.body, 0.7, 0.002, s.tail, 1);
        this.burst(out, s.body * 2.6, 1.2, 0.001, 0.03, 0.5);
        this.tone(out, s.thump * 1.8, s.thump * 0.6, 0.12 + s.tail * 0.3, 0.9);
        // 远处的枪声带一点回声
        if (where.distance > 12) this.burst(out, s.body * 0.6, 0.6, 0.01, s.tail * 2, 0.25, 0.09);
    }

    /** 你方打中了人：一声短促的确认。 */
    hitMarker() {
        const out = this.out(null, 0.22);
        if (out) this.tone(out, 2400, 2100, 0.05, 0.6, "triangle");
    }

    /** 你的队员中弹。 */
    hurt() {
        const out = this.out(null, 0.5);
        if (!out) return;
        this.tone(out, 180, 60, 0.18, 1);
        this.burst(out, 400, 0.8, 0.002, 0.12, 0.6);
    }

    kill(mine: boolean) {
        const out = this.out(null, mine ? 0.3 : 0.14);
        if (!out) return;
        this.tone(out, 880, 880, 0.12, 0.5, "triangle");
        this.tone(out, 1320, 1320, 0.18, 0.4, "triangle", 0.07);
    }

    beep(where: Where) {
        const out = this.out(where, 0.4);
        if (out) this.tone(out, 1850, 1850, 0.07, 0.6, "square");
    }

    explosion(where: Where) {
        const out = this.out(where, 1.4);
        if (!out) return;
        this.burst(out, 300, 0.4, 0.005, 1.6, 1);
        this.burst(out, 1200, 0.5, 0.002, 0.4, 0.6);
        this.tone(out, 90, 28, 1.4, 1);
    }

    /** 下包、拆包的按键声。 */
    tick(where: Where) {
        const out = this.out(where, 0.25);
        if (out) this.tone(out, 2600, 2600, 0.025, 0.5, "square");
    }

    ui() {
        const out = this.out(null, 0.12);
        if (out) this.tone(out, 1500, 1200, 0.04, 0.5, "triangle");
    }

    roundStart() {
        const out = this.out(null, 0.18);
        if (!out) return;
        [392, 523, 659].forEach((f, i) => this.tone(out, f, f, 0.6, 0.35, "sine", i * 0.08));
    }

    roundEnd(won: boolean) {
        const out = this.out(null, 0.2);
        if (!out) return;
        const notes = won ? [523, 659, 784] : [523, 415, 330];
        notes.forEach((f, i) => this.tone(out, f, f, 0.7, 0.35, "sine", i * 0.12));
    }

    step(where: Where) {
        const out = this.out(where, 0.08);
        if (out) this.burst(out, 900, 0.9, 0.002, 0.05, 0.7);
    }
}
