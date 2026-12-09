// All sound is synthesised live with WebAudio: no audio files to load.
export class Sound {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private hum!: GainNode;
  private noise!: GainNode;
  private noiseBuf!: AudioBuffer;
  private note = 0;
  speech = true;

  init() {
    if (this.ctx) {
      this.ctx.resume();
      return;
    }
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = (this.ctx = new Ctx());
    this.master = ctx.createGain();
    this.master.gain.value = 0.9;
    const comp = ctx.createDynamicsCompressor();
    this.master.connect(comp).connect(ctx.destination);

    // Fluorescent-light hum.
    this.hum = ctx.createGain();
    this.hum.gain.value = 0;
    const lp = ctx.createBiquadFilter();
    lp.type = "lowpass";
    lp.frequency.value = 520;
    for (const [f, type, g] of [[60, "sawtooth", 0.5], [120, "square", 0.25], [180, "sine", 0.3]] as const) {
      const o = ctx.createOscillator();
      o.type = type;
      o.frequency.value = f;
      const og = ctx.createGain();
      og.gain.value = g;
      o.connect(og).connect(lp);
      o.start();
    }
    lp.connect(this.hum).connect(this.master);

    // Camera static.
    const len = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, len, ctx.sampleRate);
    const d = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < len; i++) d[i] = Math.random() * 2 - 1;
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    src.loop = true;
    const bp = ctx.createBiquadFilter();
    bp.type = "bandpass";
    bp.frequency.value = 2400;
    bp.Q.value = 0.6;
    this.noise = ctx.createGain();
    this.noise.gain.value = 0;
    src.connect(bp).connect(this.noise).connect(this.master);
    src.start();
  }

  private get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  setHum(level: number) {
    if (!this.ctx) return;
    this.hum.gain.setTargetAtTime(level * 0.07, this.now, 0.08);
  }

  setStatic(level: number) {
    if (!this.ctx) return;
    this.noise.gain.setTargetAtTime(level * 0.09, this.now, 0.1);
  }

  tone(freq: number, dur: number, opts: { type?: OscillatorType; vol?: number; delay?: number; to?: number; pan?: number; attack?: number } = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = this.now + (opts.delay ?? 0);
    const o = ctx.createOscillator();
    o.type = opts.type ?? "sine";
    o.frequency.setValueAtTime(freq, t0);
    if (opts.to) o.frequency.exponentialRampToValueAtTime(opts.to, t0 + dur);
    const g = ctx.createGain();
    const v = opts.vol ?? 0.2;
    g.gain.setValueAtTime(0.0001, t0);
    g.gain.exponentialRampToValueAtTime(v, t0 + (opts.attack ?? 0.008));
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    let out: AudioNode = g;
    if (opts.pan !== undefined && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = opts.pan;
      g.connect(p);
      out = p;
    }
    o.connect(g);
    out.connect(this.master);
    o.start(t0);
    o.stop(t0 + dur + 0.05);
  }

  burst(dur: number, opts: { vol?: number; freq?: number; type?: BiquadFilterType; delay?: number } = {}) {
    const ctx = this.ctx;
    if (!ctx) return;
    const t0 = this.now + (opts.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = this.noiseBuf;
    const f = ctx.createBiquadFilter();
    f.type = opts.type ?? "lowpass";
    f.frequency.value = opts.freq ?? 800;
    const g = ctx.createGain();
    g.gain.setValueAtTime(opts.vol ?? 0.4, t0);
    g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    src.connect(f).connect(g).connect(this.master);
    src.start(t0, Math.random());
    src.stop(t0 + dur + 0.05);
  }

  click() { this.tone(900, 0.04, { type: "square", vol: 0.05 }); }
  coin(combo = 1) {
    const up = Math.pow(2, (Math.min(combo, 5) - 1) / 12 * 2);
    this.tone(988 * up, 0.08, { type: "square", vol: 0.07 });
    this.tone(1319 * up, 0.25, { type: "square", vol: 0.07, delay: 0.07 });
  }
  battery() { this.tone(220, 0.5, { type: "sawtooth", vol: 0.08, to: 880 }); this.tone(1760, 0.2, { vol: 0.08, delay: 0.45 }); }
  ticket() { [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.7, { type: "triangle", vol: 0.12, delay: i * 0.09 })); }
  unlock() { this.burst(0.08, { freq: 3000, type: "highpass", vol: 0.3 }); [392, 494, 587].forEach((f) => this.tone(f, 0.9, { type: "triangle", vol: 0.08, delay: 0.1 })); }
  deny() { this.tone(110, 0.25, { type: "square", vol: 0.1 }); this.tone(104, 0.25, { type: "square", vol: 0.1, delay: 0.12 }); }
  prize() { [784, 988, 1175, 1568].forEach((f, i) => this.tone(f, 0.18, { type: "square", vol: 0.05, delay: i * 0.06 })); }
  ping() { this.tone(1500, 0.12, { vol: 0.025 }); }
  flicker() {
    for (let i = 0; i < 5; i++) this.burst(0.05, { freq: 4000, type: "bandpass", vol: 0.25, delay: i * 0.13 + Math.random() * 0.05 });
    this.tone(60, 0.6, { type: "sawtooth", vol: 0.1, to: 30 });
  }
  blackout() {
    this.setHum(0);
    this.tone(80, 1.6, { vol: 0.6, to: 25 });
    this.burst(1.2, { freq: 200, vol: 0.7 });
    this.tone(1800, 2.5, { vol: 0.03, to: 200, delay: 0.1 });
  }
  lightsOn() {
    this.burst(0.15, { freq: 300, vol: 0.5 });
    for (let i = 0; i < 3; i++) this.burst(0.04, { freq: 5000, type: "bandpass", vol: 0.25, delay: 0.2 + i * 0.1 });
  }
  heartbeat(vol = 0.5) {
    this.tone(55, 0.18, { vol, to: 40 });
    this.tone(50, 0.2, { vol: vol * 0.7, to: 35, delay: 0.22 });
  }
  /** Party horn + kazoo glissando — the "jump scare". */
  caught() {
    this.tone(300, 0.7, { type: "sawtooth", vol: 0.25, to: 620 });
    this.tone(305, 0.7, { type: "sawtooth", vol: 0.2, to: 640 });
    this.burst(0.6, { freq: 1200, type: "bandpass", vol: 0.5 });
    this.tone(90, 1.2, { type: "square", vol: 0.25, to: 40, delay: 0.2 });
  }
  pop() {
    this.burst(0.18, { freq: 1500, type: "highpass", vol: 0.8 });
    this.tone(900, 0.15, { type: "triangle", vol: 0.2, to: 150 });
    [1047, 1319, 1568].forEach((f, i) => this.tone(f, 0.15, { type: "square", vol: 0.04, delay: 0.15 + i * 0.05 }));
  }
  popper() { this.burst(0.12, { freq: 2500, type: "highpass", vol: 0.6 }); this.tone(600, 0.3, { type: "square", vol: 0.06, to: 1500, delay: 0.05 }); }
  win() { [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.35, { type: "triangle", vol: 0.12, delay: i * 0.14 })); }

  /** One note of the guests' music box, panned toward where the guest is. */
  musicBox(pan: number, vol: number) {
    // A wonky "happy birthday"-ish minor melody.
    const mel = [659, 659, 740, 659, 880, 831, 0, 659, 659, 740, 659, 988, 880, 0];
    const f = mel[this.note++ % mel.length];
    if (!f) return;
    const wob = 1 + (Math.random() - 0.5) * 0.02;
    this.tone(f * wob, 0.9, { type: "triangle", vol: vol * 0.5, pan });
    this.tone(f * 2 * wob, 0.5, { vol: vol * 0.25, pan });
  }

  say(text: string) {
    if (!this.speech || typeof speechSynthesis === "undefined") return;
    try {
      speechSynthesis.cancel();
      const u = new SpeechSynthesisUtterance(text);
      u.pitch = 0.55;
      u.rate = 0.82;
      u.volume = 0.9;
      speechSynthesis.speak(u);
    } catch {
      /* ignore */
    }
  }
}
