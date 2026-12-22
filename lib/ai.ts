// Monster brains (host only). Every monster on every level uses the same senses and states; the kinds
// differ by the numbers in MONSTER_PROPS (lib/levels.ts).
//
// Senses
//   sight    needs a clear line: the walked map says where the walls are (anything nobody walked)
//   hearing  footsteps (walking speed), real voices (the players' microphones), lures; goes through walls
//   special  the Bacteria only sees movement, the Headlights see light from far, Crawlers wait on the ceiling
// States
//   roam → investigate (heard something: goes there) → hunt (sees you) → search (looks around where it
//   lost you) → roam. A director paces it all: it calls a monster off after a long chase, and sends one
//   toward the team after a long quiet.
import { dist, moveToward, bearing, angleDiff, type Vec } from "./geo";
import { GRAB_TIME, LIGHT_CONE, POP_RESPAWN, tune, type Tune } from "./config";
import { MONSTER_PROPS } from "./levels";
import { steer, forgetRoute } from "./nav";
import { nearestZ } from "./world";
import type { Crumb, GameEvent, GameState, Monster, Player } from "./types";

// ------------------------------------------------------------------ walls from the walked map

const CELL = 0.3;
const REACH = 0.6; // a spot counts as open floor within this of where someone walked

class Walls {
  key = "";
  x0 = 0;
  y0 = 0;
  w = 0;
  h = 0;
  open = new Uint8Array(0);
  zs = new Float32Array(0);

  build(crumbs: Crumb[]) {
    const key = `${crumbs.length}:${crumbs[0]?.[0]}:${crumbs[crumbs.length - 1]?.[1]}`;
    if (key === this.key) return;
    this.key = key;
    if (!crumbs.length) {
      this.w = this.h = 0;
      return;
    }
    let x0 = Infinity, y0 = Infinity, x1 = -Infinity, y1 = -Infinity;
    for (const c of crumbs) {
      x0 = Math.min(x0, c[0]);
      y0 = Math.min(y0, c[1]);
      x1 = Math.max(x1, c[0]);
      y1 = Math.max(y1, c[1]);
    }
    this.x0 = x0 - 1;
    this.y0 = y0 - 1;
    this.w = Math.ceil((x1 - x0 + 2) / CELL) + 1;
    this.h = Math.ceil((y1 - y0 + 2) / CELL) + 1;
    this.open = new Uint8Array(this.w * this.h);
    this.zs = new Float32Array(this.w * this.h);
    const r = Math.ceil(REACH / CELL);
    for (const c of crumbs) {
      const cx = Math.floor((c[0] - this.x0) / CELL), cy = Math.floor((c[1] - this.y0) / CELL);
      for (let dy = -r; dy <= r; dy++)
        for (let dx = -r; dx <= r; dx++) {
          const x = cx + dx, y = cy + dy;
          if (x < 0 || y < 0 || x >= this.w || y >= this.h) continue;
          if ((dx * dx + dy * dy) * CELL * CELL > REACH * REACH) continue;
          this.open[y * this.w + x] = 1;
          this.zs[y * this.w + x] = c[2];
        }
    }
  }

  private at(x: number, y: number) {
    const cx = Math.floor((x - this.x0) / CELL), cy = Math.floor((y - this.y0) / CELL);
    if (cx < 0 || cy < 0 || cx >= this.w || cy >= this.h) return -1;
    return cy * this.w + cx;
  }

  /** Is there a clear line between a and b (no unwalked spot in between, same floor)? */
  see(a: Vec & { z?: number }, b: Vec & { z?: number }) {
    if (!this.w) return true; // no map (circle layout): open ground
    if (Math.abs((a.z ?? 0) - (b.z ?? 0)) > 1.6) return false; // another floor
    const d = dist(a, b);
    const n = Math.ceil(d / 0.25);
    for (let i = 1; i < n; i++) {
      const k = i / n;
      const c = this.at(a.x + (b.x - a.x) * k, a.y + (b.y - a.y) * k);
      if (c < 0 || !this.open[c]) return false;
    }
    return true;
  }
}

export const walls = new Walls();

// ------------------------------------------------------------------ host-only memory

const prev = new Map<string, { x: number; y: number }>();
const vel = new Map<string, { x: number; y: number }>();
const huntFor = new Map<string, number>();
const coolUntil = new Map<string, number>();
let lastHunt = 0;
/** Level 2: each car's loop, and which corner of it it's driving to */
const loops = new Map<string, { pts: Vec[]; i: number }>();
/** Level 2: when each player was last in a beam (Player.expose drains once they're out of it) */
export const beamedAt = new Map<string, number>();
/** Level 4: when a Runner may next change its mind about who to chase */
const switchAt = new Map<string, number>();

export function resetAI() {
  prev.clear();
  vel.clear();
  huntFor.clear();
  coolUntil.clear();
  loops.clear();
  beamedAt.clear();
  switchAt.clear();
  lastHunt = 0;
}

/** Walking speed, standing-still time, velocity and loudness for every player (call once per tick). */
export function trackPlayers(s: GameState, dt: number) {
  for (const p of Object.values(s.players)) {
    const q = prev.get(p.id);
    prev.set(p.id, { x: p.x, y: p.y });
    if (!q || dt <= 0) continue;
    const vx = (p.x - q.x) / dt, vy = (p.y - q.y) / dt;
    const v = Math.min(4, Math.hypot(vx, vy));
    const a = Math.min(1, dt * 2.5);
    p.speed = (p.speed ?? 0) + (v - (p.speed ?? 0)) * a;
    p.still = p.speed < 0.25 ? (p.still ?? 0) + dt : 0;
    const old = vel.get(p.id) ?? { x: 0, y: 0 };
    vel.set(p.id, { x: old.x + (vx - old.x) * a, y: old.y + (vy - old.y) * a });
    // creeping is silent; a normal walk isn't; a crystal rattles as you go
    const steps = Math.min(0.8, Math.max(0, p.speed - 0.45) * 1.15);
    const voice = s.settings.mic ? p.noise ?? 0 : 0;
    const rattle = p.carry === "crystal" && p.speed > 0.35 ? 0.15 : 0;
    p.loud = r2(Math.min(1, Math.max(steps + rattle, voice)));
  }
}

// ------------------------------------------------------------------ helpers

type Emit = (kind: GameEvent["kind"], e?: Partial<GameEvent>) => void;

const r2 = (v: number) => Math.round(v * 100) / 100;

export const senseK = (T: Tune, house: boolean) => (house ? 0.55 : T.k);

export const isSafe = (p: Player) => p.room !== null && !p.roomKicked;

/** Who is shining a flashlight on this spot? */
export function beamOn(s: GameState, at: Vec, T: Tune): Player | null {
  for (const p of Object.values(s.players)) {
    if (p.down || !p.flash || p.battery <= 0) continue;
    const d = dist(p, at);
    if (d < T.light && Math.abs(angleDiff(p.heading, bearing(p, at))) < LIGHT_CONE + 40 / Math.max(d, 1) && walls.see(p, at)) return p;
  }
  return null;
}

/** A walked spot nobody can see, as far from everyone as we can find (monster spawns). */
export function hiddenSpot(s: GameState, avoid: Vec[], minD: number): Vec & { z: number } {
  const players = Object.values(s.players).filter((p) => p.connected);
  let best: (Vec & { z: number }) | null = null, bestScore = -Infinity;
  for (let i = 0; i < 50; i++) {
    const c = s.crumbs[Math.floor(Math.random() * s.crumbs.length)];
    if (!c) break;
    const p = { x: c[0], y: c[1], z: c[2] };
    const gap = avoid.reduce((m, q) => Math.min(m, dist(p, q)), Infinity);
    const seen = players.some((q) => walls.see(q, p) && dist(q, p) < 14);
    const score = Math.min(gap, minD * 2) - (seen ? 100 : 0) - (dist(p, s.lift) < 3 ? 50 : 0);
    if (score > bestScore) {
      bestScore = score;
      best = p;
    }
  }
  return best ?? { x: 0, y: s.settings.radius, z: 0 };
}

function crumbNear(s: GameState, at: Vec, rMin: number, rMax: number): Vec {
  for (let i = 0; i < 25; i++) {
    const c = s.crumbs[Math.floor(Math.random() * s.crumbs.length)];
    if (!c) break;
    const d = Math.hypot(c[0] - at.x, c[1] - at.y);
    if (d >= rMin && d <= rMax) return { x: c[0], y: c[1] };
  }
  const a = Math.random() * Math.PI * 2;
  return { x: at.x + Math.sin(a) * rMax * 0.6, y: at.y + Math.cos(a) * rMax * 0.6 };
}

function randomRoam(s: GameState, m: Monster, T: Tune) {
  if (s.crumbs.length) {
    let c = crumbNear(s, m, 0, 1e9);
    for (let i = 0; i < 12 && s.rooms.some((r) => r.unlocked && dist(r, c) < T.room + 2); i++) c = crumbNear(s, m, 0, 1e9);
    m.wx = c.x;
    m.wy = c.y;
  } else {
    const a = Math.random() * Math.PI * 2, r = s.settings.radius * Math.sqrt(Math.random()) * 0.9;
    m.wx = Math.sin(a) * r;
    m.wy = Math.cos(a) * r;
  }
}

// ------------------------------------------------------------------ the director

/** Pacing, once per tick: calls off long chases, stirs things up after a long quiet. */
export function direct(s: GameState) {
  const T = tune(s.settings);
  const active = s.monsters.filter((m) => m.state !== "away" && m.state !== "popped");
  if (active.some((m) => m.state === "hunt")) lastHunt = s.t;
  else if (s.t - lastHunt > 35 && active.length) {
    // too quiet: one of them "hears something" near a random player
    const quiet = active.filter((m) => (m.state === "roam" || m.state === "ceiling") && !MONSTER_PROPS[m.kind].relentless);
    const m = quiet[Math.floor(Math.random() * quiet.length)];
    const ps = Object.values(s.players).filter((p) => !p.down && p.connected && !isSafe(p));
    const p = ps[Math.floor(Math.random() * ps.length)];
    if (m && p) {
      const near = crumbNear(s, p, 2, 6 * senseK(T, s.settings.space === "house") / 0.55);
      Object.assign(m, { state: "investigate", lx: near.x, ly: near.y, lt: s.t });
      lastHunt = s.t;
    }
  }
}

// ------------------------------------------------------------------ shared by every brain

/** Is this spot on the player's camera: in front of them, near enough, nothing in between? */
export function onCamera(p: Player, at: Vec & { z?: number }, range: number, half = 27) {
  const d = dist(p, at);
  return d < range && Math.abs(angleDiff(p.heading, bearing(p, at))) < half + 25 / Math.max(d, 1) && walls.see(p, at);
}

/** The headlights' beam: length in metres and half-angle in degrees. */
export const beamOf = (s: GameState) => ({ len: s.settings.space === "house" ? 7.5 : 22 * Math.max(0.4, tune(s.settings).k), half: 24 });

/** Someone gets hurt: they lose a life, drop what they carry, and get a few seconds to get away. */
export function hurt(s: GameState, p: Player, by: string, emit: Emit) {
  p.lives -= 1;
  p.flash = false;
  p.playing = null;
  if (p.stat) p.stat.caught += 1;
  if (p.carry) {
    s.items.push({ id: `dr${s.level}_${p.id}_${Math.round(s.t * 10)}`, kind: p.carry, x: r2(p.x), y: r2(p.y), z: p.z ?? 0 });
    emit("drop", { pid: p.id, text: p.carry });
    p.carry = null;
  }
  if (p.lives <= 0) {
    p.lives = 0;
    p.down = true;
    emit("down", { pid: p.id, text: by });
  } else {
    p.invulnUntil = s.t + 12;
    emit("caught", { pid: p.id, text: by, n: p.lives });
  }
}

/** Speed from how the level is going: every ticket (and every one missed on Level 4) makes them faster. */
const anger = (s: GameState) => Math.min(0.45, Math.max(0, s.blackouts - 1) * 0.08 + s.tickets * 0.06 + (Object.values(s.players).filter((p) => p.connected).length - 1) * 0.1);

/** Take a step toward the goal along the walked paths, and stay out of open hiding rooms. */
function travel(s: GameState, m: Monster, goal: Vec, speed: number, T: Tune, dt: number) {
  const P = MONSTER_PROPS[m.kind];
  const keepouts = s.rooms.filter((r) => r.unlocked).map((r) => ({ x: r.x, y: r.y, r: T.room + 1 }));
  const to = P.phase ? goal : steer(m.id, m, goal, s.crumbs, keepouts, s.t);
  const next = moveToward(m, to, speed * dt);
  if (dist(m, to) > 0.05) m.facing = m.facing + angleDiff(m.facing, bearing(m, to)) * Math.min(1, dt * 6);
  m.x = r3(next.x);
  m.y = r3(next.y);
  if (s.crumbs.length) m.z = nearestZ(s.crumbs, m);
  // sanctuary: unlocked hiding rooms push monsters out
  m.pushed = false;
  for (const r of s.rooms) {
    if (!r.unlocked) continue;
    const d = dist(m, r), keepOut = T.room + 1;
    if (d < keepOut && d > 0.01) {
      m.x = r.x + ((m.x - r.x) / d) * keepOut;
      m.y = r.y + ((m.y - r.y) / d) * keepOut;
      m.pushed = true;
    }
  }
}

/** Off to somewhere out of sight (after a catch, a pop, or when the director calls it off). */
export function vanish(s: GameState, m: Monster, minD: number) {
  const p = hiddenSpot(s, Object.values(s.players), minD);
  Object.assign(m, { ...p, state: m.kind === "crawler" ? "ceiling" : m.kind === "headlights" ? "patrol" : "roam", grab: 0, lit: 0, target: null, timer: 25, lt: -99 });
  randomRoam(s, m, tune(s.settings));
  forgetRoute(m.id);
  const L = loops.get(m.id);
  if (L) L.i = nearestCorner(L.pts, m);
}

/** Within reach of its prey: they have GRAB_TIME to get away. Never through a wall. */
function tryCatch(s: GameState, m: Monster, T: Tune, S: number, dt: number, emit: Emit) {
  const P = MONSTER_PROPS[m.kind];
  const p = m.target ? s.players[m.target] : null;
  if (p && !p.down && m.state === "hunt" && !isSafe(p) && s.t >= p.invulnUntil && dist(m, p) < T.catchR && (P.phase || walls.see(m, p))) {
    m.grab += dt;
    if (m.grab >= GRAB_TIME) {
      hurt(s, p, m.name, emit);
      vanish(s, m, (8 * S) / 0.55);
    }
  } else m.grab = Math.max(0, m.grab - dt * 2);
}

const r3 = (v: number) => Math.round(v * 1000) / 1000;

/** Can this monster go after this player at all right now? */
const fair = (s: GameState, p: Player) => !p.down && p.connected && !isSafe(p) && s.t >= p.invulnUntil;

// ------------------------------------------------------------------ Level 0: the Bacteria

/** seconds it stands there sniffing at someone who holds still */
export const SNIFF_TIME = 5;
/** more movement than this (0..1) and it feels you */
export const STILL = 0.32;

/**
 * It has no eyes. It feels movement. Move near it and it comes for you; hold still before it reaches you
 * and it stops right in front of your face, sniffs, and (if you really don't move) wanders off.
 */
function stepBacteria(s: GameState, m: Monster, dt: number, emit: Emit, T: Tune, S: number) {
  const P = MONSTER_PROPS.bacteria;
  const cool = (coolUntil.get(m.id) ?? 0) > s.t;
  const players = Object.values(s.players);
  const feel = (7 * S) / 0.55;
  const hunt = (P.hunt + anger(s)) * T.speed;

  if (m.state === "sniff") {
    const p = m.target ? s.players[m.target] : null;
    m.timer = (m.timer ?? SNIFF_TIME) - dt;
    if (!p || !fair(s, p)) {
      Object.assign(m, { state: "roam", target: null });
      return;
    }
    // it leans in: closer and closer to your face
    if (dist(m, p) > 1.05) travel(s, m, p, hunt * 0.55, T, dt);
    m.facing = bearing(m, p);
    // anyone moving next to it gives everyone away
    const mover = players.find((q) => fair(s, q) && dist(q, m) < (3.2 * S) / 0.55 && (q.motion ?? 0) > STILL);
    m.grab = mover ? m.grab + dt : Math.max(0, m.grab - dt * 0.6);
    if (m.grab > 0.7) {
      hurt(s, mover ?? p, m.name, emit);
      vanish(s, m, (8 * S) / 0.55);
    } else if (m.timer <= 0) {
      emit("passed", { pid: p.id, text: m.name });
      p.score += 100;
      if (p.stat) p.stat.close += 1;
      // a proper breather: none of them bothers anyone for a while, and this one goes far away
      for (const o of s.monsters) coolUntil.set(o.id, s.t + (o === m ? 30 : 22));
      const far = hiddenSpot(s, players, 8);
      Object.assign(m, { state: "roam", target: null, grab: 0, wx: far.x, wy: far.y, lt: -99 });
    }
    return;
  }

  const decoy = s.decoys.find((d) => dist(d, m) < T.lure);
  let goal: Vec, speed = P.roam * T.speed;
  let prey: Player | null = null, preyD = Infinity;
  if (!cool && !decoy)
    for (const p of players) {
      if (!fair(s, p)) continue;
      const d = dist(p, m);
      const mine = m.target === p.id && m.state === "hunt";
      const moving = (p.motion ?? 0) > STILL;
      // walls muffle it, but a footstep is a footstep
      const reach = feel * (mine ? 1.4 : 0.55 + 0.45 * Math.min(1, p.motion ?? 0)) * (walls.see(m, p) ? 1 : 0.5);
      if (d < reach && (moving || (mine && d < 5)) && d < preyD) {
        prey = p;
        preyD = d;
      }
    }
  if (decoy) {
    m.state = "lure";
    m.target = null;
    goal = decoy;
    speed = hunt;
  } else if (prey) {
    if (m.state !== "hunt" || m.target !== prey.id) huntFor.set(m.id, 0);
    Object.assign(m, { state: "hunt", target: prey.id, lx: prey.x, ly: prey.y, lt: s.t });
    goal = prey;
    speed = hunt;
    const hf = (huntFor.get(m.id) ?? 0) + dt;
    huntFor.set(m.id, hf);
    if ((prey.motion ?? 0) <= STILL && (preyD < (3.4 * S) / 0.55)) {
      // you stopped in time: now it wants to know what you are
      Object.assign(m, { state: "sniff", timer: SNIFF_TIME, grab: 0 });
      emit("sniff", { pid: prey.id, text: m.name, x: m.x, y: m.y });
      return;
    }
    if (hf > 30) coolUntil.set(m.id, s.t + 14);
  } else if ((m.state === "hunt" || m.state === "investigate") && m.lx !== undefined) {
    m.state = "investigate";
    m.target = null;
    goal = { x: m.lx, y: m.ly! };
    speed = hunt * 0.7;
    if (dist(m, goal) < 0.9 || s.t - (m.lt ?? 0) > 12) m.state = "roam";
  } else {
    m.state = "roam";
    m.target = null;
    if (dist(m, { x: m.wx, y: m.wy }) < 1) {
      // while it's leaving you alone it keeps its distance, so you can get going again
      const far = cool ? hiddenSpot(s, players, 8) : null;
      if (far) Object.assign(m, { wx: far.x, wy: far.y });
      else randomRoam(s, m, T);
    }
    goal = { x: m.wx, y: m.wy };
  }
  travel(s, m, goal, speed, T, dt);
  tryCatch(s, m, T, S, dt, emit);
}

// ------------------------------------------------------------------ Level 2: the Headlights

const nearestCorner = (pts: Vec[], at: Vec) => pts.reduce((b, p, i) => (dist(p, at) < dist(pts[b], at) ? i : b), 0);

/** A loop round the whole map: spread-out walked spots, in order around the middle. */
function buildLoop(s: GameState, k: number): Vec[] {
  const pts: Vec[] = [];
  const pool: Vec[] = s.crumbs.length
    ? s.crumbs.map((c) => ({ x: c[0], y: c[1] })).filter((c) => dist(c, s.lift) > 2)
    : Array.from({ length: 16 }, (_, i) => ({ x: Math.sin(i * 0.39) * s.settings.radius * 0.7, y: Math.cos(i * 0.39) * s.settings.radius * 0.7 }));
  if (!pool.length) return [{ x: 0, y: 3 }];
  pts.push(pool[(k * 17) % pool.length]);
  const want = Math.min(6, Math.max(2, Math.floor(pool.length / 4)));
  while (pts.length < want) {
    let best = pool[0], bd = -1;
    for (const c of pool) {
      const g = pts.reduce((m, q) => Math.min(m, dist(q, c)), Infinity);
      if (g > bd) {
        bd = g;
        best = c;
      }
    }
    pts.push(best);
  }
  const cx = pts.reduce((a, p) => a + p.x, 0) / pts.length, cy = pts.reduce((a, p) => a + p.y, 0) / pts.length;
  pts.sort((a, b) => Math.atan2(a.x - cx, a.y - cy) - Math.atan2(b.x - cx, b.y - cy));
  return k % 2 ? pts.reverse() : pts; // every other car goes the other way round
}

/**
 * Cars. They drive the same loop over and over, looking only where their beams point. Stay in a beam and
 * they spot you (Player.expose fills up in lib/sim.ts). A flashlight pulls the nearest one over to look.
 */
function stepHeadlights(s: GameState, m: Monster, dt: number, emit: Emit, T: Tune, S: number) {
  const P = MONSTER_PROPS.headlights;
  const players = Object.values(s.players);
  const hunt = (P.hunt + anger(s)) * T.speed;
  const B = beamOf(s);
  let L = loops.get(m.id);
  if (!L) {
    const k = s.monsters.indexOf(m);
    const pts = buildLoop(s, k);
    loops.set(m.id, (L = { pts, i: nearestCorner(pts, m) }));
  }
  const inBeam = (p: Player) => dist(p, m) < B.len && Math.abs(angleDiff(m.facing, bearing(m, p))) < B.half && walls.see(m, p);
  for (const p of players) {
    if (!fair(s, p) || !inBeam(p)) continue;
    // nearer is quicker; standing still in the edge of it buys a little time
    const near = 1.35 - 0.75 * (dist(p, m) / B.len);
    p.expose = Math.min(1.2, (p.expose ?? 0) + ((dt * near) / 1.7) * (p.flash ? 1.6 : 1) * ((p.speed ?? 0) < 0.25 ? 0.7 : 1) + dt / 6);
    beamedAt.set(p.id, s.t);
    if ((p.expose ?? 0) >= 1 && m.state !== "hunt") {
      Object.assign(m, { state: "hunt", target: p.id, lt: s.t });
      huntFor.set(m.id, 0);
      emit("spotted", { pid: p.id, text: m.name, x: m.x, y: m.y });
    }
  }
  const decoy = s.decoys[0]; // a car alarm: every one of them goes, from anywhere
  let goal: Vec, speed = P.roam * T.speed;
  const prey = m.state === "hunt" && m.target ? s.players[m.target] : null;
  if (prey) {
    const sees = fair(s, prey) && walls.see(m, prey) && dist(m, prey) < B.len * 1.4;
    if (sees) Object.assign(m, { lx: prey.x, ly: prey.y, lt: s.t });
    const hf = (huntFor.get(m.id) ?? 0) + dt;
    huntFor.set(m.id, hf);
    goal = { x: m.lx ?? prey.x, y: m.ly ?? prey.y };
    speed = hunt;
    if (!fair(s, prey) || s.t - (m.lt ?? 0) > 3.5 || hf > 25) {
      emit("lost_you", { pid: prey.id, text: m.name });
      Object.assign(m, { state: "patrol", target: null });
      prey.expose = 0;
      if (prey.stat && fair(s, prey)) prey.stat.close += 1;
      L.i = nearestCorner(L.pts, m);
    }
  } else if (decoy) {
    m.state = "lure";
    goal = decoy;
    speed = hunt;
    if (dist(m, decoy) < 1.2) {
      // it sits there with its lights on the alarm
      m.facing += dt * 40;
      return;
    }
  } else {
    const torch = players.filter((p) => p.flash && fair(s, p) && dist(p, m) < (11 * S) / 0.55).sort((a, b) => dist(a, m) - dist(b, m))[0];
    const closest = torch && s.monsters.every((o) => o === m || o.kind !== "headlights" || dist(o, torch) >= dist(m, torch));
    if (torch && closest) Object.assign(m, { state: "investigate", lx: torch.x, ly: torch.y, lt: s.t });
    if (m.state === "investigate" && s.t - (m.lt ?? 0) < 9 && dist(m, { x: m.lx!, y: m.ly! }) > 1) {
      goal = { x: m.lx!, y: m.ly! };
      speed = P.roam * T.speed * 1.15;
    } else {
      m.state = "patrol";
      if (dist(m, L.pts[L.i % L.pts.length]) < 0.9) L.i = (L.i + 1) % L.pts.length;
      goal = L.pts[L.i % L.pts.length];
    }
  }
  travel(s, m, goal, speed, T, dt);
  tryCatch(s, m, T, S, dt, emit);
}

// ------------------------------------------------------------------ one monster, one tick

export function stepMonster(s: GameState, m: Monster, dt: number, emit: Emit) {
  const T = tune(s.settings);
  const house = s.settings.space === "house";
  const S = senseK(T, house);
  const P = MONSTER_PROPS[m.kind];
  const players = Object.values(s.players);
  if (m.state === "away") return;
  if (m.state === "popped") {
    if (s.t >= m.respawnAt) vanish(s, m, (6 * S) / 0.55);
    return;
  }
  if (m.kind === "bacteria") return stepBacteria(s, m, dt, emit, T, S);
  if (m.kind === "headlights") return stepHeadlights(s, m, dt, emit, T, S);
  const mad = (m.rageUntil ?? 0) > s.t;

  // ---- Level 4: a barricade in the way has to be broken down first
  if (P.relentless) {
    const b = s.barriers?.find((x) => dist(x, m) < 1);
    if (b) {
      m.state = "stuck";
      m.grab = 0;
      b.hp -= dt * (mad ? 1.6 : 1);
      if (b.hp <= 0) {
        s.barriers = s.barriers!.filter((x) => x !== b);
        emit("breakin", { x: b.x, y: b.y, text: m.name });
      }
      return;
    }
  }

  // ---- the flashlight
  const litBy = P.popTime > 0 || P.lightSlow < 1 ? beamOn(s, m, T) : null;
  let slow = 1;
  if (litBy && P.popTime > 0 && m.state !== "ceiling" && !mad) {
    m.state = "lit";
    m.lit += dt;
    m.grab = 0;
    if (m.lit >= P.popTime) {
      emit("pop", { pid: litBy.id, x: m.x, y: m.y, text: m.name });
      litBy.score += 150;
      litBy.pops += 1;
      Object.assign(m, { state: "popped", respawnAt: s.t + POP_RESPAWN, lit: 0, target: null, lt: -99, watched: false });
      forgetRoute(m.id);
    }
    return;
  }
  if (litBy && P.lightSlow < 1 && !mad) slow = P.lightSlow;
  m.lit = Math.max(0, m.lit - dt * 0.7);

  // ---- party guests stand perfectly still while anyone has them on camera
  m.watched = P.shy && !mad && players.some((p) => !p.down && p.connected && onCamera(p, m, (11 * S) / 0.55));
  if (m.watched) {
    m.grab = Math.max(0, m.grab - dt * 2);
    return;
  }

  // ---- a Crawler waiting on the ceiling drops on whoever makes a noise underneath it
  const deaf = s.ev?.kind === "roar";
  if (m.state === "ceiling") {
    m.timer = (m.timer ?? 20) - dt;
    if (!deaf)
      for (const p of players) {
        if (!fair(s, p)) continue;
        const d = dist(p, m), loud = p.loud ?? 0;
        if (d < 1 || (loud > 0.12 && d < (4 * S) / 0.55) || (loud > 0.4 && d < (8 * S) / 0.55)) {
          Object.assign(m, { state: "hunt", target: p.id, lx: p.x, ly: p.y, lt: s.t });
          emit("noise", { pid: p.id, text: m.name, x: m.x, y: m.y });
          break;
        }
      }
    if (m.state === "ceiling" && m.timer <= 0) {
      m.state = "roam";
      randomRoam(s, m, T);
    }
    if (m.state === "ceiling") return;
  }

  const huntSpeed = (P.hunt + anger(s)) * T.speed * slow * (mad ? 1.45 : 1);
  const roamSpeed = P.roam * T.speed * slow;
  const cool = (coolUntil.get(m.id) ?? 0) > s.t && !mad;

  // ---- lures (party poppers, flares…)
  const decoy = s.decoys.find((d) => dist(d, m) < T.lure);
  let goal: Vec | null = null;
  let speed = roamSpeed;
  if (decoy && !P.relentless) {
    m.state = "lure";
    m.target = null;
    goal = decoy;
    speed = huntSpeed;
  } else {
    // ---- senses: the best thing it can see, else the loudest thing it can hear
    let seen: Player | null = null, seenD = Infinity;
    let heard: Player | null = null, heardScore = 0;
    if (P.relentless) {
      // the Runner sticks with one person; someone else's light in its face changes its mind
      const cur = m.target ? s.players[m.target] : null;
      const lure = litBy && litBy.id !== m.target && s.t > (switchAt.get(m.id) ?? 0) ? litBy : null;
      const ok = players.filter((p) => !p.down && p.connected && !isSafe(p));
      seen = lure ?? (cur && ok.includes(cur) ? cur : ok.sort((a, b) => dist(a, m) - dist(b, m))[0] ?? null);
      if (lure) switchAt.set(m.id, s.t + 5);
      if (seen) seenD = dist(seen, m);
    } else
      for (const p of players) {
        if (!fair(s, p) || cool) continue;
        const d = dist(p, m);
        const los = P.phase || walls.see(m, p);
        const loud = deaf ? 0 : p.loud ?? 0;
        const mine = m.target === p.id && m.state === "hunt";
        let sight = (16 + s.blackouts * 1.5) * S * (p.flash ? 1.5 : 1) * (mine ? 1.4 : 1);
        // blind: it has you while it can hear you, or if you all but touch it
        if (P.blind) sight = deaf ? 0 : Math.max(1.1, mine && loud > 0.08 ? (7 * S) / 0.55 : loud > 0.45 ? (5 * S) / 0.55 : 0);
        if (los && d < sight) {
          if (d < seenD) {
            seen = p;
            seenD = d;
          }
          continue;
        }
        const range = loud * 10 * S * P.ears * (los ? 1 : 0.6);
        if (d < range && range - d > heardScore) {
          heardScore = range - d;
          heard = p;
        }
      }

    if (seen) {
      // teamwork: if a closer friend already chases them, cut off their route instead
      const friend = s.monsters.find((o) => o !== m && o.state === "hunt" && o.target === seen!.id && dist(o, seen!) < seenD);
      const v = vel.get(seen.id) ?? { x: 0, y: 0 };
      goal = friend && seenD > 2 ? { x: seen.x + v.x * 2.5, y: seen.y + v.y * 2.5 } : seen;
      if (m.state !== "hunt" || m.target !== seen.id) huntFor.set(m.id, 0);
      Object.assign(m, { state: "hunt", target: seen.id, lx: seen.x, ly: seen.y, lt: s.t });
      speed = huntSpeed;
      const hf = (huntFor.get(m.id) ?? 0) + dt;
      huntFor.set(m.id, hf);
      // director: a chase that goes on and on gets called off for a breather (never the Runner)
      if (hf > 32 && !P.relentless) {
        coolUntil.set(m.id, s.t + 14);
        huntFor.set(m.id, 0);
        const far = hiddenSpot(s, players, 8);
        Object.assign(m, { state: "roam", target: null, wx: far.x, wy: far.y });
        goal = far;
        speed = roamSpeed;
      }
    } else if (heard && !(m.state === "investigate" && s.t - (m.lt ?? -99) < 2.5 && dist(heard, { x: m.lx ?? 0, y: m.ly ?? 0 }) < 2.5)) {
      // a new sound: it goes roughly where it came from (the same one again keeps its first guess)
      const near = s.crumbs.length ? crumbNear(s, heard, 0, 1.5) : { x: heard.x + (Math.random() - 0.5) * 1.5, y: heard.y + (Math.random() - 0.5) * 1.5 };
      Object.assign(m, { state: "investigate", target: null, lx: near.x, ly: near.y, lt: s.t });
    } else if (m.state === "hunt") {
      // lost them: go where they were last seen, then look around
      Object.assign(m, { state: "investigate", target: null });
    } else if (m.state === "lit" || m.state === "stuck" || m.state === "lure") m.state = "roam";

    if (!goal) {
      if (m.state === "investigate" && m.lx !== undefined && m.ly !== undefined) {
        goal = { x: m.lx, y: m.ly };
        speed = (huntSpeed + roamSpeed) / 2;
        // got there, or it can't get there (the sound came from somewhere off the walked paths): look around
        if (dist(m, goal) < 0.9 || s.t - (m.lt ?? 0) > 14) {
          m.state = "search";
          m.timer = 6 + Math.random() * 4;
          const c = crumbNear(s, goal, 1, 4);
          m.wx = c.x;
          m.wy = c.y;
        }
      } else if (m.state === "search") {
        m.timer = (m.timer ?? 0) - dt;
        if (dist(m, { x: m.wx, y: m.wy }) < 0.8) {
          const c = crumbNear(s, { x: m.lx ?? m.x, y: m.ly ?? m.y }, 0.5, 4);
          m.wx = c.x;
          m.wy = c.y;
        }
        goal = { x: m.wx, y: m.wy };
        speed = roamSpeed * 1.2;
        if (m.timer <= 0) {
          // a Crawler climbs back up and waits
          if (m.kind === "crawler") Object.assign(m, { state: "ceiling", timer: 25 + Math.random() * 15 });
          else m.state = "roam";
        }
      } else {
        m.state = "roam";
        m.target = null;
        if (dist(m, { x: m.wx, y: m.wy }) < 1 || m.pushed) {
          randomRoam(s, m, T);
          // a roaming Crawler sometimes stops and climbs
          if (m.kind === "crawler" && Math.random() < 0.35) Object.assign(m, { state: "ceiling", timer: 20 + Math.random() * 20 });
        }
        goal = { x: m.wx, y: m.wy };
      }
    }
  }
  travel(s, m, goal, speed, T, dt);
  tryCatch(s, m, T, S, dt, emit);
}
