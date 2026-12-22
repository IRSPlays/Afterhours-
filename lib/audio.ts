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
  "torch", "liftding", "liftdoors", "liftride", "boom", "impact", "whoosh", "chime", "bigdoor", "drag", "gasp", "beastbreath",
] as const;
/** Only decoded once you get to that level (decoded sound is big, and slow phones are short of memory). */
const LEVEL_SHOTS = [
  ["wetstep", "slime", "sniff", "groan", "roar", "gulp"],
  ["drip", "spider", "scuttle", "clicks", "screech", "rockslide", "roar", "crystal", "sonar"],
  ["teeth", "smilelaugh", "cackle", "caralarm"],
  ["cackle", "scratch"],
  ["run", "shriek"],
] as const;
type Shot = (typeof SHOTS)[number] | (typeof LEVEL_SHOTS)[number][number];
const LOOPS = ["carnival", "hum", "flicker", "drone", "chase", "musicbox", "lobbyamb", "wind", "caveamb", "garageamb", "weep"] as const;
/** Every level is a different space: how long it rings (seconds), how dull the echo is, how loud. */
const ROOMS = [
  { len: 0.9, dull: 0.72, wet: 0.35 }, // carpet and wallpaper
  { len: 3.6, dull: 0.6, wet: 0.8 }, // wet rock
  { len: 2.6, dull: 0.35, wet: 0.65 }, // bare concrete
  { len: 2.0, dull: 0.5, wet: 0.5 }, // a party hall
  { len: 1.4, dull: 0.45, wet: 0.45 }, // corridors
];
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
  /** the music and ambience, apart from the effects, so a scare can push them down for a moment */
  private bed!: GainNode;
  private meter!: AnalyserNode;
  private meterBuf!: Float32Array<ArrayBuffer>;
  private room = -1;
  private wanted = new Set<Shot>();
  private queue: Shot[] = [];
  private fetching = false;
  private noise!: GainNode;
  private noiseBuf!: AudioBuffer;
  private bufs = new Map<Shot, AudioBuffer>();
  private loops = new Map<LoopName, Loop>();
  private seenAt = { musicbox: 0, weep: 0 };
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
    // (a slow phone needs the bigger buffer, or it crackles when it's busy)
    const ctx = (this.ctx = new Ctx({ latencyHint: perf.low ? "balanced" : "interactive" }));
    this.master = ctx.createGain();
    this.master.gain.value = 0.95;
    // nothing under 50 Hz: a phone speaker can't play it, it only rattles
    const hp = ctx.createBiquadFilter();
    hp.type = "highpass";
    hp.frequency.value = 50;
    const comp = ctx.createDynamicsCompressor();
    comp.threshold.value = -16;
    comp.ratio.value = 4;
    // a hard stop at the end, so a scare on top of a chase is loud but never crunches
    const limit = ctx.createDynamicsCompressor();
    limit.threshold.value = -3;
    limit.knee.value = 0;
    limit.ratio.value = 20;
    limit.attack.value = 0.001;
    limit.release.value = 0.08;
    // (the browser's compressors turn everything back up afterwards: leave a little headroom)
    const end = ctx.createGain();
    end.gain.value = 0.85;
    this.master.connect(hp).connect(comp).connect(limit).connect(end).connect(ctx.destination);
    // how loud the game is right now, so the microphone can ignore it (lib/mic.ts)
    this.meter = ctx.createAnalyser();
    this.meter.fftSize = 1024;
    this.meterBuf = new Float32Array(this.meter.fftSize);
    end.connect(this.meter);
    this.bed = ctx.createGain();
    this.bed.connect(this.master);

    this.verb = ctx.createConvolver();
    this.verbIn = ctx.createGain();
    this.verbIn.connect(this.verb).connect(this.master);
    this.setRoom(3);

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
      out.connect(this.bed);
      if (name === "weep" || name === "musicbox" || name === "drone" || name === "carnival") {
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

    this.need(SHOTS);
  }

  /**
   * One-shots: fetch + decode in the background, ONE AT A TIME with a breather in between
   * (decoding ~30 files at once froze slower phones right after START RECORDING).
   */
  private need(names: readonly Shot[]) {
    // what's asked for last is needed first
    const fresh = names.filter((n) => !this.wanted.has(n));
    fresh.forEach((n) => this.wanted.add(n));
    this.queue.unshift(...fresh);
    if (!this.fetching) void this.fetchShots();
  }
  private async fetchShots() {
    this.fetching = true;
    const gap = perf.low ? 120 : 30;
    for (let name = this.queue.shift(); name; name = this.queue.shift()) {
      try {
        const res = await fetch(`/sfx/${name}.mp3`);
        if (!res.ok) throw new Error(String(res.status));
        this.bufs.set(name, await this.ctx!.decodeAudioData(await res.arrayBuffer()));
      } catch {
        this.wanted.delete(name); // the synth fallback plays instead; the next level tries again
      }
      await new Promise((r) => setTimeout(r, gap));
    }
    this.fetching = false;
  }

  /** The echo of the level you're in: a few early slaps off the walls, then a tail that gets duller as it dies. */
  private setRoom(level: number) {
    if (!this.ctx || level === this.room) return;
    this.room = level;
    const R = ROOMS[level] ?? ROOMS[3];
    const sr = this.ctx.sampleRate;
    const len = Math.floor(sr * (perf.low ? Math.min(1.2, R.len) : R.len));
    const ir = this.ctx.createBuffer(2, len, sr);
    for (let c = 0; c < 2; c++) {
      const d = ir.getChannelData(c);
      let lp = 0;
      for (let i = 0; i < len; i++) {
        const k = i / len;
        const a = (1 - R.dull) * (1 - k * 0.85); // how much treble is left by now
        lp += ((Math.random() * 2 - 1) - lp) * Math.max(0.04, a);
        d[i] = lp * Math.pow(1 - k, 3) * Math.min(1, i / (sr * 0.012));
      }
      for (let e = 0; e < 6; e++) d[Math.min(len - 1, Math.floor(sr * (0.008 + R.len * 0.012 * (e + Math.random()))))] += (0.5 - e * 0.07) * (Math.random() < 0.5 ? -1 : 1);
    }
    this.verb.buffer = ir;
    this.verbIn.gain.value = R.wet;
  }

  /** How loud the game is playing right now (0..1). */
  outLevel() {
    if (!this.ctx) return 0;
    this.meter.getFloatTimeDomainData(this.meterBuf);
    let sum = 0;
    for (let i = 0; i < this.meterBuf.length; i++) sum += this.meterBuf[i] * this.meterBuf[i];
    return Math.sqrt(sum / this.meterBuf.length);
  }

  /** Push the music and ambience out of the way of a big moment, then let them creep back. */
  private duck(to = 0.15, hold = 1.2) {
    if (!this.ctx) return;
    const g = this.bed.gain;
    g.cancelScheduledValues(this.now);
    g.setTargetAtTime(to, this.now, 0.03);
    g.setTargetAtTime(1, this.now + hold, 0.9);
  }

  private get now() {
    return this.ctx ? this.ctx.currentTime : 0;
  }

  /** Play a recorded effect. Returns false if it isn't loaded (caller can fall back to synth). */
  private play(name: Shot, o: { vol?: number; rate?: number; pan?: number; verb?: number; delay?: number; far?: number } = {}) {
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
    // far away = muffled, not just quieter
    if (o.far) {
      const lp = ctx.createBiquadFilter();
      lp.type = "lowpass";
      lp.frequency.value = 9000 * Math.pow(0.07, Math.min(1, o.far));
      out = out.connect(lp);
    }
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
      this.setRoom(level);
      this.need(LEVEL_SHOTS[level] ?? []);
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
      for (const n of ["carnival", "flicker", "drone", "chase", "wind", "caveamb", "garageamb", "weep"] as const) this.loop(n, 0, 0.8);
      this.loop("hum", 0.1, 0.5);
      this.loop("musicbox", 0.35, 1);
      const mb = this.loops.get("musicbox");
      if (mb) {
        mb.el.playbackRate = 0.8;
        if (mb.pan) mb.pan.pan.value = 0;
      }
      this.seenAt.musicbox = this.now;
      return;
    }
    // the place itself: water in the caves, air ducts and far-off cars under the car park
    const quiet = hush || over ? 0 : 1;
    this.loop("caveamb", level === 1 ? 1 * quiet : 0, 2);
    this.loop("garageamb", level === 2 ? 0.8 * quiet : 0, 2);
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
    this.loop("wind", hush ? 0 : ev === "roar" ? 0.9 : dark ? (level === 1 ? 0.2 : level === 2 ? 0.06 : level === 0 ? 0.05 : 0.16) : phase === "flicker" ? 0.08 : 0, hush ? 0.1 : ev === "roar" ? 0.6 : 3);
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
    for (const n of ["musicbox", "weep"] as const) if (this.now - this.seenAt[n] > (n === "weep" ? 2.6 : 1.2)) this.loop(n, 0, 1.5);

    // Night ambience, per level, somewhere around you.
    if (dark && !hush && this.now > this.nextAmb) {
      this.nextAmb = this.now + 9 + Math.random() * 14 - danger * 5;
      const pan = Math.random() * 2 - 1;
      if (level === 1) {
        // water dripping in the dark: a few high plinks with a long echo
        if (!this.play("drip", { vol: 0.25 + Math.random() * 0.2, pan, verb: 0.6, rate: 0.75 + Math.random() * 0.5, far: Math.random() * 0.4 })) this.drip(pan, 0);
        this.nextAmb = this.now + 3 + Math.random() * 6;
        const r = Math.random();
        if (r < 0.15) this.play("clicks", { vol: 0.2, pan, verb: 1, rate: 0.8, far: 0.5 });
        else if (r < 0.25) this.play("rockslide", { vol: 0.2, pan, verb: 0.8, rate: 0.7, far: 0.7 });
        else if (r < 0.45) this.play("whisper", { vol: 0.2, pan, verb: 1, rate: 0.7 });
      } else if (level === 2) {
        // a car alarm far away, a door slamming on another floor, an engine turning over
        const r = Math.random();
        if (r < 0.25) this.play("caralarm", { vol: 0.12, pan, verb: 0.8, far: 0.8 });
        else if (r < 0.6) this.play("bigdoor", { vol: 0.3, pan, verb: 0.6, rate: 0.8, far: 0.6 });
        else if (r < 0.8) this.play("smilelaugh", { vol: 0.16, pan, verb: 1, rate: 0.8, far: 0.7 });
        else this.play("footsteps", { vol: 0.2, pan, verb: 1, rate: 0.8, far: 0.5 });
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
    if (this.play("liftding", { vol: 0.5, verb: 0.3 })) return;
    this.tone(1318, 1.4, { type: "sine", vol: 0.12 });
    this.tone(1046, 1.8, { type: "sine", vol: 0.1, delay: 0.35 });
  }

  /** The Lift's doors sliding, then the clunk as they meet or stop. */
  liftDoors(dur = 1.4, delay = 0) {
    if (this.play("liftdoors", { vol: 0.85, verb: 0.2, delay })) return;
    this.burst(dur, { vol: 0.12, freq: 600, type: "bandpass", delay });
    this.burst(0.25, { vol: 0.5, freq: 220, delay: delay + dur });
  }

  /** The lift car straining upward. */
  liftRumble() {
    if (!this.play("liftride", { vol: 0.8 })) this.tone(40, 9, { type: "sawtooth", vol: 0.04, to: 70, attack: 1.2 });
  }

  /**
   * Menus: an empty funfair after closing. A room-tone bed, wind, a far-off ride still playing
   * its tune too slowly, the lights buzzing, and once in a while something you'd rather not hear.
   */
  lobby() {
    if (!this.ctx || this.lobbyTimer) return;
    this.phase = null;
    this.setRoom(3);
    const carnival = this.loops.get("carnival");
    if (carnival) carnival.el.playbackRate = 0.72;
    this.loop("lobbyamb", 0.5, 2);
    this.loop("wind", 0.12, 3);
    this.loop("hum", 0.07, 1);
    this.loop("carnival", 0.07, 3);
    for (const n of ["flicker", "drone", "chase", "musicbox", "caveamb", "garageamb", "weep"] as const) this.loop(n, 0, 0.5);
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
    if (!this.play("boom", { vol, delay })) this.tone(70, 1.4, { vol, to: 28, delay });
  }

  // ------------------------------------------------------------------ effects

  click() {
    if (!this.play("click", { vol: 0.35 })) this.tone(900, 0.04, { type: "square", vol: 0.05 });
  }
  /** The torch's switch. */
  torch(on: boolean) {
    if (!this.play("torch", { vol: 0.7, rate: on ? 1 : 0.85 })) this.click();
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
  /** A cave crystal coming loose. */
  crystal() {
    if (!this.play("crystal", { vol: 0.6, verb: 0.5 })) this.prize();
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
  /** Caught: the jump scare. Everything else drops out, and each monster has its own voice. */
  caught(kind?: string) {
    this.duck(0.05, 2.2);
    this.play("impact", { vol: 0.9 });
    const own: Partial<Record<string, [Shot, number]>> = { bacteria: ["roar", 1.1], crawler: ["screech", 0.85], smiler: ["smilelaugh", 0.9], runner: ["shriek", 1], clown: ["cackle", 1], guest: ["cackle", 1.25] };
    const [name, rate] = own[kind ?? ""] ?? ["growl", 0.85];
    this.play(name, { vol: 1, rate, verb: 0.3 });
    if (!this.play("jumpscare", { vol: 0.8 })) this.burst(0.6, { freq: 1200, type: "bandpass", vol: 0.5 });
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
  /** Each level's thing to throw: a lighter, a flare, a car alarm, a party popper, a flashbang. */
  lure(level: number) {
    if (level === 2 && this.play("caralarm", { vol: 0.7, verb: 0.5 })) return;
    if (level === 4) {
      this.duck(0.1, 1.5);
      this.play("impact", { vol: 0.9 });
      this.play("popper", { vol: 0.9, rate: 0.7 });
      this.tone(3800, 2.2, { vol: 0.05 }); // ears ringing
      return;
    }
    if (level === 0 || level === 1) {
      this.play("torch", { vol: 0.8 });
      this.burst(level === 1 ? 2.2 : 0.7, { vol: 0.35, freq: 2600, type: "bandpass", delay: 0.08 });
      return;
    }
    this.popper();
  }
  /** You, out of air. */
  gasp() {
    if (!this.play("gasp", { vol: 0.8 })) this.breath(0, 0.7);
  }
  /** It's right there, smelling you. */
  sniff() {
    if (!this.play("sniff", { vol: 0.95, rate: 0.72, verb: 0.15 })) this.breath(0, 0.8);
    this.play("beastbreath", { vol: 0.5, delay: 3.4, pan: 0.3 });
  }
  /** Something breathing: slow, wet, right by your ear. */
  breath(pan = 0, vol = 0.5) {
    if (!this.ctx) return;
    if (this.play("beastbreath", { vol: Math.min(1, vol * 1.3), pan, rate: 0.95 + Math.random() * 0.2, verb: 0.15 })) return;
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
    if (!this.play("sonar", { vol: 0.6, verb: 0.8 })) for (let i = 0; i < 4; i++) this.tone(1180, 0.9, { vol: 0.22 / (i * 1.8 + 1), delay: i * 0.42, to: 1120 });
  }
  /** The cave: rock moving somewhere very big. */
  roar() {
    this.boom(0.8);
    this.play("roar", { vol: 0.8, rate: 0.7, verb: 1 });
    this.play("rockslide", { vol: 0.6, rate: 0.8, verb: 0.6, delay: 0.5 });
    this.play("dissonant", { vol: 0.35, rate: 0.5, verb: 1, delay: 0.3 });
  }
  gulp() {
    if (!this.play("gulp", { vol: 0.9 })) for (let i = 0; i < 3; i++) this.tone(180 + i * 25, 0.12, { vol: 0.22, to: 420, delay: i * 0.22 });
  }
  /** Furniture dragged and slammed into a doorway. */
  barricade() {
    if (!this.play("drag", { vol: 0.8, rate: 1.5 })) this.burst(0.35, { freq: 400, vol: 0.4 });
    if (!this.play("bigdoor", { vol: 0.9, delay: 1.2 })) this.boom(0.5, 1.2);
  }
  /** ...and smashed out of the way. */
  smash() {
    this.play("impact", { vol: 0.6 });
    if (!this.play("bigdoor", { vol: 1, rate: 0.85 })) this.boom(0.7);
  }
  /** Spotted by a Smiler: a laugh with too many teeth in it. */
  cackle() {
    this.duck(0.3, 1.2);
    this.play("smilelaugh", { vol: 0.9, verb: 0.5 });
    this.play("teeth", { vol: 0.4, delay: 0.2 });
  }
  /** Music cut dead: a needle off a record. */
  scratch() {
    if (this.play("scratch", { vol: 0.8 })) return;
    this.burst(0.12, { freq: 3200, type: "bandpass", vol: 0.6 });
    this.tone(700, 0.16, { type: "sawtooth", vol: 0.12, to: 90 });
  }
  scream() {
    this.duck(0.2, 1.5);
    this.play("impact", { vol: 0.6 });
    if (!this.play("shriek", { vol: 0.9, verb: 0.6 })) this.play("jumpscare", { vol: 0.6, rate: 0.8, verb: 0.8 });
    this.play("growl", { vol: 0.6, rate: 1.3 });
  }
  /** It lost you: something rushes away into the dark. */
  away() {
    this.play("whoosh", { vol: 0.6, verb: 0.6 });
  }
  /** Nobody there: a step or a whisper from behind (low sanity). */
  phantom(pan: number) {
    this.play(Math.random() < 0.5 ? "footsteps" : "childwhisper", { vol: 0.5, pan, verb: 0.3 });
  }
  win() {
    for (const n of LOOPS) this.loop(n, 0, 0.5);
    if (!this.play("win", { vol: 0.8, verb: 0.3 })) [523, 659, 784, 1047, 784, 1047, 1319].forEach((f, i) => this.tone(f, 0.35, { type: "triangle", vol: 0.12, delay: i * 0.14 }));
  }
  /** Something has noticed you, and it's coming. */
  growl(pan = 0, kind?: string) {
    if (kind === "smiler" || kind === "runner") return; // (they have their own: cackle, scream)
    this.duck(0.4, 0.8);
    const rate = 0.9 + Math.random() * 0.2;
    if (kind === "bacteria" && this.play("groan", { vol: 0.8, pan, verb: 0.5, rate })) return;
    if (kind === "crawler" && this.play("screech", { vol: 0.75, pan, verb: 0.7, rate })) return;
    this.play("growl", { vol: 0.55, pan, verb: 0.6, rate });
  }

  /**
   * Something close by, heard from its direction (call it now and then while one is near). `far` 0..1 muffles it.
   * The Bacteria's wet steps, a Crawler's legs (or its clicking, from the ceiling), a Smiler's teeth chattering,
   * the Runner weeping until it sees you, and then its feet.
   */
  presence(kind: string, pan: number, vol: number, far = 0, state = "") {
    const p = Math.max(-1, Math.min(1, pan));
    const hunting = state === "hunt";
    const rate = 0.88 + Math.random() * 0.24;
    if (kind === "bacteria") {
      this.play("wetstep", { vol, pan: p, verb: 0.4, rate: rate * (hunting ? 1.1 : 0.8), far });
      const r = Math.random();
      if (r < 0.2) this.play("slime", { vol: vol * 0.7, pan: p, verb: 0.3, rate, far, delay: 0.4 });
      else if (r < 0.32) this.play("groan", { vol: vol * 0.6, pan: p, verb: 0.6, rate: rate * 0.85, far });
    } else if (kind === "crawler") {
      if (state === "ceiling") {
        if (Math.random() < 0.75) this.play("clicks", { vol: vol * 1.2, pan: p, verb: 0.8, rate, far });
      } else if (hunting) this.play("scuttle", { vol, pan: p, verb: 0.4, rate: rate * 1.15, far });
      else this.play("spider", { vol: vol * 1.4, pan: p, verb: 0.6, rate, far });
    } else if (kind === "smiler") {
      this.play("teeth", { vol: vol * 0.8, pan: p, verb: 0.4, rate: rate * (hunting ? 1.25 : 0.85), far });
      if (Math.random() < 0.12) this.play(hunting ? "cackle" : "childwhisper", { vol: vol * 0.7, pan: p, rate: 0.75, verb: 0.8, far });
    } else if (kind === "runner") {
      if (hunting) this.play("run", { vol, pan: p, verb: 0.4, rate: 1.1 + Math.random() * 0.1, far });
      else this.from("weep", p, vol * 1.2);
    }
  }

  /** A loop that comes from somewhere; it fades out by itself once nobody asks for it any more. */
  private from(name: "musicbox" | "weep", pan: number, vol: number) {
    const l = this.loops.get(name);
    if (!l || !this.ctx || l.el.readyState < 2) return false;
    this.seenAt[name] = this.now;
    this.loop(name, Math.min(0.9, vol), 0.4);
    l.pan?.pan.setTargetAtTime(Math.max(-1, Math.min(1, pan)), this.now, 0.15);
    return true;
  }

  /** The guests' music box, coming from where the nearest guest is. Call it repeatedly while one is near. */
  musicBox(pan: number, vol: number) {
    if (this.from("musicbox", pan, vol * 1.5)) return;
    // fallback: synthesised notes
    const mel = [659, 659, 740, 659, 880, 831, 0, 659, 659, 740, 659, 988, 880, 0];
    const f = mel[this.note++ % mel.length];
    if (!f) return;
    const wob = 1 + (Math.random() - 0.5) * 0.02;
    this.tone(f * wob, 0.9, { type: "triangle", vol: vol * 0.5, pan });
    this.tone(f * 2 * wob, 0.5, { vol: vol * 0.25, pan });
  }

  /** The building's announcer. A chime first, unless it's in a hurry. */
  say(text: string, chime = true) {
    if (!this.speech || typeof speechSynthesis === "undefined") return;
    if (chime && this.play("chime", { vol: 0.35, rate: 0.85, verb: 0.8 })) {
      setTimeout(() => this.speak(text), 1900);
      return;
    }
    this.speak(text);
  }
  private speak(text: string) {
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
