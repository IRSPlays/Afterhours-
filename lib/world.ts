import { GUEST_TINTS, scaleOf, type Settings } from "./config";
import { KIND_NAMES, levelOf } from "./levels";
import { dist, type Vec } from "./geo";
import { mulberry32, range, type Rng } from "./rng";
import type { Booth, Crumb, Item, Monster, Room } from "./types";

const ROOM_NAMES = ["STAFF ROOM", "FIRST AID", "LOST & FOUND", "COSTUME CLOSET"];

/** A random point inside the play disc, at least `minGap` from every point in `taken`. */
function freeSpot(rng: Rng, R: number, taken: Vec[], minGap: number, rMin = 0, rMax = 0.95): Vec {
  let best: Vec = { x: 0, y: R * 0.5 };
  let bestGap = -1;
  for (let i = 0; i < 40; i++) {
    const a = rng() * Math.PI * 2;
    const r = R * Math.sqrt(range(rng, (rMin * rMin), rMax * rMax));
    const p = { x: Math.sin(a) * r, y: Math.cos(a) * r };
    const gap = taken.reduce((m, q) => Math.min(m, dist(p, q)), Infinity);
    if (gap >= minGap) return p;
    if (gap > bestGap) {
      bestGap = gap;
      best = p;
    }
  }
  return best;
}

export interface World {
  items: Item[];
  rooms: Room[];
  booths: Booth[];
}

export function generateWorld(settings: Settings, seed: number): World {
  const rng = mulberry32(seed);
  const R = settings.radius;
  const k = scaleOf(R);
  const step = 3.5 * Math.max(k, 0.45);
  const taken: Vec[] = [{ x: 0, y: 0 }];
  const items: Item[] = [];
  let n = 0;
  const id = (p: string) => `${p}${n++}`;

  // Hiding rooms, spread around the ring.
  const roomCount = R >= 35 ? 3 : R >= 18 ? 2 : 1;
  const rooms: Room[] = [];
  const base = rng() * 360;
  for (let i = 0; i < roomCount; i++) {
    const a = ((base + (i * 360) / roomCount + range(rng, -25, 25)) * Math.PI) / 180;
    const r = R * range(rng, 0.45, 0.8);
    const p = { x: Math.sin(a) * r, y: Math.cos(a) * r };
    taken.push(p);
    rooms.push({ id: id("r"), name: ROOM_NAMES[i % ROOM_NAMES.length], ...p, cost: i === 0 ? 4 : 6, unlocked: false });
  }

  const booths: Booth[] = [];
  for (let i = 0; i < (R >= 18 ? 2 : 1); i++) {
    const p = freeSpot(rng, R, taken, 14 * k, 0.25, 0.85);
    taken.push(p);
    booths.push({ id: id("b"), ...p });
  }

  // A starter trail right in front of the start so players learn instantly.
  const trail = (start: Vec, dir: number, count: number) => {
    for (let k = 0; k < count; k++) {
      const p = { x: start.x + Math.sin(dir) * k * step, y: start.y + Math.cos(dir) * k * step };
      if (Math.hypot(p.x, p.y) > R * 0.97) break;
      items.push({ id: id("c"), kind: "coin", ...p });
    }
  };
  trail({ x: 0, y: 6 * k }, rng() * 0.6 - 0.3, 4);

  // Coin trails: little breadcrumb lines that often lead to something good.
  const trails = Math.max(4, Math.round(R / (7 * k)));
  for (let i = 0; i < trails; i++) {
    const start = freeSpot(rng, R, taken, 8 * k, 0.2, 0.9);
    const dir = rng() * Math.PI * 2;
    const len = 3 + Math.floor(rng() * (k < 0.6 ? 2 : 4));
    trail(start, dir, len);
    const end = { x: start.x + Math.sin(dir) * len * step, y: start.y + Math.cos(dir) * len * step };
    taken.push(start, end);
    if (rng() < 0.5 && Math.hypot(end.x, end.y) < R * 0.95) {
      items.push({ id: id("p"), kind: rng() < 0.6 ? "battery" : "bigcoin", ...end });
    }
  }

  const loose = Math.round(R / (6 * k));
  for (let i = 0; i < loose; i++) {
    const p = freeSpot(rng, R, taken, 6 * k, 0.15, 0.95);
    taken.push(p);
    items.push({ id: id("c"), kind: "coin", ...p });
  }
  const batteries = Math.max(3, Math.round(R / (10 * k)));
  for (let i = 0; i < batteries; i++) {
    const p = freeSpot(rng, R, taken, 10 * k, 0.3, 0.95);
    taken.push(p);
    items.push({ id: id("p"), kind: "battery", ...p });
  }
  for (let i = 0; i < 3; i++) {
    const p = freeSpot(rng, R, taken, 10 * k, 0.5, 0.95);
    taken.push(p);
    items.push({ id: id("p"), kind: "bigcoin", ...p });
  }

  return { items, rooms, booths };
}

/** A point on the park's edge, as far from every player as we can find. */
export function edgeSpot(R: number, avoid: Vec[], minR = 0.75): Vec {
  let best: Vec = { x: 0, y: R };
  let bestGap = -1;
  for (let i = 0; i < 24; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = R * (minR + Math.random() * (1 - minR));
    const p = { x: Math.sin(a) * r, y: Math.cos(a) * r };
    const gap = avoid.reduce((m, q) => Math.min(m, dist(p, q)), Infinity);
    if (gap > bestGap) {
      bestGap = gap;
      best = p;
    }
  }
  return best;
}

/** The level's monsters. `count` is the lobby's choice; Level 4 always has at least one Runner. */
export function makeMonsters(count: number, level = 3): Monster[] {
  const kinds = levelOf(level).monsters;
  return Array.from({ length: Math.max(1, count) + (level === 2 || level === 1 ? 1 : 0) }, (_, i) => ({
    id: `m${level}_${i}`,
    kind: kinds[i % kinds.length],
    name: KIND_NAMES[kinds[i % kinds.length]][i % 5],
    tint: GUEST_TINTS[i % GUEST_TINTS.length],
    x: 0,
    y: 0,
    facing: 0,
    state: "away" as const,
    target: null,
    lit: 0,
    grab: 0,
    wx: 0,
    wy: 0,
    respawnAt: 0,
  }));
}

// ---------------------------------------------------------------- mapped layouts (indoor / obstacles)

type P3 = { x: number; y: number; z: number };
const asP = (c: Crumb): P3 => ({ x: c[0], y: c[1], z: c[2] });

/** The walked spot farthest from everything in `avoid` (sampled), for tickets, exits, guests. */
export function crumbSpot(crumbs: Crumb[], avoid: Vec[], samples = 40): P3 {
  let best = asP(crumbs[0]);
  let bestGap = -1;
  for (let i = 0; i < samples; i++) {
    const c = asP(crumbs[Math.floor(Math.random() * crumbs.length)]);
    const gap = avoid.reduce((m, q) => Math.min(m, dist(c, q)), Infinity);
    if (gap > bestGap) {
      bestGap = gap;
      best = c;
    }
  }
  return best;
}

export const randomCrumb = (crumbs: Crumb[]) => asP(crumbs[Math.floor(Math.random() * crumbs.length)]);

export function nearestZ(crumbs: Crumb[], p: Vec) {
  let best = 0, bd = Infinity;
  for (const c of crumbs) {
    const d = (c[0] - p.x) ** 2 + (c[1] - p.y) ** 2;
    if (d < bd) {
      bd = d;
      best = c[2];
    }
  }
  return best;
}

/** Build the level only on spots people actually walked, so everything is reachable. */
/** Hiding rooms per level (a locked door you buy open; monsters can't come in). */
const LEVEL_ROOMS = [
  ["MAINTENANCE", "VENT ROOM", "BOILER ROOM"],
  ["DRY ALCOVE", "OLD CAMP", "LAMP ROOM"],
  ["ATTENDANT BOOTH", "STAIRWELL", "LIFT LOBBY"],
  ["STAFF ROOM", "FIRST AID", "LOST & FOUND"],
  ["SAFE ROOM", "PANIC ROOM", "CLOSET"],
];

/**
 * Build a level only on spots people actually walked, so everything is reachable.
 * `level`: which level's furniture (prize booths on Level 3, pay machines on Level 2). `lift`: kept clear.
 */
export function generateFromCrumbs(crumbs: Crumb[], seed: number, level = 3, need = 3, lift?: Vec): World & { radius: number } {
  const L = levelOf(level);
  const rng = mulberry32(seed);
  const pts = crumbs.map(asP);
  const radius = Math.max(6, Math.min(90, Math.max(...pts.map((p) => Math.hypot(p.x, p.y))) + 2));
  const used = new Set<number>();
  const taken: Vec[] = [{ x: 0, y: 0 }, ...(lift ? [lift] : [])];
  const items: Item[] = [];
  let n = 0;
  const id = (p: string) => `${p}${n++}`;

  const far = (minGap: number, avoidStart = 0): number => {
    let bi = -1, bg = -1;
    for (let k = 0; k < 60; k++) {
      const i = Math.floor(rng() * pts.length);
      if (used.has(i)) continue;
      if (Math.hypot(pts[i].x, pts[i].y) < avoidStart) continue;
      const g = taken.reduce((m, q) => Math.min(m, dist(pts[i], q)), Infinity);
      if (g >= minGap) return i;
      if (g > bg) {
        bg = g;
        bi = i;
      }
    }
    if (bi >= 0) return bi;
    // random tries all failed: take the best unused spot anywhere (ignoring avoidStart), or none
    for (let i = 0; i < pts.length; i++) {
      if (used.has(i)) continue;
      const g = taken.reduce((m, q) => Math.min(m, dist(pts[i], q)), Infinity);
      if (g > bg) {
        bg = g;
        bi = i;
      }
    }
    return bi; // -1 = every spot is used: skip this spawn
  };
  const claim = (i: number) => {
    used.add(i);
    taken.push(pts[i]);
    return pts[i];
  };

  const rooms: Room[] = [];
  const roomCount = radius >= 30 ? 3 : radius >= 12 ? 2 : 1;
  for (let i = 0; i < roomCount; i++) {
    const ri = far(radius * 0.6, radius * 0.3);
    if (ri < 0) break;
    const p = claim(ri);
    rooms.push({ id: id("r"), name: LEVEL_ROOMS[L.n][i], ...p, cost: i === 0 ? 4 : 6, unlocked: false });
  }
  const booths: Booth[] = [];
  if (L.rule === "party") {
    for (let i = 0; i < (radius >= 12 ? 2 : 1); i++) {
      const bi = far(radius * 0.5, radius * 0.2);
      if (bi >= 0) booths.push({ id: id("b"), ...claim(bi) });
    }
  } else if (L.rule === "machines") {
    // one pay machine per ticket needed, plus a spare, spread apart
    for (let i = 0; i < need + 1; i++) {
      const bi = far(radius * 0.4, radius * 0.25);
      if (bi >= 0) booths.push({ id: id("b"), kind: "pay", ...claim(bi) });
    }
  }
  // Survival items first, so a small map still gets them.
  const place = (kind: Item["kind"], gap: number, avoid: number) => {
    const i = far(gap, avoid);
    if (i < 0) return;
    const p = claim(i);
    items.push({ id: id("p"), kind, x: p.x, y: p.y, z: p.z });
  };
  for (let i = 0; i < Math.max(2, Math.round(pts.length / 25)); i++) place("battery", 3, radius * 0.3);
  for (let i = 0; i < 2; i++) place("bigcoin", 3, radius * 0.4);

  // Coin trails hop along neighbouring walked spots, so they follow real walkways.
  const trail = (start: number, len: number) => {
    if (start < 0 || used.has(start)) return -1;
    let cur = start;
    let dir: Vec | null = null;
    let last = -1;
    for (let k = 0; k < len; k++) {
      const p = claim(cur);
      items.push({ id: id("c"), kind: "coin", x: p.x, y: p.y, z: p.z });
      last = cur;
      let next = -1, score = Infinity;
      for (let j = 0; j < pts.length; j++) {
        if (used.has(j)) continue;
        const d = dist(pts[j], p);
        if (d < 0.9 || d > 2.8) continue;
        const v = { x: (pts[j].x - p.x) / d, y: (pts[j].y - p.y) / d };
        const turn = dir ? 1 - (v.x * dir.x + v.y * dir.y) : 0;
        const sc = Math.abs(d - 1.6) + turn * 1.5;
        if (sc < score) {
          score = sc;
          next = j;
        }
      }
      if (next < 0) break;
      dir = { x: (pts[next].x - p.x) / dist(pts[next], p), y: (pts[next].y - p.y) / dist(pts[next], p) };
      cur = next;
    }
    return last;
  };
  // starter trail: begins a couple of metres from the start spot
  let s0 = pts.findIndex((p) => Math.hypot(p.x, p.y) > 2 && Math.hypot(p.x, p.y) < 5);
  if (s0 < 0 || used.has(s0)) s0 = far(2);
  trail(s0, 4);
  const trails = Math.max(3, Math.round(pts.length / 14));
  for (let t = 0; t < trails; t++) {
    const end = trail(far(3, 1.5), 3 + Math.floor(rng() * 3));
    if (end >= 0 && rng() < 0.5) {
      // a reward waiting at the end of some trails
      const near = pts.findIndex((p, j) => !used.has(j) && dist(p, pts[end]) < 2.5);
      if (near >= 0) {
        const p = claim(near);
        items.push({ id: id("p"), kind: rng() < 0.6 ? "battery" : "bigcoin", x: p.x, y: p.y, z: p.z });
      }
    }
  }
  const loose = Math.round(pts.length / 10);
  for (let i = 0; i < loose; i++) place("coin", 1.8, 1);
  return { items, rooms, booths, radius };
}
