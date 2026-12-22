// Sound: real recordings (CC0, see public/sfx/CREDITS.md) mixed live with WebAudio.
//  - long music/ambience loops stream through <audio> elements (low memory on slow phones)
//  - short effects are decoded once and fired instantly
//  - everything can go through a big empty-hall reverb
//  - if a file can't load, the old synthesised version plays instead
import type { Phase } from "./types";
import { perf } from "./perf";

const SHOTS = [
  "click", "coin", "battery", "ticket", "unlock", "deny", "pop", "popper", "zap", "blackout", "lightson", "strings",
  "dissonant", "heartbeat", "giggle", "reversedlaugh", "whisper", "childwhisper", "jumpscare", "growl", "footsteps", "win",
  "type", "recbeep", "tape", "paper", "slam", "distlaugh",
] as const;
type Shot = (typeof SHOTS)[number];
const LOOPS = ["carnival", "hum", "flicker", "drone", "chase", "musicbox", "lobbyamb", "wind"] as const;
type LoopName = (typeof LOOPS)[number];

interface Loop {
  el: HTMLAudioElement;
  gain: GainNode;
  pan: StereoPannerNode | null;
  target: number;
  /** pending pause once it has faded out (a silent loop still costs a decoder) */
  stopAt?: ReturnType<typeof setTimeout>;
}

export class Sound {
  ctx: AudioContext | null = null;
  private master!: GainNode;
  private verb!: ConvolverNode;
  private verbIn!: GainNode;
  private noise!: GainNode;
  private noiseBuf!: AudioBuffer;
  private bufs = new Map<Shot, AudioBuffer>();
  private loops = new Map<LoopName, Loop>();
  private boxSeen = 0;
  private nextAmb = 0;
  private phase: Phase | null = null;
  private note = 0;
  private lobbyTimer: ReturnType<typeof setInterval> | null = null;
  private nextLobby = 0;
  speech = true;

  init() {
    if (this.ctx) {
      this.ctx.resume();
      for (const l of this.loops.values()) if (l.el.paused) l.el.play().catch(() => {});
      return;
    }
    const Ctx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
    if (!Ctx) return;
    const ctx = (this.ctx = new Ctx());
    this.master = ctx.createGain();
    this.master.gain.value = 0.95;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    this.master.connect(comp).connect(ctx.destination);

    // Big empty hall: decaying noise as the impulse response (shorter on LOW: convolution runs all the time).
    const len = Math.floor(ctx.sampleRate * (perf.low ? 1.2 : 3));
    const ir = ctx.createBuffer(2, len, ctx.sampleRate);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      for (let i = 0; i < len; i++) d[i] = (Math.random() * 2 - 1) * Math.pow(1 - i / len, 3.2);
    }
    this.verb = ctx.createConvolver();
    this.verb.buffer = ir;
    this.verbIn = ctx.createGain();
    this.verbIn.gain.value = 0.55;
    this.verbIn.connect(this.verb).connect(this.master);

    // Camera static (danger), synthesised.
    const nlen = ctx.sampleRate * 2;
    this.noiseBuf = ctx.createBuffer(1, nlen, ctx.sampleRate);
    const nd = this.noiseBuf.getChannelData(0);
    for (let i = 0; i < nlen; i++) nd[i] = Math.random() * 2 - 1;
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

    // Loops: start them all now (we're inside a tap, so the browser allows it), silent until needed.
    for (const name of LOOPS) {
      const el = new Audio(`/sfx/${name}.mp3`);
      el.loop = true;
      el.preload = "auto";
      el.crossOrigin = "anonymous";
      (el as HTMLAudioElement & { preservesPitch?: boolean }).preservesPitch = false; // slowing down = pitch drops
      const node = ctx.createMediaElementSource(el);
      const gain = ctx.createGain();
      gain.gain.value = 0;
      const pan = ctx.createStereoPanner ? ctx.createStereoPanner() : null;
      let out: AudioNode = node.connect(gain);
      if (pan) out = out.connect(pan);
      out.connect(this.master);
      if (name === "musicbox" || name === "drone" || name === "carnival") {
        const send = ctx.createGain();
        send.gain.value = name === "carnival" ? 0.6 : 0.5;
        gain.connect(send).connect(this.verbIn);
      }
      // play once inside the tap (unlocks it on iOS), then pause: silent loops shouldn't keep decoding
      const loop: Loop = { el, gain, pan, target: 0 };
      el.play()
        .then(() => {
          if (loop.target === 0) el.pause();
        })
        .catch(() => {});
      this.loops.set(name, loop);
    }

    // One-shots: fetch + decode in the background, ONE AT A TIME with a breather in between
    // (decoding ~30 files at once froze slower phones right after START RECORDING).
    const gap = perf.low ? 120 : 30;
    (async () => {
      for (const name of SHOTS) {
        try {
          const b = await (await fetch(`/sfx/${name}.mp3`)).arrayBuffer();
          this.bufs.set(name, await ctx.decodeAudioData(b));
        } catch {
          /* missing file: the synth fallback plays instead */
        }
        await new Promise((r) => setTimeout(r, gap));
      }
    })();
  }

  private get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  /** Play a recorded effect. Returns false if it isn't loaded (caller can fall back to synth). */
  private play(name: Shot, o: { vol?: number; rate?: number; pan?: number; verb?: number; delay?: number } = {}) {
    const ctx = this.ctx;
    const buf = this.bufs.get(name);
    if (!ctx || !buf) return false;
    const t0 = this.now + (o.delay ?? 0);
    const src = ctx.createBufferSource();
    src.buffer = buf;
    src.playbackRate.value = o.rate ?? 1;
    const g = ctx.createGain();
    g.gain.value = o.vol ?? 0.8;
    let out: AudioNode = src.connect(g);
    if (o.pan !== undefined && ctx.createStereoPanner) {
      const p = ctx.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, o.pan));
      out = out.connect(p);
    }
    out.connect(this.master);
    if (o.verb) {
      const s = ctx.createGain();
      s.gain.value = o.verb;
      out.connect(s).connect(this.verbIn);
    }
    src.start(t0);
    return true;
  }

  private loop(name: LoopName, vol: number, ramp = 0.6) {
    const l = this.loops.get(name);
    if (!l || !this.ctx) return;
    // (called every frame: only small steps get through, so the audio thread isn't handed a new ramp
    // 60 times a second; every ramp is a scheduled event it has to work through)
    if (Math.abs(l.target - vol) < (vol === 0 ? 0.002 : 0.02)) return;
    l.target = vol;
    l.gain.gain.setTargetAtTime(vol, this.now, ramp / 3);
    if (l.stopAt) clearTimeout(l.stopAt);
    l.stopAt = undefined;
    if (vol > 0 && l.el.paused) l.el.play().catch(() => {});
    if (vol === 0 && !l.el.paused) {
      l.stopAt = setTimeout(() => {
        if (l.target === 0) l.el.pause();
      }, ramp * 1000 + 400);
    }
  }

  /**
   * Called every frame: sets the music/ambience for the current moment.
   * danger 0..1 = how close the nearest Party Guest is.
   */
  update(phase: Phase, danger: number, level = 3, hum = 0, ev: string | null = null) {
    if (!this.ctx) return;
    if (this.lobbyTimer) this.stopLobby();
    const carnival = this.loops.get("carnival");
    if (phase !== this.phase || level !== this.level) {
      // a new phase: reset the warped carnival speed
      if (carnival && (phase === "lights" || phase === "mapping")) carnival.el.playbackRate = 0.97;
      this.phase = phase;
      this.level = level;
      this.nextAmb = this.now + 6 + Math.random() * 6;
      const drone = this.loops.get("drone");
      // each level's dark has its own pitch: the caves rumble low, the car park idles, the run races
      if (drone) drone.el.playbackRate = [1.15, 0.7, 0.85, 1, 1.3][level] ?? 1;
    }
    const dark = phase === "dark";
    const over = phase === "won" || phase === "lost";
    const party = level === 3;
    // the music has stopped. Nothing at all.
    const hush = ev === "statues";
    const music = ev === "music";
    if (phase === "lift") {
      // lift music: the music box, slow and centred, and the car humming
      for (const n of ["carnival", "flicker", "drone", "chase", "wind"] as const) this.loop(n, 0, 0.8);
      this.loop("hum", 0.1, 0.5);
      this.loop("musicbox", 0.35, 1);
      const mb = this.loops.get("musicbox");
      if (mb) {
        mb.el.playbackRate = 0.8;
        if (mb.pan) mb.pan.pan.value = 0;
      }
      this.boxSeen = this.now;
      return;
    }
    // the hum stutters with the dying lights (re-rolled ~8 times a second, not every frame)
    if (phase !== "flicker" || this.now > this.humAt) {
      this.humAt = this.now + 0.12;
      const lit = phase === "lights" || phase === "mapping";
      // Level 0 IS the hum: it never stops, and it buzzes louder near a ticket piece
      const base = level === 0 ? (dark ? 0.2 + hum * 0.8 : 0.3) : level === 2 && dark ? 0.08 : lit ? 0.22 : 0;
      this.loop("hum", phase === "flicker" ? (Math.random() < 0.25 ? 0 : 0.22) : base, 0.1);
      const h = this.loops.get("hum");
      if (h && level === 0) h.el.playbackRate = 1 + hum * 0.12;
    }
    this.loop("carnival", over || !party ? 0 : phase === "mapping" ? 0.12 : phase === "lights" ? 0.3 : phase === "flicker" ? 0.32 : music ? 0.55 : 0, hush ? 0.05 : 1.2);
    if (carnival && music) carnival.el.playbackRate = 0.78;
    this.loop("flicker", phase === "flicker" ? 0.35 : 0, 0.3);
    this.loop("drone", hush ? 0 : ev === "roar" ? 0.9 : dark ? (level === 0 ? 0.25 : 0.45) + danger * 0.25 : 0, hush ? 0.1 : ev === "roar" ? 0.6 : 2);
    // the base layer under everything at night: wind through the empty halls (the caves are windiest)
    this.loop("wind", hush ? 0 : ev === "roar" ? 0.9 : dark ? (level === 1 ? 0.3 : level === 0 ? 0.05 : 0.16) : phase === "flicker" ? 0.08 : 0, hush ? 0.1 : ev === "roar" ? 0.6 : 3);
    // chase music swells as something closes in; on Level 4 it never quite stops
    const chase = !hush && dark && danger > 0.25 ? Math.min(0.75, (danger - 0.25) * 1.4) : 0;
    this.loop("chase", Math.max(chase, dark && !hush && level === 4 ? 0.3 : 0), danger > 0.25 ? 0.8 : 2.5);
    if (carnival && phase === "flicker" && party) {
      // the funfair music winds down like a dying record player
      // (a few times a second, not every frame: each change restarts the browser's resampler)
      if (this.now > this.rateAt) {
        this.rateAt = this.now + 0.25;
        carnival.el.playbackRate = Math.max(0.55, carnival.el.playbackRate - 0.02 - Math.random() * 0.015);
      }
    }
    // music box fades out if no guest has been heard for a moment
    if (this.now - this.boxSeen > 1.2) this.loop("musicbox", 0, 1.5);

    // Night ambience, per level, somewhere around you.
    if (dark && !hush && this.now > this.nextAmb) {
      this.nextAmb = this.now + 9 + Math.random() * 14 - danger * 5;
      const pan = Math.random() * 2 - 1;
      if (level === 1) {
        // water dripping in the dark: a few high plinks with a long echo
        const n = 1 + Math.floor(Math.random() * 3);
        for (let i = 0; i < n; i++) this.drip(pan, i * (0.25 + Math.random() * 0.5));
        this.nextAmb = this.now + 3 + Math.random() * 6;
        if (Math.random() < 0.3) this.play("whisper", { vol: 0.2, pan, verb: 1, rate: 0.7 });
      } else if (level === 2) {
        // a car alarm far away, a door slamming on another floor, an engine turning over
        const r = Math.random();
        if (r < 0.35) for (let i = 0; i < 6; i++) this.tone(i % 2 ? 1250 : 950, 0.18, { type: "square", vol: 0.012, delay: i * 0.22, pan });
        else if (r < 0.7) this.play("slam", { vol: 0.25, pan, verb: 1, rate: 0.6 });
        else this.tone(55, 2.2, { type: "sawtooth", vol: 0.05, to: 90, pan, attack: 0.4 });
      } else if (level === 0) {
        const pick = (["footsteps", "whisper", "slam"] as const)[Math.floor(Math.random() * 3)];
        this.play(pick, { vol: 0.18 + Math.random() * 0.1, pan, verb: 1, rate: 0.75 });
      } else if (level === 4) {
        this.play(Math.random() < 0.5 ? "footsteps" : "growl", { vol: 0.3, pan, verb: 0.7, rate: 1.2 });
        this.nextAmb = this.now + 5 + Math.random() * 6;
      } else {
        const pick = (["giggle", "reversedlaugh", "whisper", "childwhisper", "footsteps", "giggle", "distlaugh", "slam"] as const)[Math.floor(Math.random() * 8)];
        this.play(pick, { vol: (pick === "slam" ? 0.22 : 0.28) + Math.random() * 0.2, pan, verb: 0.9, rate: 0.9 + Math.random() * 0.15 });
      }
    }
  }

  private level = 3;

  /** One drop of water in a cave: a short pitch-falling plink. */
  private drip(pan: number, delay: number) {
    const f = 1400 + Math.random() * 1600;
    this.tone(f, 0.09, { type: "sine", vol: 0.05, to: f * 0.55, pan, delay });
  }

  /** The Lift: a bell ding as the doors open or close. */
  ding() {
    this.tone(1318, 1.4, { type: "sine", vol: 0.12 });
    this.tone(1046, 1.8, { type: "sine", vol: 0.1, delay: 0.35 });
  }

  /** The Lift's doors sliding (a rolling hiss and a motor whine), then the clunk as they meet or stop. */
  liftDoors(dur = 1.4, delay = 0) {
    this.burst(dur, { vol: 0.12, freq: 600, type: "bandpass", delay });
    this.tone(180, dur, { type: "triangle", vol: 0.025, to: 140, delay });
    this.burst(0.25, { vol: 0.5, freq: 220, delay: delay + dur });
    this.tone(90, 0.3, { vol: 0.25, to: 45, delay: delay + dur });
  }

  /** The lift car straining upward: a low rising groan. */
  liftRumble() {
    this.tone(40, 9, { type: "sawtooth", vol: 0.04, to: 70, attack: 1.2 });
  }

  /**
   * Menus: an empty funfair after closing. A room-tone bed, wind, a far-off ride still playing
   * its tune too slowly, the lights buzzing, and once in a while something you'd rather not hear.
   */
  lobby() {
    if (!this.ctx || this.lobbyTimer) return;
    this.phase = null;
    const carnival = this.loops.get("carnival");
    if (carnival) carnival.el.playbackRate = 0.72;
    this.loop("lobbyamb", 0.5, 2);
    this.loop("wind", 0.12, 3);
    this.loop("hum", 0.07, 1);
    this.loop("carnival", 0.07, 3);
    for (const n of ["flicker", "drone", "chase", "musicbox"] as const) this.loop(n, 0, 0.5);
    this.nextLobby = this.now + 10 + Math.random() * 8;
    this.lobbyTimer = setInterval(() => {
      if (!this.ctx || this.now < this.nextLobby) return;
      this.nextLobby = this.now + 14 + Math.random() * 22;
      const r = Math.random();
      const pan = Math.random() * 1.6 - 0.8;
      if (r < 0.3) this.play("distlaugh", { vol: 0.16, pan, verb: 1, rate: 0.85 + Math.random() * 0.1 });
      else if (r < 0.5) this.play("slam", { vol: 0.14, pan, verb: 1, rate: 0.8 });
      else if (r < 0.7) this.play("footsteps", { vol: 0.1, pan, verb: 1, rate: 0.85 });
      else if (r < 0.85) this.play("childwhisper", { vol: 0.1, pan, verb: 1 });
      else {
        // the ride's tune stalls for a moment, then grinds back up to speed
        const c = this.loops.get("carnival");
        if (c) {
          c.el.playbackRate = 0.5;
          setTimeout(() => (c.el.playbackRate = 0.72), 2500);
        }
      }
    }, 500);
  }
  private stopLobby() {
    if (this.lobbyTimer) clearInterval(this.lobbyTimer);
    this.lobbyTimer = null;
    this.loop("lobbyamb", 0, 1.5);
  }

  /** UI: a single typewriter key (typing your name). */
  key() {
    this.play("type", { vol: 0.35, rate: 0.9 + Math.random() * 0.25 });
  }
  /** UI: camcorder REC beep. */
  rec() {
    if (!this.play("recbeep", { vol: 0.45 })) this.tone(2000, 0.12, { type: "square", vol: 0.05 });
  }
  /** UI: a VHS tape sliding into the deck. */
  tape() {
    this.play("tape", { vol: 0.5 });
  }
  /** UI: paper being handled (reading notes). */
  paper() {
    this.play("paper", { vol: 0.4, rate: 0.9 + Math.random() * 0.2 });
  }

  /** Back-compat: the hum on its own (title/exit). */
  setHum(level: number) {
    if (!this.ctx) return;
    if (level === 0 && this.lobbyTimer) this.stopLobby();
    this.loop("hum", level * 0.22, 0.1);
    if (level === 0) for (const n of LOOPS) this.loop(n, 0, 0.3);
  }

  private staticLevel = -1;
  private rateAt = 0;
  private humAt = 0;
  setStatic(level: number) {
    if (!this.ctx) return;
    const v = Math.round(level * 20) / 20; // steps of 0.05: no new ramp every frame
    if (v === this.staticLevel) return;
    this.staticLevel = v;
    this.noise.gain.setTargetAtTime(v * 0.06, this.now, 0.1);
  }

  // ------------------------------------------------------------------ synth fallbacks / tiny blips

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

  /** Deep sub-bass hit under the big moments (phone speakers feel it more than hear it). */
  private boom(vol = 0.6, delay = 0) {
    this.tone(70, 1.4, { vol, to: 28, delay });
  }

  // ------------------------------------------------------------------ effects

  click() {
    if (!this.play("click", { vol: 0.35 })) this.tone(900, 0.04, { type: "square", vol: 0.05 });
  }
  coin(combo = 1) {
    const up = Math.pow(2, ((Math.min(combo, 5) - 1) / 12) * 2);
    if (!this.play("coin", { vol: 0.55, rate: up })) {
      this.tone(988 * up, 0.08, { type: "square", vol: 0.07 });
      this.tone(1319 * up, 0.25, { type: "square", vol: 0.07, delay: 0.07 });
    }
  }
  battery() {
    if (!this.play("battery", { vol: 0.6 })) {
      this.tone(220, 0.5, { type: "sawtooth", vol: 0.08, to: 880 });
      this.tone(1760, 0.2, { vol: 0.08, delay: 0.45 });
    }
  }
  ticket() {
    if (!this.play("ticket", { vol: 0.75, verb: 0.4 })) [523, 659, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.7, { type: "triangle", vol: 0.12, delay: i * 0.09 }));
  }
  unlock() {
    if (!this.play("unlock", { vol: 0.8, verb: 0.3 })) {
      this.burst(0.08, { freq: 3000, type: "highpass", vol: 0.3 });
      [392, 494, 587].forEach((f) => this.tone(f, 0.9, { type: "triangle", vol: 0.08, delay: 0.1 }));
    }
  }
  deny() {
    if (!this.play("deny", { vol: 0.45 })) {
      this.tone(110, 0.25, { type: "square", vol: 0.1 });
      this.tone(104, 0.25, { type: "square", vol: 0.1, delay: 0.12 });
    }
  }
  prize() {
    if (!this.play("ticket", { vol: 0.5, rate: 1.25 })) [784, 988, 1175, 1568].forEach((f, i) => this.tone(f, 0.18, { type: "square", vol: 0.05, delay: i * 0.06 }));
  }
  ping() {
    this.tone(1500, 0.12, { vol: 0.02 });
  }
  flicker() {
    for (let i = 0; i < 4; i++) if (!this.play("zap", { vol: 0.35, delay: i * 0.15 + Math.random() * 0.06, rate: 0.8 + Math.random() * 0.4 })) break;
    if (!this.play("dissonant", { vol: 0.55, verb: 0.5 })) this.tone(60, 0.6, { type: "sawtooth", vol: 0.1, to: 30 });
  }
  blackout() {
    this.setHum(0);
    const ok = this.play("blackout", { vol: 0.9, verb: 0.4 });
    this.boom(0.7);
    this.play("strings", { vol: 0.7, verb: 0.6, delay: 0.35 });
    if (!ok) {
      this.burst(1.2, { freq: 200, vol: 0.7 });
      this.tone(1800, 2.5, { vol: 0.03, to: 200, delay: 0.1 });
    }
  }
  lightsOn() {
    if (!this.play("lightson", { vol: 0.6, verb: 0.3 })) {
      this.burst(0.15, { freq: 300, vol: 0.5 });
      for (let i = 0; i < 3; i++) this.burst(0.04, { freq: 5000, type: "bandpass", vol: 0.25, delay: 0.2 + i * 0.1 });
    }
  }
  heartbeat(vol = 0.5) {
    if (!this.play("heartbeat", { vol: Math.min(1, vol * 1.4) })) {
      this.tone(55, 0.18, { vol, to: 40 });
      this.tone(50, 0.2, { vol: vol * 0.7, to: 35, delay: 0.22 });
    }
  }
  /** Caught: the jump scare. */
  caught() {
    const ok = this.play("jumpscare", { vol: 1 });
    this.play("growl", { vol: 0.8, rate: 0.85, verb: 0.5, delay: 0.05 });
    this.boom(0.8);
    // a warped party horn, because it's a party =)
    this.tone(300, 0.7, { type: "sawtooth", vol: 0.12, to: 620, delay: 0.1 });
    this.tone(305, 0.7, { type: "sawtooth", vol: 0.1, to: 640, delay: 0.1 });
    if (!ok) this.burst(0.6, { freq: 1200, type: "bandpass", vol: 0.5 });
  }
  /** A Party Guest bursts under the flashlight. */
  pop() {
    if (!this.play("pop", { vol: 0.9, verb: 0.3 })) this.burst(0.18, { freq: 1500, type: "highpass", vol: 0.8 });
    this.play("reversedlaugh", { vol: 0.4, rate: 1.3, verb: 0.8, delay: 0.15 });
  }
  popper() {
    if (!this.play("popper", { vol: 0.8 })) {
      this.burst(0.12, { freq: 2500, type: "highpass", vol: 0.6 });
      this.tone(600, 0.3, { type: "square", vol: 0.06, to: 1500, delay: 0.05 });
    }
  }
  /** Something breathing: slow, wet, right by your ear. */
  breath(pan = 0, vol = 0.5) {
    if (!this.ctx) return;
    for (const [d, f] of [[0, 520], [1.15, 340]] as const) {
      const c = this.ctx, t0 = this.now + d;
      const src = c.createBufferSource();
      src.buffer = this.noiseBuf;
      src.loop = true;
      const bp = c.createBiquadFilter();
      bp.type = "bandpass";
      bp.Q.value = 2.2;
      bp.frequency.setValueAtTime(f * 0.7, t0);
      bp.frequency.linearRampToValueAtTime(f, t0 + 0.45);
      bp.frequency.linearRampToValueAtTime(f * 0.6, t0 + 1);
      const g = c.createGain();
      g.gain.setValueAtTime(0.0001, t0);
      g.gain.linearRampToValueAtTime(vol, t0 + 0.4);
      g.gain.linearRampToValueAtTime(0.0001, t0 + 1.05);
      const p = c.createStereoPanner();
      p.pan.value = Math.max(-1, Math.min(1, pan));
      src.connect(bp).connect(g).connect(p).connect(this.master);
      src.start(t0, Math.random());
      src.stop(t0 + 1.1);
    }
  }
  /** Sonar: one clean note and its echoes. */
  sonar() {
    for (let i = 0; i < 4; i++) this.tone(1180, 0.9, { vol: 0.22 / (i * 1.8 + 1), delay: i * 0.42, to: 1120 });
  }
  /** The cave: rock moving somewhere very big. */
  roar() {
    this.boom(0.9);
    this.boom(0.6, 0.7);
    this.play("slam", { vol: 0.7, rate: 0.5, verb: 1 });
    this.play("dissonant", { vol: 0.4, rate: 0.5, verb: 1, delay: 0.3 });
  }
  gulp() {
    for (let i = 0; i < 3; i++) this.tone(180 + i * 25, 0.12, { vol: 0.22, to: 420, delay: i * 0.22 });
  }
  /** Furniture dragged and slammed into a doorway. */
  barricade() {
    this.burst(0.35, { freq: 400, vol: 0.4 });
    if (!this.play("slam", { vol: 0.8, rate: 0.9, delay: 0.25 })) this.boom(0.5, 0.25);
  }
  /** Spotted by a Smiler: a laugh with too many teeth in it. */
  cackle() {
    for (let i = 0; i < 9; i++) this.tone(330 - i * 17 + (i % 2) * 40, 0.11, { type: "sawtooth", vol: 0.15, to: 170, delay: i * 0.125, attack: 0.015 });
    this.play("childwhisper", { vol: 0.6, rate: 0.6, verb: 0.8 });
  }
  /** Music cut dead: a needle off a record. */
  scratch() {
    this.burst(0.12, { freq: 3200, type: "bandpass", vol: 0.6 });
    this.tone(700, 0.16, { type: "sawtooth", vol: 0.12, to: 90 });
  }
  scream() {
    this.play("jumpscare", { vol: 0.55, rate: 0.8, verb: 0.8 });
    this.play("growl", { vol: 0.9, rate: 1.3 });
  }
  /** Nobody there: a step or a whisper from behind (low sanity). */
  phantom(pan: number) {
    this.play(Math.random() < 0.5 ? "footsteps" : "childwhisper", { vol: 0.5, pan, verb: 0.3 });
  }
  win() {
    for (const n of LOOPS) this.loop(n, 0, 0.5);
    if (!this.play("win", { vol: 0.8, verb: 0.3 })) [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.35, { type: "triangle", vol: 0.12, delay: i * 0.14 }));
  }
  /** A guest has noticed you. */
  growl(pan = 0) {
    this.play("growl", { vol: 0.55, pan, verb: 0.6, rate: 0.9 + Math.random() * 0.2 });
  }

  /**
   * Something close by, heard from its direction (call it now and then while one is near):
   * the Bacteria's wet, uneven steps, a Crawler's skittering, a Smiler's teeth chattering, the Runner's feet.
   */
  presence(kind: string, pan: number, vol: number) {
    const p = Math.max(-1, Math.min(1, pan));
    if (kind === "bacteria") {
      this.play("footsteps", { vol: vol * 0.7, pan: p, verb: 0.8, rate: 0.6 + Math.random() * 0.15 });
      if (Math.random() < 0.4) for (let i = 0; i < 3; i++) this.tone(200 + Math.random() * 300, 0.03, { type: "square", vol: vol * 0.04, pan: p, delay: i * 0.05 });
    } else if (kind === "crawler") {
      const n = 4 + Math.floor(Math.random() * 5);
      for (let i = 0; i < n; i++) this.tone(900 + Math.random() * 1400, 0.025, { type: "square", vol: vol * 0.05, pan: p, delay: i * (0.04 + Math.random() * 0.05) });
    } else if (kind === "smiler") {
      // teeth, chattering
      const n = 6 + Math.floor(Math.random() * 8);
      for (let i = 0; i < n; i++) this.tone(1500 + Math.random() * 500, 0.018, { type: "square", vol: vol * 0.07, pan: p, delay: i * 0.062 });
      if (Math.random() < 0.18) this.play("childwhisper", { vol: vol * 0.6, pan: p, rate: 0.7, verb: 0.8 });
    } else if (kind === "runner") {
      this.play("footsteps", { vol: vol * 0.9, pan: p, verb: 0.4, rate: 1.4 });
    }
  }

  /** The guests' music box, coming from where the nearest guest is. Call it repeatedly while one is near. */
  musicBox(pan: number, vol: number) {
    const l = this.loops.get("musicbox");
    if (l && this.ctx && l.el.readyState >= 2) {
      this.boxSeen = this.now;
      this.loop("musicbox", Math.min(0.9, vol * 1.5), 0.4);
      l.pan?.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), this.now, 0.15);
      return;
    }
    // fallback: synthesised notes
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
