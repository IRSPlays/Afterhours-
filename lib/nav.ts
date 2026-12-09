// Monster pathfinding. Runs on the host only (inside the sim).
//
// MAPPED PARKS: every walked spot (crumb) is a node; spots close enough to walk between are linked.
// A* finds the shortest route along the walkways, so monsters go around tables, ball pits and play
// structures instead of straight through them. The route is then smoothed: a monster heads for the
// farthest route point it can reach in a straight line without leaving walked ground, so it moves
// naturally instead of zig-zagging from spot to spot.
//
// OPEN AREAS (no map): there is nothing to walk around except unlocked rooms (sanctuaries), so
// monsters go straight, and swing around a room's edge when it's in the way.
import type { Vec } from "./geo";
import type { Crumb } from "./types";

/** Two walked spots this close are walkable between (crumbs are dropped ~0.9–1.4 m apart). */
const LINK = 2.0;
/** A point within this distance of a walked spot counts as walkable ground (for shortcuts). */
const ON_GROUND = 1.25;
const CELL = 2;

interface Graph {
  src: Crumb[];
  n: number;
  /** neighbours of each node, with the distance */
  adj: { to: number; d: number }[][];
  cells: Map<number, number[]>;
}

let graph: Graph | null = null;
const key = (cx: number, cy: number) => (cx + 4096) * 8192 + (cy + 4096);

function build(crumbs: Crumb[]): Graph {
  const cells = new Map<number, number[]>();
  crumbs.forEach((c, i) => {
    const k = key(Math.floor(c[0] / CELL), Math.floor(c[1] / CELL));
    const a = cells.get(k);
    if (a) a.push(i);
    else cells.set(k, [i]);
  });
  const adj: { to: number; d: number }[][] = crumbs.map(() => []);
  const link = (i: number, j: number, d: number) => {
    adj[i].push({ to: j, d });
    adj[j].push({ to: i, d });
  };
  for (let i = 0; i < crumbs.length; i++) {
    const [x, y] = crumbs[i];
    const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
    for (let a = -1; a <= 1; a++)
      for (let b = -1; b <= 1; b++)
        for (const j of cells.get(key(cx + a, cy + b)) ?? []) {
          if (j <= i) continue;
          const d = Math.hypot(crumbs[j][0] - x, crumbs[j][1] - y);
          if (d <= LINK) link(i, j, d);
        }
  }
  // Join islands: a walkway walked in two goes, or a gap in the trail, mustn't strand a monster.
  // Repeatedly link the closest pair of nodes between the first island and any other (up to 4 m apart).
  const comp = new Int32Array(crumbs.length).fill(-1);
  const label = () => {
    comp.fill(-1);
    let c = 0;
    for (let i = 0; i < crumbs.length; i++) {
      if (comp[i] >= 0) continue;
      const st = [i];
      comp[i] = c;
      while (st.length) {
        const u = st.pop()!;
        for (const e of adj[u]) if (comp[e.to] < 0) (comp[e.to] = c), st.push(e.to);
      }
      c++;
    }
    return c;
  };
  for (let guard = 0; guard < 30 && label() > 1; guard++) {
    let best = { i: -1, j: -1, d: 4 };
    for (let i = 0; i < crumbs.length; i++) {
      if (comp[i] !== 0) continue;
      for (let j = 0; j < crumbs.length; j++) {
        if (comp[j] === 0) continue;
        const d = Math.hypot(crumbs[j][0] - crumbs[i][0], crumbs[j][1] - crumbs[i][1]);
        if (d < best.d) best = { i, j, d };
      }
    }
    if (best.i < 0) break; // the rest are really separate areas
    link(best.i, best.j, best.d);
  }
  return { src: crumbs, n: crumbs.length, adj, cells };
}

function getGraph(crumbs: Crumb[]) {
  if (!graph || graph.src !== crumbs || graph.n !== crumbs.length) graph = build(crumbs);
  return graph;
}

function nearestNode(g: Graph, crumbs: Crumb[], p: Vec, blocked?: (i: number) => boolean) {
  const cx = Math.floor(p.x / CELL), cy = Math.floor(p.y / CELL);
  let best = -1, bd = Infinity;
  for (let r = 1; r <= 64 && best < 0; r *= 2)
    for (let a = -r; a <= r; a++)
      for (let b = -r; b <= r; b++)
        for (const i of g.cells.get(key(cx + a, cy + b)) ?? []) {
          if (blocked?.(i)) continue;
          const d = (crumbs[i][0] - p.x) ** 2 + (crumbs[i][1] - p.y) ** 2;
          if (d < bd) (bd = d), (best = i);
        }
  return best;
}

/** Is p on walked ground? */
function onGround(g: Graph, crumbs: Crumb[], x: number, y: number) {
  const cx = Math.floor(x / CELL), cy = Math.floor(y / CELL);
  const r2 = ON_GROUND * ON_GROUND;
  for (let a = -1; a <= 1; a++)
    for (let b = -1; b <= 1; b++)
      for (const i of g.cells.get(key(cx + a, cy + b)) ?? []) if ((crumbs[i][0] - x) ** 2 + (crumbs[i][1] - y) ** 2 < r2) return true;
  return false;
}

/** Can you walk from a to b in a straight line without leaving walked ground? */
function straightOk(g: Graph, crumbs: Crumb[], a: Vec, b: Vec) {
  const d = Math.hypot(b.x - a.x, b.y - a.y);
  const n = Math.ceil(d / 0.4);
  for (let i = 1; i < n; i++) {
    const k = i / n;
    if (!onGround(g, crumbs, a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k)) return false;
  }
  return true;
}

// ---------------------------------------------------------------- A*

class Heap {
  private k: number[] = [];
  private v: number[] = [];
  get size() {
    return this.k.length;
  }
  push(item: number, pri: number) {
    const k = this.k, v = this.v;
    k.push(pri);
    v.push(item);
    let i = k.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (k[p] <= k[i]) break;
      [k[p], k[i]] = [k[i], k[p]];
      [v[p], v[i]] = [v[i], v[p]];
      i = p;
    }
  }
  pop() {
    const k = this.k, v = this.v;
    const top = v[0];
    const lk = k.pop()!, lv = v.pop()!;
    if (k.length) {
      k[0] = lk;
      v[0] = lv;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1, r = l + 1;
        let m = i;
        if (l < k.length && k[l] < k[m]) m = l;
        if (r < k.length && k[r] < k[m]) m = r;
        if (m === i) break;
        [k[m], k[i]] = [k[i], k[m]];
        [v[m], v[i]] = [v[i], v[m]];
        i = m;
      }
    }
    return top;
  }
}

/**
 * Shortest route between two nodes. If the goal can't be reached (a separate area, or behind a
 * sanctuary), returns the route to the reachable node closest to it.
 */
function astar(g: Graph, crumbs: Crumb[], from: number, to: number, blocked: (i: number) => boolean): number[] {
  const n = g.n;
  const gs = new Float64Array(n).fill(Infinity);
  const prev = new Int32Array(n).fill(-1);
  const closed = new Uint8Array(n);
  const h = (i: number) => Math.hypot(crumbs[i][0] - crumbs[to][0], crumbs[i][1] - crumbs[to][1]);
  const open = new Heap();
  gs[from] = 0;
  open.push(from, h(from));
  let best = from, bestH = h(from);
  while (open.size) {
    const u = open.pop();
    if (closed[u]) continue;
    closed[u] = 1;
    const hu = h(u);
    if (hu < bestH) (bestH = hu), (best = u);
    if (u === to) break;
    for (const e of g.adj[u]) {
      if (closed[e.to] || blocked(e.to)) continue;
      const ng = gs[u] + e.d;
      if (ng < gs[e.to]) {
        gs[e.to] = ng;
        prev[e.to] = u;
        open.push(e.to, ng + h(e.to));
      }
    }
  }
  const end = closed[to] ? to : best;
  const path: number[] = [];
  for (let u = end; u >= 0; u = prev[u]) path.push(u);
  return path.reverse();
}

// ---------------------------------------------------------------- per-monster routes

export interface Keepout {
  x: number;
  y: number;
  r: number;
}

interface Route {
  path: number[];
  /** index of the next route point to head for */
  i: number;
  goal: Vec;
  at: number;
  /** progress check, to notice being stuck */
  chk: Vec;
  chkAt: number;
}

const routes = new Map<string, Route>();

export function forgetRoute(id: string) {
  routes.delete(id);
}

/** Drop all routes (new game). */
export function resetNav() {
  routes.clear();
  graph = null;
}

/**
 * Where should this monster head right now to get to `goal`? Returns a point to walk straight
 * towards this tick (a route point, or the goal itself once there's a clear straight line).
 */
export function steer(id: string, me: Vec, goal: Vec, crumbs: Crumb[], keepouts: Keepout[], t: number): Vec {
  if (crumbs.length < 2) return steerOpen(me, goal, keepouts);
  const g = getGraph(crumbs);
  const blocked = (i: number) => keepouts.some((k) => (crumbs[i][0] - k.x) ** 2 + (crumbs[i][1] - k.y) ** 2 < k.r * k.r);

  let r = routes.get(id);
  const moved = r ? Math.hypot(goal.x - r.goal.x, goal.y - r.goal.y) : Infinity;
  // re-plan: new goal, the goal moved off the end of the route, every second or so, or stuck
  const stuck = r && t - r.chkAt > 2 && Math.hypot(me.x - r.chk.x, me.y - r.chk.y) < 0.35;
  if (!r || moved > 1.5 || t - r.at > 1.2 || r.i >= r.path.length || stuck) {
    const a = nearestNode(g, crumbs, me, blocked);
    const b = nearestNode(g, crumbs, goal, blocked);
    if (a < 0 || b < 0) return steerOpen(me, goal, keepouts);
    const path = astar(g, crumbs, a, b, blocked);
    r = { path, i: 0, goal: { ...goal }, at: t, chk: { ...me }, chkAt: t };
    // if stuck, skip ahead a point: the nearest node was probably behind a corner
    if (stuck && path.length > 1) r.i = 1;
    routes.set(id, r);
  }
  if (t - r.chkAt > 2) (r.chk = { ...me }), (r.chkAt = t);

  const P = (k: number) => ({ x: crumbs[r!.path[k]][0], y: crumbs[r!.path[k]][1] });
  // reached the next point: move on
  while (r.i < r.path.length - 1 && Math.hypot(P(r.i).x - me.x, P(r.i).y - me.y) < 0.7) r.i++;
  // shortcut: the farthest point ahead (up to 6) that's a straight walk on walked ground
  let aim = r.i;
  for (let k = Math.min(r.path.length - 1, r.i + 6); k > r.i; k--)
    if (straightOk(g, crumbs, me, P(k))) {
      aim = k;
      break;
    }
  r.i = aim;
  // near the end of the route and the goal is in clear view: go straight for it
  if (r.i >= r.path.length - 2 && straightOk(g, crumbs, me, goal)) return { ...goal };
  return P(r.i);
}

/** No map: straight at the goal, swinging around any sanctuary in the way. */
function steerOpen(me: Vec, goal: Vec, keepouts: Keepout[]): Vec {
  const dx = goal.x - me.x, dy = goal.y - me.y;
  const L = Math.hypot(dx, dy) || 1;
  for (const k of keepouts) {
    // closest point of the straight line to the room's centre
    const tt = Math.max(0, Math.min(1, ((k.x - me.x) * dx + (k.y - me.y) * dy) / (L * L)));
    const cx = me.x + dx * tt - k.x, cy = me.y + dy * tt - k.y;
    const d = Math.hypot(cx, cy);
    if (d >= k.r || tt <= 0 || tt >= 1) continue;
    // aim for a point just outside the room, on the side the line passes
    const nx = d > 0.01 ? cx / d : -dy / L, ny = d > 0.01 ? cy / d : dx / L;
    return { x: k.x + nx * (k.r + 1), y: k.y + ny * (k.r + 1) };
  }
  return { ...goal };
}
