// The microphone: how loud the room around this phone is, 0..1, for monsters that hear (Crawlers most).
// Only a loudness number ever leaves the phone; no sound is recorded or sent.
// Echo cancellation keeps the game's own sounds (from this phone's speaker) out of it, and an
// adaptive noise floor keeps a humming fridge or fan from counting as a voice.
export const mic = {
  on: false,
  level: 0,
  floor: 0.02,
  err: "" as string,
  stream: null as MediaStream | null,
  ctx: null as AudioContext | null,
  an: null as AnalyserNode | null,
  buf: null as Float32Array<ArrayBuffer> | null,
};

export async function startMic(): Promise<boolean> {
  if (mic.on) return true;
  try {
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { echoCancellation: true, noiseSuppression: false, autoGainControl: false } });
    const ctx = new AudioContext();
    const src = ctx.createMediaStreamSource(stream);
    const an = ctx.createAnalyser();
    an.fftSize = 1024;
    src.connect(an);
    Object.assign(mic, { on: true, stream, ctx, an, buf: new Float32Array(an.fftSize), err: "" });
    return true;
  } catch (e) {
    mic.err = e instanceof Error ? e.name : "error";
    return false;
  }
}

export function stopMic() {
  mic.stream?.getTracks().forEach((t) => t.stop());
  void mic.ctx?.close();
  Object.assign(mic, { on: false, level: 0, stream: null, ctx: null, an: null, buf: null });
}

/** Read the loudness now (call every frame or so). Returns 0..1: ~0.2 talking, ~0.6 shouting. */
export function micLevel(dt: number): number {
  if (!mic.on || !mic.an || !mic.buf) return 0;
  if (mic.ctx?.state === "suspended") void mic.ctx.resume();
  mic.an.getFloatTimeDomainData(mic.buf);
  let sum = 0;
  for (let i = 0; i < mic.buf.length; i++) sum += mic.buf[i] * mic.buf[i];
  const rms = Math.sqrt(sum / mic.buf.length);
  // the floor follows quiet rooms quickly and loud moments slowly
  mic.floor += (rms - mic.floor) * Math.min(1, dt * (rms < mic.floor ? 2 : 0.05));
  const over = Math.max(0, rms - mic.floor * 1.6);
  const v = Math.min(1, over * 9);
  // fast attack, slow release, so a short word still registers on the host (10 inputs a second)
  mic.level = v > mic.level ? v : mic.level + (v - mic.level) * Math.min(1, dt * 1.5);
  return mic.level;
}
