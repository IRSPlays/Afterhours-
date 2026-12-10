// Hiding monsters behind real things, driven only by what the camera sees (never by step tracking,
// which drifts):
//
// 1. CAMERA AI DEPTH (normal camera, HIGH graphics, phones with WebGPU): a depth model guesses the
//    distance of every pixel of the camera picture; the 3D layer cuts off anything behind it.
//    See lib/camdepth.ts and the depth pass in lib/world3d.ts.
//
// 2. ARCORE DEPTH (AR tracking mode only, phones with the ARCore Depth API): ARCore measures the
//    distance to the real surface behind every pixel; the 2D layer cuts out the hidden parts.
import { perf } from "./perf";
import type { DepthGrid } from "./xr";

// ---------------------------------------------------------------- settings

// default: on with HIGH graphics, off with LOW (the depth model needs a fast phone)
let enabled: boolean | null = null;
try {
  const v = localStorage.getItem("ah-occ");
  enabled = v === "on" ? true : v === "off" ? false : null;
} catch {
  /* storage blocked */
}
export const occlusion = {
  get on() {
    return enabled ?? !perf.low;
  },
  /** the player picked ON or OFF themselves (the game won't switch it for them) */
  get chosen() {
    return enabled !== null;
  },
  set(on: boolean) {
    enabled = on;
    try {
      localStorage.setItem("ah-occ", on ? "on" : "off");
    } catch {
      /* ignore */
    }
  },
};

// ---------------------------------------------------------------- 1. real depth (AR)

/** Real surfaces this much closer than the monster hide it (ARCore depth is noisy by a few %). */
const margin = (z: number) => 0.25 + z * 0.06;

let maskCv: HTMLCanvasElement | null = null;
let maskImg: ImageData | null = null;
let layer: HTMLCanvasElement | null = null;

export interface Box {
  x0: number;
  y0: number;
  x1: number;
  y1: number;
  /** distance of the thing in front of the camera (m) */
  z: number;
}

/** Is any of this box behind a real surface? Cheap check before doing the masked draw. */
export function depthHides(g: DepthGrid, box: Box, w: number, h: number) {
  const i0 = Math.max(0, Math.floor((box.x0 / w) * g.w)), i1 = Math.min(g.w - 1, Math.floor((box.x1 / w) * g.w));
  const j0 = Math.max(0, Math.floor((box.y0 / h) * g.h)), j1 = Math.min(g.h - 1, Math.floor((box.y1 / h) * g.h));
  const lim = box.z - margin(box.z);
  let hit = 0, all = 0;
  for (let j = j0; j <= j1; j++)
    for (let i = i0; i <= i1; i++) {
      all++;
      const d = g.m[j * g.w + i];
      if (d > 0 && d < lim) hit++;
    }
  return all === 0 ? 0 : hit / all;
}

/**
 * Draw something, then cut out the parts that are behind real surfaces.
 * `draw` paints onto the context it is given (a scratch layer the size of the screen).
 */
export function drawOccluded(
  main: CanvasRenderingContext2D,
  g: DepthGrid,
  box: Box,
  w: number,
  h: number,
  dpr: number,
  draw: (ctx: CanvasRenderingContext2D) => void,
) {
  const pw = Math.round(w * dpr), ph = Math.round(h * dpr);
  if (!layer) layer = document.createElement("canvas");
  if (layer.width !== pw || layer.height !== ph) {
    layer.width = pw;
    layer.height = ph;
  }
  const L = layer.getContext("2d")!;
  const bx = Math.max(0, Math.floor(box.x0)), by = Math.max(0, Math.floor(box.y0));
  const bw = Math.min(w, Math.ceil(box.x1)) - bx, bh = Math.min(h, Math.ceil(box.y1)) - by;
  if (bw <= 0 || bh <= 0) return;
  L.setTransform(dpr, 0, 0, dpr, 0, 0);
  L.clearRect(bx, by, bw, bh);
  L.save();
  L.beginPath();
  L.rect(bx, by, bw, bh);
  L.clip();
  draw(L);
  L.restore();

  // mask: opaque where a real surface is in front of the thing
  if (!maskCv) maskCv = document.createElement("canvas");
  if (maskCv.width !== g.w || maskCv.height !== g.h) {
    maskCv.width = g.w;
    maskCv.height = g.h;
    maskImg = null;
  }
  const M = maskCv.getContext("2d")!;
  if (!maskImg) maskImg = M.createImageData(g.w, g.h);
  const px = maskImg.data;
  const lim = box.z - margin(box.z);
  const soft = 0.2 + box.z * 0.03; // fade over a little depth range instead of a hard cut
  for (let k = 0; k < g.w * g.h; k++) {
    const d = g.m[k];
    const a = d > 0 ? Math.max(0, Math.min(1, (lim - d) / soft + 0.5)) : 0;
    px[k * 4 + 3] = Math.round(a * 255);
  }
  M.putImageData(maskImg, 0, 0);
  L.save();
  L.globalCompositeOperation = "destination-out";
  L.imageSmoothingEnabled = true; // the browser blurs the small mask up: soft, cheap edges
  L.beginPath();
  L.rect(bx, by, bw, bh);
  L.clip();
  L.drawImage(maskCv, 0, 0, g.w, g.h, 0, 0, w, h);
  L.restore();

  main.save();
  main.setTransform(1, 0, 0, 1, 0, 0);
  main.drawImage(layer, bx * dpr, by * dpr, bw * dpr, bh * dpr, bx * dpr, by * dpr, bw * dpr, bh * dpr);
  main.restore();
}
