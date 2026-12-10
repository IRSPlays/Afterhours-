// Depth from the camera picture alone (no AR, no step tracking): a depth model (Depth Anything V2 Small,
// in workers/depth.worker.ts) guesses how far every pixel is. It only knows "nearer / farther", so we turn it
// into metres with the floor: from the phone's height and tilt (gyro) we know exactly how far the floor is
// at every pixel near the bottom of the picture. Fitting the model's floor to that gives its scale, and
// then every wall, pillar or slide gets a distance in metres. Redone on every frame, so it can't drift.
//
// The 3D layer (lib/world3d.ts) writes this depth into its depth buffer before drawing anything, so any
// part of a monster farther than the real thing at that pixel is cut off.
import type { CamBasis } from "./camera";

type V3 = [number, number, number];

/** The camera when the picture was taken, in the 3D layer's axes (x right/east, y up, z south). */
export interface CamPose {
  r: V3;
  u: V3;
  f: V3;
  tanX: number;
  tanY: number;
}

export interface DepthFrame {
  w: number;
  h: number;
  /** planar distance in metres for each pixel, row 0 = top; 0 = unknown (never hides anything) */
  z: Float32Array;
  cam: CamPose;
  at: number;
}

export type DepthState = "off" | "loading" | "ready" | "fail";

/** Game basis -> the 3D layer's camera axes (same mapping as World3D.syncCamera). */
export function poseOf(b: CamBasis): CamPose {
  const m = b.m;
  return {
    r: [m[0], m[2], -m[1]],
    u: [m[3], m[5], -m[4]],
    f: [-m[6], -m[8], m[7]],
    tanX: b.w / 2 / b.f,
    tanY: b.h / 2 / b.f,
  };
}

interface Pending {
  id: number;
  b: CamBasis;
}

export class CamDepth {
  state: DepthState = "off";
  /** download progress 0..1 while loading */
  progress = 0;
  /** last model run, ms */
  ms = 0;
  /** how well the last frame's floor fit (0..1); frames that fit badly are dropped */
  fit = 0;
  device = "";
  latest: DepthFrame | null = null;
  /** why the last frame was dropped, and the fit numbers (for testing) */
  debug: Record<string, number | string> = {};
  /** the model's last raw output (for testing) */
  raw: { d: Float32Array; w: number; h: number; b: CamBasis } | null = null;
  private worker: Worker | null = null;
  private busy = false;
  private nextId = 1;
  private pending: Pending | null = null;
  private lastSend = 0;
  private cv: HTMLCanvasElement | null = null;
  private scale: { a: number; b: number } | null = null;
  /** model input width in px (a multiple of 14); smaller on slow phones */
  private inW = 182;
  /** shortest gap between pictures sent to the model, ms (the game raises it when the phone is struggling) */
  minGap = 160;

  start() {
    if (this.worker || this.state === "fail") return;
    const wasm = typeof location !== "undefined" && location.search.includes("depthwasm"); // testing only
    if (!wasm && !(navigator as Navigator & { gpu?: unknown }).gpu) {
      this.state = "fail"; // no WebGPU: the model would be far too slow on the CPU
      return;
    }
    this.state = "loading";
    const w = new Worker("/depth-worker.js", { type: "module" });
    this.worker = w;
    w.onmessage = (e) => this.onMsg(e.data);
    w.onerror = () => {
      this.state = "fail";
    };
    w.postMessage({
      type: "init",
      tries: wasm
        ? [{ device: "wasm", dtype: "q8" }]
        : [
            { device: "webgpu", dtype: "q4f16" }, // 19 MB, needs 16-bit float shaders
            { device: "webgpu", dtype: "q4" },
            { device: "webgpu", dtype: "fp16" },
          ],
    });
  }

  stop() {
    this.worker?.terminate();
    this.worker = null;
    this.busy = false;
    this.latest = null;
    if (this.state !== "fail") this.state = "off";
  }

  /** Send the current camera picture to the model if it's free. Call every frame. */
  capture(video: HTMLVideoElement | null, b: CamBasis) {
    if (this.state !== "ready" || this.busy || !video || video.readyState < 2 || !video.videoWidth) return;
    const now = performance.now();
    // at most ~6 a second, and never more than about a third of the GPU's time (the model and the game share it,
    // and a phone that's busy all the time heats up and slows down)
    if (now - this.lastSend < Math.max(this.minGap, this.ms * 3)) return;
    this.lastSend = now;
    const W = this.inW;
    const H = Math.max(14, Math.round((W * (b.h / b.w)) / 14) * 14);
    if (!this.cv) this.cv = document.createElement("canvas");
    const cv = this.cv;
    if (cv.width !== W || cv.height !== H) {
      cv.width = W;
      cv.height = H;
    }
    const ctx = cv.getContext("2d", { willReadFrequently: true })!;
    // the same crop the screen shows (object-fit: cover)
    const vw = video.videoWidth, vh = video.videoHeight;
    const k = Math.max(b.w / vw, b.h / vh);
    const sw = b.w / k, sh = b.h / k;
    ctx.drawImage(video, (vw - sw) / 2, (vh - sh) / 2, sw, sh, 0, 0, W, H);
    const px = ctx.getImageData(0, 0, W, H).data;
    const id = this.nextId++;
    this.pending = { id, b: { ...b, m: [...b.m] } as CamBasis };
    this.busy = true;
    this.worker!.postMessage({ type: "run", id, w: W, h: H, px }, [px.buffer]);
  }

  private onMsg(m: { type: string; [k: string]: unknown }) {
    if (m.type === "progress") this.progress = (m.loaded as number) / ((m.total as number) || 1);
    else if (m.type === "ready") {
      this.state = "ready";
      this.device = `${m.device}/${m.dtype}`;
    } else if (m.type === "fail") this.state = "fail";
    else if (m.type === "warn") console.warn("[camdepth]", m.text);
    else if (m.type === "error") {
      this.busy = false;
      console.warn("[camdepth]", m.text);
    } else if (m.type === "depth") {
      this.busy = false;
      this.ms = m.ms as number;
      // keep it quick: slow phones get a smaller picture
      if (this.ms > 260 && this.inW > 126) this.inW -= 28;
      else if (this.ms < 90 && this.inW < 182) this.inW += 14;
      const p = this.pending;
      if (!p || p.id !== m.id) return;
      this.raw = { d: m.data as Float32Array, w: m.w as number, h: m.h as number, b: p.b };
      const f = this.toMetres(m.data as Float32Array, m.w as number, m.h as number, p.b);
      if (f) this.latest = f;
    }
  }

  /**
   * The model gives disparity ≈ a / distance + b with unknown a, b. Along the floor we know the distance
   * (phone height ÷ how steeply the pixel looks down), so fit a and b there, ignoring things standing on
   * the floor (they are closer than the floor and fall out of the fit).
   */
  private toMetres(disp: Float32Array, W: number, H: number, b: CamBasis): DepthFrame | null {
    const cam = poseOf(b);
    const m = b.m;
    const eye = b.eye;
    // in game axes (x east, y north, z up): right, up and forward of the camera
    const R = [m[0], m[1], m[2]], U = [m[3], m[4], m[5]], F = [-m[6], -m[7], -m[8]];
    const xs: number[] = [], ys: number[] = [];
    for (let j = Math.floor(H * 0.35); j < H; j += 2)
      for (let i = 0; i < W; i += 2) {
        const sx = ((i + 0.5) / W) * 2 - 1, sy = 1 - ((j + 0.5) / H) * 2;
        const dz = F[2] + sx * cam.tanX * R[2] + sy * cam.tanY * U[2];
        if (dz > -0.12) continue; // not looking at the floor steeply enough
        const Z = eye / -dz; // distance to the floor along the camera's forward axis
        if (Z < 0.5 || Z > 7) continue;
        xs.push(1 / Z);
        ys.push(disp[j * W + i]);
      }
    this.debug = { samples: xs.length }; // (no Math.min(...disp): ~70k arguments, too many for some browsers)
    if (xs.length < 60) return this.fail("few floor samples");
    // Anything standing on the floor (walls, tables, people) is CLOSER than the floor would be at that
    // pixel, so its disparity is higher. So: per band of floor distance, take a low percentile (the floor),
    // not the average, then fit a line through those.
    let lo = Infinity, hi = -Infinity;
    for (const x of xs) {
      lo = Math.min(lo, x);
      hi = Math.max(hi, x);
    }
    if (hi - lo < 0.08) return this.fail("floor too flat");
    const NB = 12;
    const bins: number[][] = Array.from({ length: NB }, () => []);
    for (let i = 0; i < xs.length; i++) bins[Math.min(NB - 1, Math.floor(((xs[i] - lo) / (hi - lo)) * NB))].push(ys[i]);
    const bx: number[] = [], by: number[] = [], bw: number[] = [];
    bins.forEach((v, k) => {
      if (v.length < 12) return;
      v.sort((p, q) => p - q);
      bx.push(lo + ((k + 0.5) / NB) * (hi - lo));
      by.push(v[Math.floor(v.length * 0.3)]);
      bw.push(Math.sqrt(v.length));
    });
    if (bx.length < 4) return this.fail("few floor bands");
    const line = (idx: number[]) => {
      let sw = 0, sx = 0, sy = 0, sxx = 0, sxy = 0;
      for (const i of idx) {
        const w = bw[i];
        sw += w;
        sx += w * bx[i];
        sy += w * by[i];
        sxx += w * bx[i] * bx[i];
        sxy += w * bx[i] * by[i];
      }
      const den = sw * sxx - sx * sx;
      const a = Math.abs(den) < 1e-12 ? 0 : (sw * sxy - sx * sy) / den;
      return { a, c: (sy - a * sx) / sw };
    };
    let idx = bx.map((_, i) => i);
    let { a, c } = line(idx);
    // drop the worst band twice (a band that's all table top, say) and refit
    for (let it = 0; it < 2 && idx.length > 4; it++) {
      let worst = -1, wr = -1;
      for (const i of idx) {
        const r = Math.abs(by[i] - (a * bx[i] + c));
        if (r > wr) {
          wr = r;
          worst = i;
        }
      }
      idx = idx.filter((i) => i !== worst);
      ({ a, c } = line(idx));
    }
    if (!(a > 0)) return this.fail("scale <= 0");
    // how good is it: typical error of the floor bands, relative to how much the floor's disparity changes
    let err = 0;
    for (const i of idx) err += Math.abs(by[i] - (a * bx[i] + c));
    err /= idx.length;
    const spread = a * (hi - lo);
    this.fit = spread > 0 ? Math.max(0, 1 - (err / spread) * 4) : 0;
    this.debug.err = err;
    this.debug.spread = spread;
    this.debug.fit = this.fit;
    if (this.fit < 0.35 || spread < 1e-6) return this.fail("poor fit");
    // smooth the scale a little between frames (one odd frame shouldn't jump everything)
    const s = this.scale ? { a: this.scale.a * 0.4 + a * 0.6, b: this.scale.b * 0.4 + c * 0.6 } : { a, b: c };
    this.scale = s;
    const z = new Float32Array(W * H);
    for (let k = 0; k < z.length; k++) {
      const q = disp[k] - s.b;
      const Z = q > 0 ? s.a / q : 0;
      z[k] = Z > 0.2 && Z < 40 ? Z : 0; // far or nonsense: unknown, never hides anything
    }
    return { w: W, h: H, z, cam, at: performance.now() };
  }

  private fail(why = "") {
    this.debug.why = why;
    this.fit = 0;
    return null;
  }
}

export const camDepth = new CamDepth();
