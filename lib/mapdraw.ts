// Drawing a saved house on a 2D canvas: the map previews in the lobby now, the map editor later.
// North (forward from the calibration spot, +y) is up.
import { bounds, TAG_INFO, type House } from "./house";
import type { Crumb } from "./types";

export interface View {
  /** pixels per metre */
  s: number;
  /** canvas pixel of world (0,0) */
  ox: number;
  oy: number;
}

/** A view that fits the whole map in w×h CSS pixels with `pad` around it. */
export function fitView(h: House, crumbs: Crumb[], w: number, hh: number, lift?: Crumb, pad = 14): View {
  const b = bounds(h, crumbs, [{ x: 0, y: 0 }, ...(lift ? [{ x: lift[0], y: lift[1] }] : [])]);
  const bw = Math.max(4, b.x1 - b.x0), bh = Math.max(4, b.y1 - b.y0);
  const s = Math.min((w - pad * 2) / bw, (hh - pad * 2) / bh);
  const cx = (b.x0 + b.x1) / 2, cy = (b.y0 + b.y1) / 2;
  return { s, ox: w / 2 - cx * s, oy: hh / 2 + cy * s };
}

export const toPx = (v: View, x: number, y: number): [number, number] => [v.ox + x * v.s, v.oy - y * v.s];
export const toWorld = (v: View, px: number, py: number): [number, number] => [(px - v.ox) / v.s, (v.oy - py) / v.s];

export interface DrawOpts {
  ink?: string;
  paper?: string | null;
  /** colour each walker's trails differently */
  byWalker?: boolean;
  grid?: boolean;
  dots?: boolean;
}

const WALKER = ["#a3200e", "#1f5fa8", "#2f7d32", "#8a4fb0", "#c06a00", "#00857a"];

/** Draw the house into ctx (already scaled for devicePixelRatio) over w×h CSS pixels. */
export function drawHouse(ctx: CanvasRenderingContext2D, w: number, hh: number, h: House, crumbs: Crumb[], lift: Crumb | undefined, v: View, o: DrawOpts = {}) {
  const ink = o.ink ?? "#2a1d10";
  ctx.clearRect(0, 0, w, hh);
  if (o.paper) {
    ctx.fillStyle = o.paper;
    ctx.fillRect(0, 0, w, hh);
  }
  // 1 m grid (or 5 m when zoomed far out)
  if (o.grid !== false) {
    const step = v.s < 7 ? 5 : 1;
    ctx.strokeStyle = "rgba(42,29,16,0.10)";
    ctx.lineWidth = 1;
    ctx.beginPath();
    const [x0, y1] = toWorld(v, 0, 0), [x1, y0] = toWorld(v, w, hh);
    for (let x = Math.floor(x0 / step) * step; x <= x1; x += step) {
      const [px] = toPx(v, x, 0);
      ctx.moveTo(Math.round(px) + 0.5, 0);
      ctx.lineTo(Math.round(px) + 0.5, hh);
    }
    for (let y = Math.floor(y0 / step) * step; y <= y1; y += step) {
      const [, py] = toPx(v, 0, y);
      ctx.moveTo(0, Math.round(py) + 0.5);
      ctx.lineTo(w, Math.round(py) + 0.5);
    }
    ctx.stroke();
  }
  // rooms: soft fills with their names
  ctx.font = `bold ${Math.max(9, Math.min(13, v.s * 0.9))}px ui-monospace, monospace`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  for (const r of h.rooms) {
    if (r.outline.length < 3) continue;
    ctx.beginPath();
    r.outline.forEach((p, i) => {
      const [x, y] = toPx(v, p[0], p[1]);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.closePath();
    ctx.fillStyle = "rgba(255,214,120,0.30)";
    ctx.fill();
    ctx.strokeStyle = "rgba(42,29,16,0.35)";
    ctx.setLineDash([4, 3]);
    ctx.lineWidth = 1;
    ctx.stroke();
    ctx.setLineDash([]);
    const cx = r.outline.reduce((a, p) => a + p[0], 0) / r.outline.length, cy = r.outline.reduce((a, p) => a + p[1], 0) / r.outline.length;
    const [x, y] = toPx(v, cx, cy);
    ctx.fillStyle = "rgba(42,29,16,0.6)";
    ctx.fillText(r.name, x, y);
  }
  // trails: where people walked (each walker their own colour)
  const walkers = [...new Set(h.trails.map((t) => t.who ?? ""))];
  ctx.lineJoin = "round";
  ctx.lineCap = "round";
  for (const t of h.trails) {
    if (t.pts.length < 2) continue;
    ctx.strokeStyle = o.byWalker ? WALKER[walkers.indexOf(t.who ?? "") % WALKER.length] : t.drawn ? "#1f5fa8" : ink;
    ctx.globalAlpha = 0.75;
    ctx.lineWidth = Math.max(1.6, Math.min(4, v.s * 0.18));
    ctx.beginPath();
    t.pts.forEach((p, i) => {
      const [x, y] = toPx(v, p[0], p[1]);
      if (i) ctx.lineTo(x, y);
      else ctx.moveTo(x, y);
    });
    ctx.stroke();
  }
  ctx.globalAlpha = 1;
  // the game's dots (what monsters walk on)
  if (o.dots) {
    ctx.fillStyle = "rgba(163,32,14,0.55)";
    for (const c of crumbs) {
      const [x, y] = toPx(v, c[0], c[1]);
      ctx.fillRect(x - 1.5, y - 1.5, 3, 3);
    }
  }
  // walls
  ctx.strokeStyle = ink;
  ctx.lineWidth = Math.max(2.5, Math.min(6, v.s * 0.22));
  for (const wl of h.walls) {
    const [ax, ay] = toPx(v, wl.a[0], wl.a[1]), [bx, by] = toPx(v, wl.b[0], wl.b[1]);
    ctx.beginPath();
    ctx.moveTo(ax, ay);
    ctx.lineTo(bx, by);
    ctx.stroke();
  }
  // doors: a gap with a swing arc
  for (const d of h.doors) {
    const [x, y] = toPx(v, d.x, d.y);
    const r = (d.w / 2) * v.s;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(-d.a);
    ctx.strokeStyle = "#a3200e";
    ctx.lineWidth = 2;
    ctx.beginPath();
    ctx.moveTo(-r, 0);
    ctx.lineTo(r, 0);
    ctx.stroke();
    ctx.beginPath();
    ctx.arc(-r, 0, r * 2, -Math.PI / 2, 0);
    ctx.globalAlpha = 0.5;
    ctx.stroke();
    ctx.restore();
  }
  // tags
  ctx.font = `bold ${Math.max(11, Math.min(16, v.s * 1.1))}px ui-monospace, monospace`;
  for (const t of h.tags) {
    const info = TAG_INFO[t.kind];
    const [x, y] = toPx(v, t.x, t.y);
    const r = Math.max(7, Math.min(12, v.s * 0.5));
    ctx.fillStyle = info.color;
    ctx.strokeStyle = ink;
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.arc(x, y, r, 0, Math.PI * 2);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = ink;
    ctx.fillText(info.icon, x, y + 0.5);
  }
  // the Lift, then the calibration spot over it (they're often the same place)
  const L = lift ?? ([0, 0, 0] as Crumb);
  const [lx, ly] = toPx(v, L[0], L[1]);
  const lw = 12, lh = 15;
  ctx.fillStyle = "#3a3f44";
  ctx.fillRect(lx - lw / 2, ly - lh / 2, lw, lh);
  ctx.fillStyle = "#c8ccd0";
  ctx.fillRect(lx - lw / 2 + 2, ly - lh / 2 + 3, lw / 2 - 2.5, lh - 5);
  ctx.fillRect(lx + 0.5, ly - lh / 2 + 3, lw / 2 - 2.5, lh - 5);
  ctx.fillStyle = "#ffcc33";
  ctx.fillRect(lx - 2, ly - lh / 2 + 0.5, 4, 2);
  // start spot: a ring where everyone stands, an arrow toward the landmark they aim at (+y)
  const [sx, sy] = toPx(v, 0, 0);
  const small = w < 90;
  const R = small ? 7 : 11;
  ctx.strokeStyle = "#a3200e";
  ctx.lineWidth = 2;
  ctx.beginPath();
  ctx.arc(sx, sy, R, 0, Math.PI * 2);
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(sx, sy - R);
  ctx.lineTo(sx, sy - R - (small ? 5 : 10));
  ctx.stroke();
  ctx.beginPath();
  ctx.moveTo(sx, sy - R - (small ? 9 : 16));
  ctx.lineTo(sx - (small ? 3.5 : 5), sy - R - (small ? 4 : 8));
  ctx.lineTo(sx + (small ? 3.5 : 5), sy - R - (small ? 4 : 8));
  ctx.closePath();
  ctx.fillStyle = "#a3200e";
  ctx.fill();
}

/** Size a canvas for its CSS box and the screen's pixel density; returns its 2D context, scaled. */
export function fitCanvas(c: HTMLCanvasElement, maxDpr = 2) {
  const dpr = Math.min(maxDpr, window.devicePixelRatio || 1);
  const w = c.clientWidth, h = c.clientHeight;
  if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
    c.width = Math.round(w * dpr);
    c.height = Math.round(h * dpr);
  }
  const ctx = c.getContext("2d")!;
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  return { ctx, w, h };
}
