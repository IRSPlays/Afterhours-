// Host-authoritative simulation. Only the host runs step(); everyone else renders snapshots.
import {
  ACTION_R, BATTERY_MAX, BATTERY_PICK, BOOTH_COST, CATCH_R, ESCAPE_TIME, EXIT_R, GRAB_TIME, LIGHT_CONE, LIGHT_R,
  LIVES, PACES, PICK_R, PLAYER_COLORS, POP_RESPAWN, POP_TIME, REVIVE_COST, REVIVE_R, ROOM_MAX, ROOM_R, type Settings,
} from "./config";
import { angleDiff, bearing, dist, moveToward, type Vec } from "./geo";
import type { ActionKind, Crumb, EventKind, GameEvent, GameState, LobbyPlayer, Monster, Player } from "./types";
import { crumbSpot, edgeSpot, generateFromCrumbs, generateWorld, makeMonsters, nearestZ, randomCrumb } from "./world";
import { scaleOf } from "./config";
import { forgetRoute, resetNav, steer } from "./nav";

const K = (s: GameState) => scaleOf(s.settings.radius);

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

export function newPlayer(lp: LobbyPlayer): Player {
  return {
    id: lp.id, name: lp.name, color: lp.color, x: 0, y: 0, heading: 0, flash: false,
    battery: BATTERY_MAX, lives: LIVES, down: false, room: null, roomTime: 0, roomKicked: false,
    invulnUntil: 0, poppers: 1, radarUntil: 0, score: 0, coinsFound: 0, pops: 0, combo: 0, lastCoinT: -99,
    connected: true,
  };
}

/** `saved`: a map walked in an earlier game; the park opens straight away on it. */
export function createGame(settings: Settings, lobby: LobbyPlayer[], saved?: Crumb[]): GameState {
  const seed = Math.floor(Math.random() * 1e9);
  const mapped = settings.layout === "map";
  const world = mapped ? { items: [], rooms: [], booths: [] } : generateWorld(settings, seed);
  const pace = PACES[settings.pace];
  const players: Record<string, Player> = {};
  lobby.forEach((lp, i) => (players[lp.id] = newPlayer({ ...lp, color: lp.color || PLAYER_COLORS[i % 4] })));
  resetNav();
  const s: GameState = {
    seed, settings: { ...settings }, t: 0, phase: mapped ? "mapping" : "lights", phaseStart: 0, phaseEnd: mapped ? 1e9 : rnd(...pace.firstLight),
    blackouts: 0, coins: 0, tickets: 0, escape: 0, players,
    monsters: makeMonsters(settings.monsters), ...world, exit: null, decoys: [], events: [], seq: 0, crumbs: [],
  };
  if (mapped && saved && saved.length >= MIN_CRUMBS) {
    s.crumbs = saved.slice(0, MAX_CRUMBS).map((c) => [c[0], c[1], c[2] ?? 0] as Crumb);
    finishMapping(s);
  }
  return s;
}

function emit(s: GameState, kind: EventKind, e: Partial<GameEvent> = {}) {
  s.seq += 1;
  s.events.push({ seq: s.seq, t: s.t, kind, ...e });
  if (s.events.length > 40) s.events.splice(0, s.events.length - 40);
}

/** A spawn point: a walked spot far from `avoid` when the area was mapped, else the edge of the circle. */
function spot(s: GameState, avoid: Vec[], rFrac = 1, minR = 0.75) {
  return s.crumbs.length ? crumbSpot(s.crumbs, avoid) : edgeSpot(s.settings.radius * rFrac, avoid, minR);
}

export const MAX_CRUMBS = 320;

/** While mapping, drop a crumb wherever anyone walks somewhere new. */
function recordCrumbs(s: GameState) {
  const gap = s.crumbs.length > MAX_CRUMBS * 0.8 ? 1.4 : 0.9;
  for (const p of Object.values(s.players)) {
    if (!p.connected) continue;
    let near = Infinity;
    for (const c of s.crumbs) near = Math.min(near, (c[0] - p.x) ** 2 + (c[1] - p.y) ** 2);
    if (near >= gap * gap && s.crumbs.length < MAX_CRUMBS) {
      const r = (v: number) => Math.round(v * 100) / 100;
      s.crumbs.push([r(p.x), r(p.y), r(p.z ?? 0)]);
    }
  }
}

export const MIN_CRUMBS = 12;

function finishMapping(s: GameState) {
  const w = generateFromCrumbs(s.crumbs, s.seed);
  s.items = w.items;
  s.rooms = w.rooms;
  s.booths = w.booths;
  // the park must also contain everyone standing in it right now (else they'd be pulled inward)
  const far = Math.max(0, ...Object.values(s.players).map((p) => Math.hypot(p.x, p.y) + 2));
  s.settings.radius = Math.round(Math.max(w.radius, Math.min(90, far)));
  const pace = PACES[s.settings.pace];
  s.phase = "lights";
  s.phaseStart = s.t;
  s.phaseEnd = s.t + rnd(...pace.firstLight);
  emit(s, "mapdone", { n: s.crumbs.length });
}

const alivePlayers = (s: GameState) => Object.values(s.players).filter((p) => !p.down && p.connected);

function isSafe(s: GameState, p: Player) {
  return p.room !== null && !p.roomKicked;
}

// ---------------------------------------------------------------- phases

function startBlackout(s: GameState) {
  const pace = PACES[s.settings.pace];
  s.phase = "dark";
  s.phaseStart = s.t;
  s.phaseEnd = s.t + rnd(...pace.dark);
  s.blackouts += 1;
  const R = s.settings.radius;
  const avoid: Vec[] = Object.values(s.players);
  for (const m of s.monsters) {
    const p = spot(s, avoid);
    const w = s.crumbs.length ? randomCrumb(s.crumbs) : { x: p.x * 0.3, y: p.y * 0.3 };
    Object.assign(m, { ...p, state: "roam", target: null, lit: 0, grab: 0, wx: w.x, wy: w.y });
    avoid.push(p);
  }
  for (const p of Object.values(s.players)) {
    p.roomTime = 0;
    p.roomKicked = false;
  }
  // Golden tickets only exist in the dark. Up to two per blackout.
  const remaining = s.settings.tickets - s.tickets;
  const spawn = Math.min(2, remaining);
  const taken: Vec[] = [...Object.values(s.players)];
  for (let i = 0; i < spawn; i++) {
    const p = spot(s, taken, 0.92, 0.35);
    taken.push(p);
    s.items.push({ id: `t${s.blackouts}_${i}`, kind: "ticket", ...p });
  }
  emit(s, "blackout", { n: s.blackouts, text: spawn ? `${spawn} golden ticket${spawn > 1 ? "s" : ""} appeared` : undefined });
}

function startLights(s: GameState) {
  const pace = PACES[s.settings.pace];
  s.phase = "lights";
  s.phaseStart = s.t;
  s.phaseEnd = s.t + rnd(...pace.light);
  for (const m of s.monsters) Object.assign(m, { state: "away", target: null, lit: 0, grab: 0 });
  // Tickets fade away when the lights return.
  s.items = s.items.filter((i) => i.kind !== "ticket");
  s.decoys = [];
  // A small reward for surviving: a couple of fresh batteries and coins.
  const R = s.settings.radius;
  for (let i = 0; i < 2; i++) s.items.push({ id: `rb${s.blackouts}_${i}`, kind: "battery", ...spot(s, Object.values(s.players), 0.9, 0.3) });
  for (let i = 0; i < 4; i++) s.items.push({ id: `rc${s.blackouts}_${i}`, kind: "coin", ...spot(s, Object.values(s.players), 0.95, 0.2) });
  emit(s, "lightson", { n: s.blackouts });
}

// ---------------------------------------------------------------- step

export function step(s: GameState, dt: number) {
  if (s.phase === "won" || s.phase === "lost") return;
  s.t += dt;
  if (s.phase === "mapping") {
    recordCrumbs(s);
    return;
  }
  const pace = PACES[s.settings.pace];

  if (s.phase === "lights" && s.t >= s.phaseEnd - pace.flicker) {
    s.phase = "flicker";
    emit(s, "flicker");
  } else if (s.phase === "flicker" && s.t >= s.phaseEnd) {
    startBlackout(s);
  } else if (s.phase === "dark" && s.t >= s.phaseEnd) {
    startLights(s);
  }

  const dark = s.phase === "dark";
  const k = K(s);

  // -------- players
  for (const p of Object.values(s.players)) {
    if (p.flash && p.battery > 0) p.battery = Math.max(0, p.battery - dt);
    if (p.battery <= 0) p.flash = false;
    if (p.down) continue;

    // Rooms
    const room = s.rooms.find((r) => r.unlocked && dist(p, r) < ROOM_R * k);
    if (room) {
      if (p.room !== room.id && dark && !p.roomKicked) emit(s, "safe", { pid: p.id, text: room.name });
      p.room = room.id;
      p.battery = Math.min(BATTERY_MAX, p.battery + dt * 0.6);
      if (dark) {
        p.roomTime += dt;
        if (p.roomTime > ROOM_MAX && !p.roomKicked) {
          p.roomKicked = true;
          emit(s, "roomkick", { pid: p.id, text: room.name });
        }
      }
    } else {
      p.room = null;
    }

    // Pickups
    for (let i = s.items.length - 1; i >= 0; i--) {
      const it = s.items[i];
      if (dist(p, it) > PICK_R * Math.max(k, 0.4)) continue;
      if (it.kind === "battery") {
        if (p.battery > BATTERY_MAX - 10) continue; // leave it for later / the teammate
        p.battery = Math.min(BATTERY_MAX, p.battery + BATTERY_PICK);
        p.score += 25;
        emit(s, "battery", { pid: p.id, x: it.x, y: it.y });
      } else if (it.kind === "ticket") {
        s.tickets += 1;
        p.score += 300;
        emit(s, "ticket", { pid: p.id, x: it.x, y: it.y, n: s.tickets });
        if (s.tickets >= s.settings.tickets && !s.exit) {
          const centre = alivePlayers(s);
          s.exit = spot(s, centre.length ? centre : [{ x: 0, y: 0 }], 0.9, 0.6);
          emit(s, "exitopen");
        }
      } else {
        p.combo = s.t - p.lastCoinT < 12 ? Math.min(5, p.combo + 1) : 1;
        p.lastCoinT = s.t;
        const value = it.kind === "bigcoin" ? 5 : 1;
        s.coins += value;
        p.coinsFound += value;
        p.score += 10 * value * p.combo;
        emit(s, "coin", { pid: p.id, x: it.x, y: it.y, n: value, text: p.combo > 1 ? `x${p.combo}` : undefined });
      }
      s.items.splice(i, 1);
    }
  }

  // -------- escape
  if (s.exit) {
    const alive = alivePlayers(s);
    const all = alive.length > 0 && alive.every((p) => dist(p, s.exit!) < EXIT_R * k);
    s.escape = all ? s.escape + dt : Math.max(0, s.escape - dt * 2);
    if (s.escape >= ESCAPE_TIME) {
      s.phase = "won";
      emit(s, "won");
      return;
    }
  }

  // -------- monsters (only ever dangerous in the dark)
  s.decoys = s.decoys.filter((d) => d.until > s.t);
  if (dark) for (const m of s.monsters) stepMonster(s, m, dt);

  if (Object.keys(s.players).length && alivePlayers(s).length === 0) {
    s.phase = "lost";
    emit(s, "lost");
  }
}

/** When each monster last sensed its target (host only): it keeps following the route for a while after. */
const lastSensed = new Map<string, number>();
const MEMORY = 10;

function stepMonster(s: GameState, m: Monster, dt: number) {
  const R = s.settings.radius;
  const k = K(s);
  const players = Object.values(s.players);
  if (m.state === "away") return;
  if (m.state === "popped") {
    if (s.t >= m.respawnAt) {
      const p = spot(s, players);
      Object.assign(m, { ...p, state: "roam", lit: 0, grab: 0, target: null });
    }
    return;
  }

  // Flashlight check: is anyone shining their beam on this guest?
  let litBy: Player | null = null;
  for (const p of players) {
    if (p.down || !p.flash || p.battery <= 0) continue;
    const d = dist(p, m);
    if (d < LIGHT_R * Math.max(k, 0.5) && Math.abs(angleDiff(p.heading, bearing(p, m))) < LIGHT_CONE + 40 / Math.max(d, 1)) {
      litBy = p;
      break;
    }
  }
  if (litBy) {
    m.state = "lit";
    m.lit += dt;
    m.grab = 0;
    if (m.lit >= POP_TIME) {
      emit(s, "pop", { pid: litBy.id, x: m.x, y: m.y, text: m.name });
      litBy.score += 150;
      litBy.pops += 1;
      Object.assign(m, { state: "popped", respawnAt: s.t + POP_RESPAWN, lit: 0, target: null });
      forgetRoute(m.id);
    }
    return;
  }
  m.lit = Math.max(0, m.lit - dt * 0.7);

  const speedUp = Math.min(0.45, (s.blackouts - 1) * 0.12);
  // in small areas guests slow down, but not proportionally: they must still be scary
  // clowns run faster when they're after someone; ghosts drift at guest speed
  const huntSpeed = (0.8 + speedUp) * Math.sqrt(k) * (m.kind === "clown" ? 1.35 : 1);
  const roamSpeed = 0.5 * Math.sqrt(k) * (m.kind === "clown" ? 1.2 : 1);

  // Party poppers lure every guest nearby.
  const decoy = s.decoys.find((d) => dist(d, m) < 50 * k);
  let goal: Vec | null = null;
  let speed = roamSpeed;
  if (decoy) {
    m.state = "lure";
    m.target = null;
    goal = decoy;
    speed = huntSpeed;
  } else {
    // Who can it sense? Light draws them in.
    let best: Player | null = null;
    let bestD = Infinity;
    for (const p of players) {
      if (p.down || !p.connected || isSafe(s, p) || s.t < p.invulnUntil) continue;
      const d = dist(p, m);
      const sense = (16 + (p.flash ? 10 : 0) + s.blackouts * 2) * k;
      // its current target: kept while in range, and for a while after (the route around a wall
      // can lead away from you in a straight line), but not across the whole park
      const mine = m.target === p.id;
      if (mine && d < sense * 1.5) lastSensed.set(m.id, s.t);
      const keep = mine ? (s.t - (lastSensed.get(m.id) ?? -99) < MEMORY ? sense * 4 : sense * 1.5) : sense;
      if (d < keep && d < bestD) {
        best = p;
        bestD = d;
      }
    }
    if (best) {
      if (m.target !== best.id) lastSensed.set(m.id, s.t);
      m.state = "hunt";
      m.target = best.id;
      goal = best;
      speed = huntSpeed;
    } else {
      m.state = "roam";
      m.target = null;
      if (dist(m, { x: m.wx, y: m.wy }) < 2 * k || m.pushed) {
        if (s.crumbs.length) {
          // never aim for a spot inside an unlocked room's keep-out zone: it could never be reached
          let c = randomCrumb(s.crumbs);
          for (let tries = 0; tries < 12 && s.rooms.some((r) => r.unlocked && dist(r, c) < (ROOM_R + 3.5) * k); tries++) c = randomCrumb(s.crumbs);
          m.wx = c.x;
          m.wy = c.y;
        } else {
          const a = Math.random() * Math.PI * 2;
          const r = R * Math.sqrt(Math.random()) * 0.9;
          m.wx = Math.sin(a) * r;
          m.wy = Math.cos(a) * r;
        }
      }
      goal = { x: m.wx, y: m.wy };
    }
  }

  if (goal) {
    // follow a route along the walked paths (around tables and structures), not a straight line
    const keepouts = s.rooms.filter((r) => r.unlocked).map((r) => ({ x: r.x, y: r.y, r: (ROOM_R + 1.5) * k }));
    // a ghost goes straight through walls and tables; everyone else keeps to the walked paths
    const to = m.kind === "ghost" ? goal : steer(m.id, m, goal, s.crumbs, keepouts, s.t);
    const next = moveToward(m, to, speed * dt);
    if (dist(m, to) > 0.05) m.facing = bearing(m, to);
    m.x = next.x;
    m.y = next.y;
    if (s.crumbs.length) m.z = nearestZ(s.crumbs, m);
  }
  // Unlocked rooms are sanctuary: guests can't step inside.
  m.pushed = false;
  for (const r of s.rooms) {
    if (!r.unlocked) continue;
    const d = dist(m, r);
    const keepOut = (ROOM_R + 1.5) * k;
    if (d < keepOut && d > 0.01) {
      m.x = r.x + ((m.x - r.x) / d) * keepOut;
      m.y = r.y + ((m.y - r.y) / d) * keepOut;
      m.pushed = true; // pick a new roam spot next tick instead of pushing against the wall forever
    }
  }

  // Catching: the target has GRAB_TIME seconds to get away or light it up.
  const target = m.target ? s.players[m.target] : null;
  if (target && m.state === "hunt" && dist(m, target) < CATCH_R * Math.max(k, 0.45)) {
    m.grab += dt;
    if (m.grab >= GRAB_TIME) {
      target.lives -= 1;
      target.flash = false;
      if (target.lives <= 0) {
        target.down = true;
        emit(s, "down", { pid: target.id, text: m.name });
      } else {
        target.invulnUntil = s.t + 12;
        emit(s, "caught", { pid: target.id, text: m.name, n: target.lives });
      }
      const p = spot(s, players);
      Object.assign(m, { ...p, state: "roam", grab: 0, target: null });
      forgetRoute(m.id);
    }
  } else {
    m.grab = Math.max(0, m.grab - dt * 2);
  }
}

// ---------------------------------------------------------------- input

export function applyInput(s: GameState, pid: string, x: number, y: number, heading: number, flash: boolean, z = 0) {
  const p = s.players[pid];
  if (!p) return;
  p.connected = true;
  if (![x, y, z, heading].every(Number.isFinite)) return; // never let NaN into the broadcast state
  p.x = x;
  p.y = y;
  p.z = z;
  p.heading = heading;
  p.flash = flash && p.battery > 0 && !p.down;
  p.connected = true;
}

/** What context action is available to this player right now? (shared by host and client UI) */
export function availableAction(s: GameState, pid: string): { a: ActionKind; id?: string; label: string; cost: number } | null {
  const p = s.players[pid];
  if (!p || p.down) return null;
  const k = K(s);
  const downed = Object.values(s.players).find((o) => o.id !== pid && o.down && dist(o, p) < REVIVE_R * k);
  if (downed) return { a: "revive", id: downed.id, label: `REVIVE ${downed.name}`, cost: REVIVE_COST };
  const room = s.rooms.find((r) => !r.unlocked && dist(r, p) < ACTION_R * k);
  if (room) return { a: "unlock", id: room.id, label: `UNLOCK ${room.name}`, cost: room.cost };
  const booth = s.booths.find((b) => dist(b, p) < ACTION_R * k);
  if (booth) return { a: "booth", id: booth.id, label: "PLAY PRIZE BOOTH", cost: BOOTH_COST };
  return null;
}

const PRIZES = [
  { w: 32, text: "BATTERY", give: (p: Player) => (p.battery = Math.min(BATTERY_MAX, p.battery + BATTERY_PICK)) },
  { w: 30, text: "PARTY POPPER", give: (p: Player) => (p.poppers += 1) },
  { w: 14, text: "EXTRA WRISTBAND", give: (p: Player) => (p.lives = Math.min(5, p.lives + 1)) },
  { w: 24, text: "RADAR BOOST", give: (p: Player, s: GameState) => (p.radarUntil = s.t + 60) },
];

export function applyAction(s: GameState, pid: string, a: ActionKind, id?: string) {
  const p = s.players[pid];
  if (!p || p.down || s.phase === "won" || s.phase === "lost") return;
  if (a === "finishmap") {
    if (s.phase !== "mapping") return;
    if (s.crumbs.length < MIN_CRUMBS) return emit(s, "deny", { pid, text: `WALK MORE · ${s.crumbs.length}/${MIN_CRUMBS} SPOTS` });
    return finishMapping(s);
  }
  if (s.phase === "mapping") return;
  if (a === "popper") {
    if (p.poppers <= 0) return emit(s, "deny", { pid, text: "NO POPPERS" });
    p.poppers -= 1;
    const rad = (p.heading * Math.PI) / 180;
    const d = { x: p.x + Math.sin(rad) * 12 * K(s), y: p.y + Math.cos(rad) * 12 * K(s), until: s.t + 15 };
    s.decoys.push(d);
    emit(s, "popper", { pid, x: d.x, y: d.y });
    return;
  }
  const act = availableAction(s, pid);
  if (!act || act.a !== a || act.id !== id) return;
  if (s.coins < act.cost) return emit(s, "deny", { pid, text: `NEED ${act.cost} COINS` });
  s.coins -= act.cost;
  if (a === "unlock") {
    const r = s.rooms.find((r) => r.id === id)!;
    r.unlocked = true;
    emit(s, "unlock", { pid, text: r.name, x: r.x, y: r.y });
  } else if (a === "revive") {
    const o = s.players[id!];
    o.down = false;
    o.lives = 1;
    o.invulnUntil = s.t + 12;
    o.battery = Math.max(o.battery, 30);
    p.score += 200;
    emit(s, "revive", { pid: o.id, text: p.name });
  } else if (a === "booth") {
    const total = PRIZES.reduce((t, x) => t + x.w, 0);
    let roll = Math.random() * total;
    const prize = PRIZES.find((x) => (roll -= x.w) < 0) ?? PRIZES[0];
    prize.give(p, s);
    emit(s, "prize", { pid, text: prize.text });
  }
}
