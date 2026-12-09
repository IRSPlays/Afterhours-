// Hiding monsters behind real things. Two ways, best first:
//
// 1. DEPTH (AR mode on phones with the ARCore Depth API): ARCore gives the distance to the real
//    surface behind every pixel. Any part of a monster that is farther away than that surface is
//    behind it, so that part is cut out. Real walls, pillars, slides, people: it all works, and
//    the monster can be half hidden (peeking out from a doorway).
//
// 2. MARKED WALLS (any mode): while mapping, players mark walls (stand facing it, tap, walk along it,
//    tap again). Those are exact lines, saved with the map. The 3D layer turns them into invisible
//    wall panels, so a monster is cut off exactly at a wall's edge, like real occlusion.
//
// 3. THE WALKED MAP (no walls marked, no depth): you walked everywhere you can go, so a big patch
//    nobody walked is probably something solid (a wall, a play structure, a counter). If the straight
//    line from you to a monster crosses such a patch, the monster fades out. Whole-monster only, and
//    only as good as the map: walk the whole floor and it's right most of the time.
import type { Crumb, Wall } from "./types";
import type { DepthGrid } from "./xr";

// ---------------------------------------------------------------- settings

let enabled = true;
try {
  enabled = localStorage.getItem("ah-occ") !== "off";
} catch {
  /* storage blocked */
}
export const occlusion = {
  get on() {
    return enabled;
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

// ---------------------------------------------------------------- 2. marked walls

/** Do segments a→b and the wall cross? */
function crosses(ax: number, ay: number, bx: number, by: number, w: Wall) {
  const [cx, cy, dx, dy] = w;
  const r1 = bx - ax, r2 = by - ay, s1 = dx - cx, s2 = dy - cy;
  const den = r1 * s2 - r2 * s1;
  if (Math.abs(den) < 1e-9) return false; // parallel
  const qx = cx - ax, qy = cy - ay;
  const t = (qx * s2 - qy * s1) / den;
  const u = (qx * r2 - qy * r1) / den;
  return t > 0 && t < 1 && u >= -0.05 && u <= 1.05; // walls reach a touch past their ends: no gaps at corners
}

/** Is there a marked wall between `a` and `b`? */
export function wallBlocked(walls: Wall[] | undefined, a: { x: number; y: number }, b: { x: number; y: number }) {
  if (!walls?.length) return false;
  for (const w of walls) if (crosses(a.x, a.y, b.x, b.y, w)) return true;
  return false;
}

/** Marked walls if there are any, else the walked-map guess. */
export function losBlocked(s: { walls?: Wall[]; crumbs: Crumb[] }, a: { x: number; y: number }, b: { x: number; y: number }) {
  return s.walls?.length ? wallBlocked(s.walls, a, b) : mapBlocked(s.crumbs, a, b);
}

/** A wall point `d` metres in front of someone facing `heading` (0 = +y, clockwise). */
export const ahead = (x: number, y: number, heading: number, d: number) => {
  const h = (heading * Math.PI) / 180;
  return { x: x + Math.sin(h) * d, y: y + Math.cos(h) * d };
};

// ---------------------------------------------------------------- 3. walked map line of sight

/** Farther than this from every walked spot = "nobody could walk here" (crumbs are ~0.9–1.4 m apart). */
const GAP = 1.8;
/** The line must cross at least this much un-walked ground to count as blocked (ignores thin gaps). */
const MIN_RUN = 1.0;
const STEP = 0.35;
const CELL = 2;

interface CrumbIndex {
  src: Crumb[];
  n: number;
  cells: Map<number, Crumb[]>;
}
let index: CrumbIndex | null = null;

const key = (cx: number, cy: number) => (cx + 4096) * 8192 + (cy + 4096);

function getIndex(crumbs: Crumb[]) {
  if (index && index.src === crumbs && index.n === crumbs.length) return index;
  const cells = new Map<number, Crumb[]>();
  for (const c of crumbs) {
    const k = key(Math.floor(c[0] / CELL), Math.floor(c[1] / CELL));
    const a = cells.get(k);
    if (a) a.push(c);
    else cells.set(k, [c]);
  }
  index = { src: crumbs, n: crumbs.length, cells };
  return index;
}

function nearWalked(ix: CrumbIndex, x: number, y: number) {
  const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  const g2 = GAP * GAP;
  for (let i = -1; i <= 1; i++)
    for (let j = -1; j <= 1; j++) {
      const a = ix.cells.get(key(cx + i, cy + j));
      if (!a) continue;
      for (const c of a) if ((c[0] - x) ** 2 + (c[1] - y) ** 2 < g2) return true;
    }
  return false;
}

/** Does the straight line from `a` to `b` cross solid (never walked) ground? */
export function mapBlocked(crumbs: Crumb[], a: { x: number; y: number }, b: { x: number; y: number }) {
  if (crumbs.length < 12) return false;
  const ix = getIndex(crumbs);
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  if (d < 3) return false; // right in front of you: never hide it
  const n = Math.floor(d / STEP);
  let run = 0;
  // skip the first and last metre: you and the monster are both standing on walked ground
  for (let i = 1; i < n; i++) {
    const k = i / n;
    if (k * d < 1 || (1 - k) * d < 1) continue;
    const x = a.x + (b.x - a.x) * k, y = a.y + (b.y - a.y) * k;
    if (nearWalked(ix, x, y)) run = 0;
    else if ((run += STEP) >= MIN_RUN) return true;
  }
  return false;
}

const vis = new Map<string, number>();

/**
 * How visible a thing is (0..1), eased over time so it fades in and out instead of popping,
 * and so a single wrong sample doesn't make it flicker.
 */
export function mapVisibility(id: string, blocked: boolean, dt: number) {
  const cur = vis.get(id) ?? (blocked ? 0 : 1);
  const want = blocked ? 0 : 1;
  const next = cur + (want - cur) * Math.min(1, dt * (blocked ? 3 : 5));
  vis.set(id, next);
  return next;
}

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
