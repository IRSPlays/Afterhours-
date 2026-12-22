// The microphone: how loud the room around this phone is, 0..1, for monsters that hear (Crawlers most).
// Only a loudness number ever leaves the phone; no sound is recorded or sent.
//
// Two rules keep the game's own sound good:
//  - ALL microphone processing is off. With any of it on (echo cancellation above all) Android treats the
//    page as a phone call: everything the game plays goes thin, quiet and mono, like a voice call.
//  - it's only open while something is listening (in the dark), never in the menus.
// Without echo cancellation the phone hears its own speaker, so we subtract that ourselves: see `hear`.
import type { Sound } from "./audio";

const RAW: MediaTrackConstraints = { echoCancellation: false, noiseSuppression: false, autoGainControl: false };

export const mic = {
  /** the player said yes to the microphone */
  allowed: false,
  on: false,
  /** the game wants it open (it may still be opening) */
  want: false,
  err: "" as string,
  stream: null as MediaStream | null,
  src: null as MediaStreamAudioSourceNode | null,
  an: null as AnalyserNode | null,
  buf: null as Float32Array<ArrayBuffer> | null,
  ear: newEar(),
};

/** iPhones have the same call mode, under another name: say which one we need. */
function iosSession(type: "play-and-record" | "playback") {
  const a = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
  if (!a) return;
  try {
    a.type = type;
  } catch {
    /* not allowed right now: it stays as it was */
  }
}

const open = () => navigator.mediaDevices.getUserMedia({ audio: RAW });

/** Ask for permission (from a tap), then let go of it again until the lights go out. */
export async function askMic(): Promise<boolean> {
  if (mic.allowed) return true;
  try {
    iosSession("play-and-record");
    (await open()).getTracks().forEach((t) => t.stop());
    Object.assign(mic, { allowed: true, err: "" });
  } catch (e) {
    mic.err = e instanceof Error ? e.name : "error";
  }
  iosSession("playback");
  return mic.allowed;
}

/** Open or close it. Safe to call every frame: it only acts when the answer changes. */
export function setMic(want: boolean, sound: Sound) {
  if (want === mic.want) return;
  mic.want = want;
  if (!want) return close();
  if (!mic.allowed || !sound.ctx) return;
  const ctx = sound.ctx;
  iosSession("play-and-record");
  open()
    .then((stream) => {
      // the lights came back on (or the game ended) while it was opening
      if (!mic.want || mic.on) return stream.getTracks().forEach((t) => t.stop());
      const src = ctx.createMediaStreamSource(stream);
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an);
      Object.assign(mic, { on: true, stream, src, an, buf: new Float32Array(an.fftSize), ear: newEar(), err: "" });
    })
    .catch((e) => {
      mic.err = e instanceof Error ? e.name : "error";
    });
}

function close() {
  mic.stream?.getTracks().forEach((t) => t.stop());
  mic.src?.disconnect();
  Object.assign(mic, { on: false, stream: null, src: null, an: null, buf: null });
  iosSession("playback");
}

// ------------------------------------------------------------------ hearing

export interface Ear {
  level: number;
  /** how loud the quiet room is (a fridge, a fan) */
  floor: number;
  /** the game's own loudness, held for a moment: the speaker and the room answer late */
  out: number;
  /** how much of the game's own sound gets back into the microphone */
  leak: number;
}
export function newEar(): Ear {
  return { level: 0, floor: 0.02, out: 0, leak: 0.5 };
}

/**
 * One reading: `rms` is what the microphone hears, `out` what the game is playing right now.
 * Returns 0..1: ~0.2 talking, ~0.6 shouting.
 */
export function hear(e: Ear, rms: number, out: number, dt: number): number {
  e.out = out > e.out ? out : e.out + (out - e.out) * Math.min(1, dt * 2.5);
  // learn the leak while the game is playing: down quickly, up slowly (so talking over it isn't learned)
  if (e.out > 0.02) {
    const seen = Math.max(0, rms - e.floor) / e.out;
    e.leak += (Math.min(2, seen) - e.leak) * Math.min(1, dt * (seen < e.leak ? 0.8 : 0.25));
  }
  const own = e.leak * e.out;
  // the floor follows quiet rooms quickly and loud moments slowly
  const room = Math.max(0, rms - own);
  e.floor += (room - e.floor) * Math.min(1, dt * (room < e.floor ? 2 : 0.05));
  const v = Math.min(1, Math.max(0, rms - e.floor * 1.6 - own * 1.8) * 9);
  // fast attack, slow release, so a short word still registers on the host (10 inputs a second)
  e.level = v > e.level ? v : e.level + (v - e.level) * Math.min(1, dt * 1.5);
  return e.level;
}

export function rmsOf(buf: Float32Array) {
  let sum = 0;
  for (let i = 0; i < buf.length; i++) sum += buf[i] * buf[i];
  return Math.sqrt(sum / buf.length);
}

/** Read the loudness now (call every frame or so). */
export function micLevel(dt: number, sound: Sound): number {
  if (!mic.on || !mic.an || !mic.buf) return 0;
  mic.an.getFloatTimeDomainData(mic.buf);
  return hear(mic.ear, rmsOf(mic.buf), sound.outLevel(), dt);
}
