// The house map, version 2. Version 1 was only "crumbs": a dot dropped every ~1 m wherever someone walked.
// Version 2 keeps the walk itself (ordered trails with times, so a stretch of it can be moved later) and
// what the house is made of: rooms, walls, doors and tagged spots (hiding spots, stairs, furniture,
// no-go zones). The crumbs the game already uses (spawns, paths, walls guessed from where nobody walked)
// are made from the trails, so everything that worked on crumbs keeps working.
//
// All positions are metres from the calibration spot (the Lift by default): +x east-ish, +y toward the
// landmark everyone aims at when calibrating. z is the floor height (stairs, a second floor).
import type { Crumb } from "./types";

export type P2 = [number, number];
/** x, y, z, seconds since the walk started */
export type TrailPt = [number, number, number, number];

export interface Trail {
  id: string;
  /** who walked it (a player name), or "drawn" for a path added by hand */
  who?: string;
  pts: TrailPt[];
  drawn?: boolean;
}

export interface HouseRoom {
  id: string;
  name: string;
  /** corners, in order */
  outline: P2[];
}

export interface Wall {
  id: string;
  a: P2;
  b: P2;
}

export interface Door {
  id: string;
  x: number;
  y: number;
  /** the direction you walk through it, degrees (0 = +y) */
  a: number;
  /** width, metres */
  w: number;
}

export type TagKind = "hide" | "stairs" | "furniture" | "nogo" | "deadend";

export interface Tag {
  id: string;
  kind: TagKind;
  x: number;
  y: number;
  z?: number;
  /** size of an area (furniture, no-go, stairs), metres; a point when missing */
  w?: number;
  h?: number;
  /** turn of the area, degrees */
  a?: number;
  name?: string;
}

/** What the house is made of: what every phone needs to play (no trails). */
export interface Layout {
  rooms: HouseRoom[];
  walls: Wall[];
  doors: Door[];
  tags: Tag[];
}

export interface House extends Layout {
  v: 2;
  trails: Trail[];
  /** step length learnt for the phone that walked it, metres (M2) */
  stride?: number;
  /** the house's main direction, degrees (straight-wall snap, M2) */
  angle?: number;
}

export const TAG_INFO: Record<TagKind, { label: string; color: string; icon: string }> = {
  hide: { label: "HIDING SPOT", color: "#7fd8ff", icon: "◐" },
  stairs: { label: "STAIRS", color: "#ff8a3a", icon: "≡" },
  furniture: { label: "FURNITURE", color: "#c9a35a", icon: "▣" },
  nogo: { label: "NO-GO ZONE", color: "#ff3a5a", icon: "⊘" },
  deadend: { label: "DEAD END", color: "#9a9a9a", icon: "⊣" },
};

export const emptyLayout = (): Layout => ({ rooms: [], walls: [], doors: [], tags: [] });
export const emptyHouse = (): House => ({ v: 2, trails: [], ...emptyLayout() });

export const uid = () => Math.random().toString(36).slice(2, 9);
const r2 = (v: number) => Math.round(v * 100) / 100;
const r1 = (v: number) => Math.round(v * 10) / 10;

/** Two dots further apart than this weren't walked in one go (a recalibration, a gap in tracking). */
const JUMP = 2.6;

/**
 * A version-1 map (dots only) as a version-2 house. The dots were dropped in the order people walked,
 * so consecutive dots close together are joined into trails; a jump starts a new trail.
 */
export function houseFromCrumbs(crumbs: Crumb[]): House {
  const h = emptyHouse();
  let cur: TrailPt[] = [];
  const flush = () => {
    if (cur.length) h.trails.push({ id: uid(), who: "old map", pts: cur });
    cur = [];
  };
  crumbs.forEach((c, i) => {
    const prev = cur[cur.length - 1];
    if (prev && Math.hypot(c[0] - prev[0], c[1] - prev[1]) > JUMP) flush();
    cur.push([c[0], c[1], c[2] ?? 0, i]);
  });
  flush();
  return h;
}

/** Split one player's recorded walk wherever it jumps (recalibrated, or tracking skipped). */
export function trailsFromWalk(who: string, walk: TrailPt[]): Trail[] {
  const out: Trail[] = [];
  let cur: TrailPt[] = [];
  for (const p of walk) {
    const prev = cur[cur.length - 1];
    if (prev && Math.hypot(p[0] - prev[0], p[1] - prev[1]) > JUMP) {
      if (cur.length > 1) out.push({ id: uid(), who, pts: cur });
      cur = [];
    }
    cur.push(p);
  }
  if (cur.length > 1) out.push({ id: uid(), who, pts: cur });
  return out;
}

/**
 * The game's dots from the trails: every ~`gap` m along each trail, skipping spots already covered
 * (the same rule as dropping them live). Grows the gap if it would be more than `max`.
 */
export function crumbsFromHouse(h: House, max: number, keep: Crumb[] = []): Crumb[] {
  for (let gap = 0.9; gap < 4; gap += 0.25) {
    const out: Crumb[] = [...keep];
    const near = (x: number, y: number) => {
      for (const c of out) if ((c[0] - x) ** 2 + (c[1] - y) ** 2 < gap * gap) return true;
      return false;
    };
    for (const t of h.trails) {
      let last: TrailPt | null = null;
      for (const p of t.pts) {
        // walk along the segment so a long straight stretch still gets dots
        if (last) {
          const d = Math.hypot(p[0] - last[0], p[1] - last[1]);
          const n = Math.floor(d / (gap * 0.5));
          for (let k = 1; k <= n; k++) {
            const f = k / (n + 1);
            const x = last[0] + (p[0] - last[0]) * f, y = last[1] + (p[1] - last[1]) * f;
            if (!near(x, y)) out.push([r2(x), r2(y), r2(last[2] + (p[2] - last[2]) * f)]);
          }
        }
        if (!near(p[0], p[1])) out.push([r2(p[0]), r2(p[1]), r2(p[2])]);
        last = p;
      }
    }
    if (out.length <= max) return out;
  }
  return keep.slice(0, max);
}

/** Thin a trail for saving and sending: a point every `step` m (and always the corners, where it turns). */
export function thinTrail(pts: TrailPt[], step = 0.3): TrailPt[] {
  if (pts.length < 3) return pts.map((p) => [r2(p[0]), r2(p[1]), r2(p[2]), r1(p[3])]);
  const out: TrailPt[] = [pts[0]];
  for (let i = 1; i < pts.length - 1; i++) {
    const a = out[out.length - 1], p = pts[i], n = pts[i + 1];
    const far = Math.hypot(p[0] - a[0], p[1] - a[1]) >= step;
    const turn = Math.abs(Math.atan2(n[1] - p[1], n[0] - p[0]) - Math.atan2(p[1] - a[1], p[0] - a[0]));
    if (far || (turn > 0.6 && turn < 2 * Math.PI - 0.6 && Math.hypot(p[0] - a[0], p[1] - a[1]) > 0.12)) out.push(p);
  }
  out.push(pts[pts.length - 1]);
  return out.map((p) => [r2(p[0]), r2(p[1]), r2(p[2]), r1(p[3])]);
}

export const layoutOf = (h: House): Layout => ({ rooms: h.rooms, walls: h.walls, doors: h.doors, tags: h.tags });

export interface HouseStats {
  /** metres walked, all trails */
  walked: number;
  /** floor area people actually walked on, m² (1 m cells within reach of a dot) */
  area: number;
  /** width × depth of the whole map, metres */
  size: P2;
  rooms: number;
  doors: number;
  hides: number;
  floors: number;
}

export function houseStats(h: House, crumbs: Crumb[]): HouseStats {
  let walked = 0;
  for (const t of h.trails) for (let i = 1; i < t.pts.length; i++) walked += Math.hypot(t.pts[i][0] - t.pts[i - 1][0], t.pts[i][1] - t.pts[i - 1][1]);
  const cells = new Set<string>();
  for (const c of crumbs) for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) {
    const x = Math.floor(c[0]) + a, y = Math.floor(c[1]) + b;
    if (Math.hypot(x + 0.5 - c[0], y + 0.5 - c[1]) < 1.0) cells.add(`${x},${y}`);
  }
  const b = bounds(h, crumbs);
  const zs = new Set(crumbs.map((c) => Math.round((c[2] ?? 0) / 2.2)));
  return {
    walked: Math.round(walked),
    area: cells.size,
    size: [Math.round(b.x1 - b.x0), Math.round(b.y1 - b.y0)],
    rooms: h.rooms.length,
    doors: h.doors.length,
    hides: h.tags.filter((t) => t.kind === "hide").length,
    floors: Math.max(1, zs.size),
  };
}

export function bounds(h: Partial<Layout> & { trails?: Trail[] }, crumbs: Crumb[], extra: { x: number; y: number }[] = []) {
  let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
  const add = (x: number, y: number) => {
    x0 = Math.min(x0, x); y0 = Math.min(y0, y); x1 = Math.max(x1, x); y1 = Math.max(y1, y);
  };
  for (const c of crumbs) add(c[0], c[1]);
  for (const t of h.trails ?? []) for (const p of t.pts) add(p[0], p[1]);
  for (const r of h.rooms ?? []) for (const p of r.outline) add(p[0], p[1]);
  for (const w of h.walls ?? []) { add(w.a[0], w.a[1]); add(w.b[0], w.b[1]); }
  for (const t of h.tags ?? []) add(t.x, t.y);
  for (const e of extra) add(e.x, e.y);
  if (x0 === Infinity) return { x0: -3, y0: -3, x1: 3, y1: 3 };
  return { x0, y0, x1, y1 };
}

// ------------------------------------------------------------------ cleaning what comes in

const num = (v: unknown, lim = 500) => (typeof v === "number" && Number.isFinite(v) ? Math.max(-lim, Math.min(lim, v)) : 0);
const str = (v: unknown, n = 24) => (typeof v === "string" ? v.slice(0, n) : "");
const arr = <T>(v: unknown, n: number, f: (x: unknown) => T | null): T[] => (Array.isArray(v) ? v.slice(0, n).map(f).filter((x): x is T => x !== null) : []);
const p2 = (v: unknown): P2 | null => (Array.isArray(v) && v.length >= 2 ? [num(v[0]), num(v[1])] : null);
const obj = (v: unknown) => (v && typeof v === "object" ? (v as Record<string, unknown>) : null);
const TAGS: TagKind[] = ["hide", "stairs", "furniture", "nogo", "deadend"];

/** A house from anywhere (a saved file, another phone): only sane numbers and sizes get through. */
export function cleanHouse(v: unknown): House {
  const o = obj(v);
  if (!o) return emptyHouse();
  return {
    v: 2,
    trails: arr(o.trails, 200, (t) => {
      const q = obj(t);
      if (!q) return null;
      const pts = arr(q.pts, 20000, (p) => (Array.isArray(p) && p.length >= 2 ? ([num(p[0]), num(p[1]), num(p[2], 50), num(p[3], 1e6)] as TrailPt) : null));
      return pts.length ? { id: str(q.id, 12) || uid(), who: str(q.who) || undefined, pts, drawn: q.drawn === true || undefined } : null;
    }),
    rooms: arr(o.rooms, 60, (r) => {
      const q = obj(r);
      const outline = q ? arr(q.outline, 64, p2) : [];
      return q && outline.length >= 3 ? { id: str(q.id, 12) || uid(), name: str(q.name).toUpperCase() || "ROOM", outline } : null;
    }),
    walls: arr(o.walls, 600, (w) => {
      const q = obj(w);
      const a = q && p2(q.a), b = q && p2(q.b);
      return q && a && b ? { id: str(q.id, 12) || uid(), a, b } : null;
    }),
    doors: arr(o.doors, 120, (d) => {
      const q = obj(d);
      return q ? { id: str(q.id, 12) || uid(), x: num(q.x), y: num(q.y), a: num(q.a, 360), w: Math.max(0.5, Math.min(3, num(q.w) || 0.9)) } : null;
    }),
    tags: arr(o.tags, 300, (t) => {
      const q = obj(t);
      if (!q || !TAGS.includes(q.kind as TagKind)) return null;
      const tag: Tag = { id: str(q.id, 12) || uid(), kind: q.kind as TagKind, x: num(q.x), y: num(q.y) };
      if (typeof q.z === "number") tag.z = num(q.z, 50);
      if (typeof q.w === "number") tag.w = Math.max(0.2, Math.min(20, q.w));
      if (typeof q.h === "number") tag.h = Math.max(0.2, Math.min(20, q.h));
      if (typeof q.a === "number") tag.a = num(q.a, 360);
      if (typeof q.name === "string") tag.name = str(q.name);
      return tag;
    }),
    stride: typeof o.stride === "number" && o.stride > 0.3 && o.stride < 1.2 ? o.stride : undefined,
    angle: typeof o.angle === "number" ? num(o.angle, 360) : undefined,
  };
}

export const cleanCrumbs = (v: unknown, max = 2000): Crumb[] => arr(v, max, (c) => (Array.isArray(c) && c.length >= 2 ? ([num(c[0]), num(c[1]), num(c[2], 50)] as Crumb) : null));
export const cleanLayout = (v: unknown): Layout => layoutOf(cleanHouse(v));
