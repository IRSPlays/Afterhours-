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

export function resetAI() {
  prev.clear();
  vel.clear();
  huntFor.clear();
  coolUntil.clear();
  lastHunt = 0;
}

/** Walking speed, standing-still time and velocity for every player (call once per tick). */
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
  }
}

// ------------------------------------------------------------------ helpers

type Emit = (kind: GameEvent["kind"], e?: Partial<GameEvent>) => void;

const r2 = (v: number) => Math.round(v * 100) / 100;

const senseK = (T: Tune, house: boolean) => (house ? 0.55 : T.k);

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
    const quiet = active.filter((m) => m.state === "roam" && !MONSTER_PROPS[m.kind].relentless);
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

// ------------------------------------------------------------------ one monster, one tick

export function stepMonster(s: GameState, m: Monster, dt: number, emit: Emit) {
  const T = tune(s.settings);
  const house = s.settings.space === "house";
  const S = senseK(T, house);
  const P = MONSTER_PROPS[m.kind];
  const players = Object.values(s.players);
  if (m.state === "away") return;
  if (m.state === "popped") {
    if (s.t >= m.respawnAt) {
      const p = hiddenSpot(s, players, 6 * S / 0.55);
      Object.assign(m, { ...p, state: m.kind === "crawler" ? "ceiling" : "roam", lit: 0, grab: 0, target: null, timer: 20 });
      randomRoam(s, m, T);
    }
    return;
  }

  // ---- the flashlight
  const litBy = P.popTime > 0 || P.lightSlow < 1 ? beamOn(s, m, T) : null;
  let slow = 1;
  if (litBy && P.popTime > 0 && m.state !== "ceiling") {
    m.state = "lit";
    m.lit += dt;
    m.grab = 0;
    if (m.lit >= P.popTime) {
      emit("pop", { pid: litBy.id, x: m.x, y: m.y, text: m.name });
      litBy.score += 150;
      litBy.pops += 1;
      Object.assign(m, { state: "popped", respawnAt: s.t + POP_RESPAWN, lit: 0, target: null, lt: -99 });
      forgetRoute(m.id);
    }
    return;
  }
  if (litBy && P.lightSlow < 1) {
    slow = P.lightSlow;
    m.lit = Math.min(P.popTime || 1, m.lit + dt);
  } else m.lit = Math.max(0, m.lit - dt * 0.7);

  // ---- a Crawler waiting on the ceiling drops on someone who stands still or talks underneath it
  if (m.state === "ceiling") {
    m.timer = (m.timer ?? 20) - dt;
    for (const p of players) {
      if (p.down || !p.connected || isSafe(p) || s.t < p.invulnUntil) continue;
      const d = dist(p, m);
      const loud = (p.noise ?? 0) > 0.3 && d < 9 * S / 0.55;
      if ((d < 3.2 * S / 0.55 && (p.still ?? 0) > 3) || loud || d < 1.2) {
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

  const rage = Math.min(0.45, Math.max(0, s.blackouts - 1) * 0.12);
  const huntSpeed = (P.hunt + rage) * T.speed * slow;
  const roamSpeed = P.roam * T.speed * slow;
  const cool = (coolUntil.get(m.id) ?? 0) > s.t;

  // ---- lures (party poppers, car alarms, flares…)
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
    for (const p of players) {
      if (p.down || !p.connected || isSafe(p)) continue;
      const d = dist(p, m);
      // the Runner keeps chasing someone it just caught (it can't catch them again until they've had a head start)
      if (P.relentless) {
        if (d < seenD) {
          seen = p;
          seenD = d;
        }
        continue;
      }
      if (cool || s.t < p.invulnUntil) continue;
      const los = P.phase || walls.see(m, p);
      let sight = (16 + s.blackouts * 1.5) * S * (p.flash ? 1.5 * P.lightLure : 1);
      if (P.motion) sight *= (p.speed ?? 0) < 0.35 ? 0.12 : 0.5 + Math.min(1, (p.speed ?? 0) / 1.2);
      const mine = m.target === p.id && m.state === "hunt";
      if (mine) sight *= 1.4; // it keeps track of who it's chasing
      // a flashlight beam is seen round corners, sort of (the light, not you)
      const beamSeen = P.lightLure > 1 && p.flash && d < sight;
      if ((los && d < sight) || beamSeen) {
        if (d < seenD) {
          seen = p;
          seenD = d;
        }
        continue;
      }
      // hearing: footsteps and voices; walls muffle it
      const steps = Math.max(0, (p.speed ?? 0) - 0.3) * 7 * S;
      const voice = (s.settings.mic ? p.noise ?? 0 : 0) * 24 * S;
      const range = (steps + voice) * P.ears * (los ? 1 : 0.6);
      if (d < range) {
        const score = range - d;
        if (score > heardScore) {
          heardScore = score;
          heard = p;
        }
      }
    }

    if (seen) {
      // teamwork: if a closer friend already chases them, cut off their route instead
      const friend = s.monsters.find((o) => o !== m && o.state === "hunt" && o.target === seen!.id && dist(o, seen!) < seenD);
      const v = vel.get(seen.id) ?? { x: 0, y: 0 };
      goal = friend && !P.relentless ? { x: seen.x + v.x * 2.5, y: seen.y + v.y * 2.5 } : seen;
      if (m.state !== "hunt" || m.target !== seen.id) huntFor.set(m.id, 0);
      m.state = "hunt";
      m.target = seen.id;
      m.lx = seen.x;
      m.ly = seen.y;
      m.lt = s.t;
      speed = huntSpeed;
      const hf = (huntFor.get(m.id) ?? 0) + dt;
      huntFor.set(m.id, hf);
      // director: a chase that goes on and on gets called off for a breather (never the Runner)
      if (hf > 32 && !P.relentless) {
        coolUntil.set(m.id, s.t + 14);
        huntFor.set(m.id, 0);
        m.state = "roam";
        m.target = null;
        const far = hiddenSpot(s, players, 8);
        m.wx = far.x;
        m.wy = far.y;
        goal = far;
        speed = roamSpeed;
      }
    } else if (heard && !(m.state === "investigate" && s.t - (m.lt ?? -99) < 2.5 && dist(heard, { x: m.lx ?? 0, y: m.ly ?? 0 }) < 2.5)) {
      // a new sound (the same one again keeps its first guess, so it doesn't zig-zag)
      m.state = "investigate";
      m.target = null;
      // sound isn't precise: it goes roughly where it came from
      const near = s.crumbs.length ? crumbNear(s, heard, 0, 1.5) : { x: heard.x + (Math.random() - 0.5) * 1.5, y: heard.y + (Math.random() - 0.5) * 1.5 };
      m.lx = near.x;
      m.ly = near.y;
      m.lt = s.t;
    } else if (m.state === "hunt") {
      // lost them: go where they were last seen, then look around
      m.state = "investigate";
      m.target = null;
    }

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

  // ---- move along the walked paths (ghosts drift straight through walls)
  if (goal) {
    const keepouts = s.rooms.filter((r) => r.unlocked).map((r) => ({ x: r.x, y: r.y, r: T.room + 1 }));
    const to = P.phase ? goal : steer(m.id, m, goal, s.crumbs, keepouts, s.t);
    const next = moveToward(m, to, speed * dt);
    if (dist(m, to) > 0.05) {
      // turn smoothly instead of snapping
      const want = bearing(m, to);
      m.facing = m.facing + angleDiff(m.facing, want) * Math.min(1, dt * 6);
    }
    m.x = r2(next.x);
    m.y = r2(next.y);
    if (s.crumbs.length) m.z = nearestZ(s.crumbs, m);
  }
  // sanctuary: unlocked hiding rooms push monsters out
  m.pushed = false;
  for (const r of s.rooms) {
    if (!r.unlocked) continue;
    const d = dist(m, r);
    const keepOut = T.room + 1;
    if (d < keepOut && d > 0.01) {
      m.x = r.x + ((m.x - r.x) / d) * keepOut;
      m.y = r.y + ((m.y - r.y) / d) * keepOut;
      m.pushed = true;
    }
  }

  // ---- catching: the target has GRAB_TIME to get away or light it up; never through a wall
  const target = m.target ? s.players[m.target] : null;
  if (target && m.state === "hunt" && s.t >= target.invulnUntil && dist(m, target) < T.catchR && (P.phase || walls.see(m, target))) {
    m.grab += dt;
    if (m.grab >= GRAB_TIME) {
      target.lives -= 1;
      target.flash = false;
      if (target.lives <= 0) {
        target.down = true;
        emit("down", { pid: target.id, text: m.name });
      } else {
        target.invulnUntil = s.t + 12;
        emit("caught", { pid: target.id, text: m.name, n: target.lives });
      }
      const p = hiddenSpot(s, players, 8 * S / 0.55);
      Object.assign(m, { ...p, state: m.kind === "crawler" ? "ceiling" : "roam", grab: 0, target: null, timer: 25, lt: -99 });
      randomRoam(s, m, T);
      forgetRoute(m.id);
    }
  } else {
    m.grab = Math.max(0, m.grab - dt * 2);
  }
}
