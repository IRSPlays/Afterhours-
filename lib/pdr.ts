// Map-matched step tracking: a small particle filter over the walked-path crumbs.
// Each particle is a guess of (position, gyro heading drift). Every step moves all guesses with a
// little noise; guesses that end up off the paths people actually walked lose weight. The result
// stays on walkable ground and slowly learns the gyro's heading drift, which also straightens the
// camera overlay.
import type { Crumb } from "./types";

const N = 160;
const D2R = Math.PI / 180;

function gauss() {
  let u = 0, v = 0;
  while (!u) u = Math.random();
  while (!v) v = Math.random();
  return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * v);
}

interface P { x: number; y: number; b: number; w: number }

export class PathFilter {
  private p: P[] = [];
  x = 0;
  y = 0;
  /** Estimated heading drift of the gyro, degrees (add to the measured heading). */
  bias = 0;
  /** 0..1: how sure the filter is that you're on a mapped path. */
  confidence = 0;
  private grid = new Map<string, Crumb[]>();
  private gridFor: Crumb[] | null = null;
  private gridLen = 0;

  constructor() {
    this.reset(0, 0);
  }

  reset(x: number, y: number, keepBias = false) {
    const b0 = keepBias ? this.bias : 0;
    this.p = Array.from({ length: N }, () => ({ x: x + gauss() * 0.15, y: y + gauss() * 0.15, b: b0 + gauss() * (keepBias ? 2 : 4), w: 1 / N }));
    this.x = x;
    this.y = y;
    if (!keepBias) this.bias = 0;
  }

  private index(crumbs: Crumb[]) {
    if (this.gridFor === crumbs && this.gridLen === crumbs.length) return;
    this.grid.clear();
    for (const c of crumbs) {
      const k = `${Math.floor(c[0] / 2)},${Math.floor(c[1] / 2)}`;
      const cell = this.grid.get(k);
      if (cell) cell.push(c);
      else this.grid.set(k, [c]);
    }
    this.gridFor = crumbs;
    this.gridLen = crumbs.length;
  }

  /** Distance to the nearest crumb (capped at 4 m). */
  private near(x: number, y: number) {
    const gx = Math.floor(x / 2), gy = Math.floor(y / 2);
    let best = 16;
    for (let i = -1; i <= 1; i++)
      for (let j = -1; j <= 1; j++) {
        const cell = this.grid.get(`${gx + i},${gy + j}`);
        if (!cell) continue;
        for (const c of cell) {
          const d = (c[0] - x) ** 2 + (c[1] - y) ** 2;
          if (d < best) best = d;
        }
      }
    return Math.sqrt(best);
  }

  /** One step of `len` metres toward `heading` (degrees). Returns the new estimate. */
  step(len: number, heading: number, crumbs: Crumb[]) {
    this.index(crumbs);
    let sum = 0;
    for (const q of this.p) {
      q.b += gauss() * 0.35; // drift wanders slowly
      if (q.b > 25) q.b = 25;
      if (q.b < -25) q.b = -25;
      const h = (heading + q.b + gauss() * 5) * D2R;
      const l = len * (1 + gauss() * 0.1);
      q.x += Math.sin(h) * l;
      q.y += Math.cos(h) * l;
      // Paths are ~1 m wide corridors around the crumbs; further off is increasingly unlikely.
      const d = this.near(q.x, q.y);
      const off = Math.max(0, d - 1.0);
      q.w *= Math.exp(-(off * off) / (2 * 0.45 * 0.45));
      sum += q.w;
    }
    if (sum < 1e-12) {
      // Nobody is on a path: probably walking somewhere nobody mapped. Fall back to plain step tracking.
      for (const q of this.p) q.w = 1 / N;
      this.confidence = 0;
    } else {
      for (const q of this.p) q.w /= sum;
      const ess = 1 / this.p.reduce((a, q) => a + q.w * q.w, 0);
      this.confidence = this.confidence * 0.7 + 0.3 * Math.min(1, sum * 1.2);
      if (ess < N / 2) this.resample();
    }
    this.estimate();
    return this;
  }

  private resample() {
    const out: P[] = [];
    const stepW = 1 / N;
    let u = Math.random() * stepW, c = this.p[0].w, i = 0;
    for (let m = 0; m < N; m++) {
      while (u > c && i < N - 1) c += this.p[++i].w;
      const q = this.p[i];
      out.push({ x: q.x, y: q.y, b: q.b, w: stepW });
      u += stepW;
    }
    this.p = out;
  }

  private estimate() {
    let x = 0, y = 0, sb = 0, cb = 0;
    for (const q of this.p) {
      x += q.x * q.w;
      y += q.y * q.w;
      sb += Math.sin(q.b * D2R) * q.w;
      cb += Math.cos(q.b * D2R) * q.w;
    }
    this.x = x;
    this.y = y;
    this.bias = Math.atan2(sb, cb) / D2R;
  }
}
