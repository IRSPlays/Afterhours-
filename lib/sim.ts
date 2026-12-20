// Host-authoritative simulation. Only the host runs step(); everyone else renders snapshots.
//
// A game is a run up through the levels (lib/levels.ts). Each level: the Lift doors open at the Lift spot,
// a short intro with the lights on, then the level's dark (Level 3 keeps its lights/blackout cycle).
// Earn the level's golden tickets, everyone still standing walks back into the Lift, and it goes up.
import {
  BATTERY_MAX, BATTERY_PICK, BOOTH_COST, ESCAPE_TIME, LIVES, PACES, PLAYER_COLORS, REVIVE_COST, ROOM_MAX, tune,
  type Settings,
} from "./config";
import { dist, type Vec } from "./geo";
import type { ActionKind, Crumb, EventKind, GameEvent, GameState, LobbyPlayer, Player } from "./types";
import { emptyLayout, type Layout } from "./house";
import { crumbSpot, edgeSpot, generateFromCrumbs, generateWorld, makeMonsters, nearestZ } from "./world";
import { resetNav } from "./nav";
import { LAST_LEVEL, levelOf } from "./levels";
import { direct, hiddenSpot, isSafe, resetAI, stepMonster, trackPlayers, walls } from "./ai";

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/** seconds of lights before a non-party level goes dark (the Lift doors open, you get your bearings) */
export const INTRO_TIME = 22;
/** seconds the Lift ride takes */
export const LIFT_TIME = 11;
/** coins a car park pay machine wants for a ticket */
export const PAY_COST = 5;

export function newPlayer(lp: LobbyPlayer): Player {
  return {
    id: lp.id, name: lp.name, color: lp.color, x: 0, y: 0, heading: 0, flash: false,
    battery: BATTERY_MAX, lives: LIVES, down: false, room: null, roomTime: 0, roomKicked: false,
    invulnUntil: 0, poppers: 1, radarUntil: 0, score: 0, coinsFound: 0, pops: 0, combo: 0, lastCoinT: -99,
    connected: true, noise: 0, speed: 0, still: 0,
  };
}

/**
 * `saved`: a map walked in an earlier game (and its Lift spot); the level opens straight away on it.
 * `house`: its rooms, walls, doors and tags (also kept when the map is walked again).
 */
export function createGame(settings: Settings, lobby: LobbyPlayer[], saved?: Crumb[], lift?: Crumb, house?: Layout): GameState {
  const seed = Math.floor(Math.random() * 1e9);
  const st: Settings = { ...settings, space: settings.space ?? "house", level: settings.level ?? 0, mic: settings.mic ?? true };
  st.level = Math.max(0, Math.min(LAST_LEVEL, st.level ?? 0));
  const mapped = st.layout === "map";
  const players: Record<string, Player> = {};
  lobby.forEach((lp, i) => (players[lp.id] = newPlayer({ ...lp, color: lp.color || PLAYER_COLORS[i % 4] })));
  resetNav();
  resetAI();
  const s: GameState = {
    seed, settings: st, t: 0, phase: mapped ? "mapping" : "lights", phaseStart: 0, phaseEnd: 1e9,
    blackouts: 0, coins: 0, tickets: 0, escape: 0, level: st.level, lift: { x: 0, y: 0, z: 0 }, players,
    monsters: [], items: [], rooms: [], booths: [], exit: null, decoys: [], events: [], seq: 0, crumbs: [],
    house: house ?? emptyLayout(), mapRev: 1, walks: {},
  };
  if (lift) s.lift = { x: lift[0], y: lift[1], z: lift[2] };
  if (!mapped) startLevel(s, st.level, true);
  else if (saved && saved.length >= MIN_CRUMBS) {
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

/** A spawn point for an item: a walked spot far from `avoid` when the area was mapped, else in the circle. */
function spot(s: GameState, avoid: Vec[], rFrac = 1, minR = 0.75) {
  return s.crumbs.length ? crumbSpot(s.crumbs, avoid) : edgeSpot(s.settings.radius * rFrac, avoid, minR);
}

export const MAX_CRUMBS = 320;

/** Points kept per player's walk while mapping (one every ~0.35 m: about 2 km). */
const MAX_WALK = 6000;

/** While mapping, drop a crumb wherever anyone walks somewhere new, and keep everyone's walk as a trail. */
function recordCrumbs(s: GameState) {
  const gap = s.crumbs.length > MAX_CRUMBS * 0.8 ? 1.4 : 0.9;
  const walks = (s.walks ??= {});
  for (const p of Object.values(s.players)) {
    if (!p.connected) continue;
    const w = (walks[p.id] ??= []);
    const last = w[w.length - 1];
    if ((!last || Math.hypot(p.x - last[0], p.y - last[1]) >= 0.35) && w.length < MAX_WALK) {
      w.push([Math.round(p.x * 100) / 100, Math.round(p.y * 100) / 100, Math.round((p.z ?? 0) * 100) / 100, Math.round(s.t * 10) / 10]);
    }
    let near = Infinity;
    for (const c of s.crumbs) near = Math.min(near, (c[0] - p.x) ** 2 + (c[1] - p.y) ** 2);
    if (near >= gap * gap && s.crumbs.length < MAX_CRUMBS) {
      const r = (v: number) => Math.round(v * 100) / 100;
      s.crumbs.push([r(p.x), r(p.y), r(p.z ?? 0)]);
      s.mapRev = (s.mapRev ?? 0) + 1;
    }
  }
}

export const MIN_CRUMBS = 12;

function finishMapping(s: GameState) {
  const pts = s.crumbs;
  const radius = Math.max(6, Math.min(90, Math.max(...pts.map((c) => Math.hypot(c[0], c[1]))) + 2));
  const far = Math.max(0, ...Object.values(s.players).map((p) => Math.hypot(p.x, p.y) + 2));
  s.settings.radius = Math.round(Math.max(radius, Math.min(90, far)));
  s.lift.z = nearestZ(s.crumbs, s.lift);
  walls.build(s.crumbs);
  emit(s, "mapdone", { n: s.crumbs.length });
  startLevel(s, s.level, true);
}

const alivePlayers = (s: GameState) => Object.values(s.players).filter((p) => !p.down && p.connected);

// ---------------------------------------------------------------- levels

/** The Lift doors open on level `n`: a fresh layout on the same map, the level's monsters, tickets reset. */
export function startLevel(s: GameState, n: number, first = false) {
  const L = levelOf(n);
  s.level = L.n;
  const need = s.settings.tickets;
  const w = s.crumbs.length
    ? generateFromCrumbs(s.crumbs, s.seed + L.n * 7919, L.n, need, s.lift)
    : { ...generateWorld(s.settings, s.seed + L.n * 7919), radius: s.settings.radius };
  if (!s.crumbs.length) {
    // circle layout: prize booths only at the party, pay machines in the car park
    if (L.rule === "machines") w.booths = Array.from({ length: need + 1 }, (_, i) => ({ id: `pm${i}`, kind: "pay" as const, ...spot(s, [s.lift], 0.85, 0.3) }));
    else if (L.rule !== "party") w.booths = [];
  }
  s.items = w.items;
  s.rooms = w.rooms;
  s.booths = w.booths;
  s.tickets = 0;
  s.exit = null;
  s.escape = 0;
  s.decoys = [];
  s.due = undefined;
  s.blackouts = 0;
  s.monsters = makeMonsters(s.settings.monsters, L.n);
  resetNav();
  resetAI();
  for (const p of Object.values(s.players)) {
    if (p.down) {
      // the team carried you into the Lift
      p.down = false;
      p.lives = 1;
    }
    p.battery = BATTERY_MAX;
    p.invulnUntil = s.t + 10;
    p.room = null;
    p.roomTime = 0;
    p.roomKicked = false;
    p.poppers = Math.max(p.poppers, 1);
  }
  const pace = PACES[s.settings.pace];
  s.phase = "lights";
  s.phaseStart = s.t;
  s.phaseEnd = s.t + (L.cycle ? rnd(...(first ? pace.firstLight : pace.light)) : INTRO_TIME);
  emit(s, "level", { n: L.n, text: L.name });
}

/** Seconds of flicker before the dark: Level 3 by pace, the others a short warning. */
const flickerLen = (s: GameState) => (levelOf(s.level).cycle ? PACES[s.settings.pace].flicker : 7);

function startDark(s: GameState) {
  const L = levelOf(s.level);
  const pace = PACES[s.settings.pace];
  s.phase = "dark";
  s.phaseStart = s.t;
  // only the party's lights come back; every other level stays dark until you leave
  s.phaseEnd = L.cycle ? s.t + rnd(...pace.dark) : 1e12;
  s.blackouts += 1;
  const avoid: Vec[] = [...Object.values(s.players), s.lift];
  const T = tune(s.settings);
  for (const m of s.monsters) {
    const p = s.crumbs.length ? hiddenSpot(s, avoid, 7 * (s.settings.space === "house" ? 1 : T.k / 0.55)) : edgeSpot(s.settings.radius, avoid);
    const w = s.crumbs.length ? crumbSpot(s.crumbs, [p]) : { x: p.x * 0.3, y: p.y * 0.3 };
    const ceiling = m.kind === "crawler" && Math.random() < 0.6;
    Object.assign(m, { ...p, state: ceiling ? "ceiling" : "roam", target: null, lit: 0, grab: 0, wx: w.x, wy: w.y, timer: 25, lt: -99 });
    avoid.push(p);
  }
  for (const p of Object.values(s.players)) {
    p.roomTime = 0;
    p.roomKicked = false;
  }
  const remaining = s.settings.tickets - s.tickets;
  const taken: Vec[] = [...Object.values(s.players), s.lift];
  const put = (kind: "ticket" | "piece" | "crystal", count: number, tag: string) => {
    for (let i = 0; i < count; i++) {
      const p = spot(s, taken, 0.92, 0.35);
      taken.push(p);
      s.items.push({ id: `${tag}${s.level}_${s.blackouts}_${i}`, kind, ...p });
    }
  };
  let text: string | undefined;
  if (L.rule === "party") {
    // golden tickets only exist in the party's blackouts, up to two each time
    const n = Math.min(2, remaining);
    put("ticket", n, "t");
    text = n ? `${n} golden ticket${n > 1 ? "s" : ""} appeared` : undefined;
  } else if (L.rule === "pieces") {
    put("piece", remaining, "pc");
    text = `${remaining} ticket pieces somewhere · follow the hum`;
  } else if (L.rule === "crystals") {
    put("crystal", remaining + 1, "cr");
    text = "Crystals glow only with your flashlight OFF";
  } else if (L.rule === "machines") {
    text = `Feed the pay machines · ${PAY_COST} coins a ticket`;
  } else if (L.rule === "relay") {
    spawnRelay(s);
    text = "Get the ticket before the timer runs out";
  }
  emit(s, "blackout", { n: s.blackouts, text });
}

/** Level 4: the next ticket, far from everyone, with time to walk there. */
function spawnRelay(s: GameState) {
  const ps = alivePlayers(s);
  const p = spot(s, [...ps, s.lift], 0.92, 0.5);
  s.items = s.items.filter((i) => i.kind !== "ticket");
  s.items.push({ id: `rl${s.tickets}_${Math.round(s.t)}`, kind: "ticket", ...p });
  const far = Math.max(4, ...ps.map((q) => dist(q, p)));
  s.due = s.t + 18 + far * 3.2;
}

function startLights(s: GameState) {
  const pace = PACES[s.settings.pace];
  s.phase = "lights";
  s.phaseStart = s.t;
  s.phaseEnd = s.t + rnd(...pace.light);
  for (const m of s.monsters) Object.assign(m, { state: "away", target: null, lit: 0, grab: 0 });
  // tickets fade away when the party lights return
  s.items = s.items.filter((i) => i.kind !== "ticket");
  s.decoys = [];
  for (let i = 0; i < 2; i++) s.items.push({ id: `rb${s.blackouts}_${i}`, kind: "battery", ...spot(s, Object.values(s.players), 0.9, 0.3) });
  for (let i = 0; i < 4; i++) s.items.push({ id: `rc${s.blackouts}_${i}`, kind: "coin", ...spot(s, Object.values(s.players), 0.95, 0.2) });
  emit(s, "lightson", { n: s.blackouts });
}

function ticketEarned(s: GameState, p: Player | null, x: number, y: number) {
  s.tickets += 1;
  if (p) p.score += 300;
  emit(s, "ticket", { pid: p?.id, x, y, n: s.tickets });
  const L = levelOf(s.level);
  if (s.tickets >= s.settings.tickets) {
    if (!s.exit) {
      s.exit = { ...s.lift };
      s.due = undefined;
      emit(s, "exitopen", { text: L.n < LAST_LEVEL ? "THE LIFT IS OPEN" : "THE WAY OUT IS OPEN" });
    }
  } else if (L.rule === "relay") spawnRelay(s);
}

/** The Lift counts as a hiding room (same time limit per blackout). */
export const LIFT_ROOM = { id: "lift", name: "THE LIFT" };

// ---------------------------------------------------------------- step

export function step(s: GameState, dt: number) {
  if (s.phase === "won" || s.phase === "lost") return;
  s.t += dt;
  if (s.phase === "mapping") {
    recordCrumbs(s);
    return;
  }
  if (s.phase === "lift") {
    if (s.t >= s.phaseEnd) startLevel(s, s.level + 1);
    return;
  }
  const L = levelOf(s.level);
  if (s.crumbs.length) walls.build(s.crumbs);
  trackPlayers(s, dt);

  if (s.phase === "lights" && s.t >= s.phaseEnd - flickerLen(s)) {
    s.phase = "flicker";
    emit(s, "flicker");
  } else if (s.phase === "flicker" && s.t >= s.phaseEnd) {
    startDark(s);
  } else if (s.phase === "dark" && s.t >= s.phaseEnd) {
    startLights(s);
  }

  const dark = s.phase === "dark";
  const T = tune(s.settings);

  // Level 4: a ticket that wasn't reached in time runs off, and the Runners get angrier
  if (dark && s.due !== undefined && s.t > s.due && !s.exit) {
    s.blackouts += 1;
    spawnRelay(s);
    emit(s, "relay", { text: "TOO SLOW · THE TICKET MOVED" });
  }

  // -------- players
  for (const p of Object.values(s.players)) {
    if (p.flash && p.battery > 0) p.battery = Math.max(0, p.battery - dt);
    if (p.battery <= 0) p.flash = false;
    if (p.down) continue;

    // hiding rooms, and the Lift: it's always there in the middle, and you can always get back into it
    const inLift = dist(p, s.lift) < T.room && Math.abs((p.z ?? 0) - (s.lift.z ?? 0)) < 1.6;
    const room = inLift ? LIFT_ROOM : s.rooms.find((r) => r.unlocked && dist(p, r) < T.room);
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

    // pickups
    for (let i = s.items.length - 1; i >= 0; i--) {
      const it = s.items[i];
      if (dist(p, it) > T.pick || Math.abs((p.z ?? 0) - (it.z ?? 0)) > 1.6) continue;
      if (it.kind === "battery") {
        if (p.battery > BATTERY_MAX - 10) continue; // leave it for later / the teammate
        p.battery = Math.min(BATTERY_MAX, p.battery + BATTERY_PICK);
        p.score += 25;
        emit(s, "battery", { pid: p.id, x: it.x, y: it.y });
      } else if (it.kind === "ticket" || it.kind === "piece" || it.kind === "crystal") {
        if (it.kind === "crystal" && p.flash) continue; // a crystal only shows itself in the dark
        if (s.tickets >= s.settings.tickets) continue; // spares stay where they are
        s.items.splice(i, 1);
        ticketEarned(s, p, it.x, it.y);
        continue;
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

  // -------- the Lift: everyone still standing inside it, together
  if (s.exit) {
    const alive = alivePlayers(s);
    const all = alive.length > 0 && alive.every((p) => dist(p, s.exit!) < T.exit);
    s.escape = all ? s.escape + dt : Math.max(0, s.escape - dt * 2);
    if (s.escape >= ESCAPE_TIME) {
      if (s.level >= LAST_LEVEL) {
        s.phase = "won";
        emit(s, "won");
      } else {
        s.phase = "lift";
        s.phaseStart = s.t;
        s.phaseEnd = s.t + LIFT_TIME;
        for (const m of s.monsters) Object.assign(m, { state: "away", target: null, lit: 0, grab: 0 });
        s.items = s.items.filter((i) => i.kind === "coin" || i.kind === "bigcoin" || i.kind === "battery");
        emit(s, "liftgo", { n: s.level + 1, text: levelOf(s.level + 1).name });
      }
      return;
    }
  }

  // -------- monsters (only ever dangerous in the dark)
  s.decoys = s.decoys.filter((d) => d.until > s.t);
  if (dark) {
    for (const m of s.monsters) stepMonster(s, m, dt, (kind, e) => emit(s, kind, e));
    direct(s);
  }

  if (Object.keys(s.players).length && alivePlayers(s).length === 0) {
    s.phase = "lost";
    emit(s, "lost");
  }
}

// ---------------------------------------------------------------- input

export function applyInput(s: GameState, pid: string, x: number, y: number, heading: number, flash: boolean, z = 0, noise = 0) {
  const p = s.players[pid];
  if (!p) return;
  p.connected = true;
  if (![x, y, z, heading].every(Number.isFinite)) return; // never let NaN into the broadcast state
  p.x = x;
  p.y = y;
  p.z = z;
  p.heading = heading;
  p.flash = flash && p.battery > 0 && !p.down;
  p.noise = Number.isFinite(noise) ? Math.round(Math.max(0, Math.min(1, noise)) * 100) / 100 : 0;
}

/** What context action is available to this player right now? (shared by host and client UI) */
export function availableAction(s: GameState, pid: string): { a: ActionKind; id?: string; label: string; cost: number } | null {
  const p = s.players[pid];
  if (!p || p.down) return null;
  if (s.phase === "mapping") return { a: "setlift", label: "PUT THE LIFT HERE", cost: 0 };
  const T = tune(s.settings);
  const downed = Object.values(s.players).find((o) => o.id !== pid && o.down && dist(o, p) < T.revive);
  if (downed) return { a: "revive", id: downed.id, label: `REVIVE ${downed.name}`, cost: REVIVE_COST };
  const room = s.rooms.find((r) => !r.unlocked && dist(r, p) < T.action);
  if (room) return { a: "unlock", id: room.id, label: `UNLOCK ${room.name}`, cost: room.cost };
  const booth = s.booths.find((b) => !b.used && dist(b, p) < T.action);
  if (booth?.kind === "pay") return s.tickets < s.settings.tickets ? { a: "pay", id: booth.id, label: "PAY MACHINE · GET TICKET", cost: PAY_COST } : null;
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
  if (!p || p.down || s.phase === "won" || s.phase === "lost" || s.phase === "lift") return;
  if (a === "finishmap") {
    if (s.phase !== "mapping") return;
    if (s.crumbs.length < MIN_CRUMBS) return emit(s, "deny", { pid, text: `WALK MORE · ${s.crumbs.length}/${MIN_CRUMBS} SPOTS` });
    return finishMapping(s);
  }
  if (a === "setlift") {
    if (s.phase !== "mapping") return;
    s.lift = { x: Math.round(p.x * 100) / 100, y: Math.round(p.y * 100) / 100, z: p.z ?? 0 };
    return emit(s, "setlift", { pid, x: p.x, y: p.y });
  }
  if (s.phase === "mapping") return;
  if (a === "popper") {
    if (p.poppers <= 0) return emit(s, "deny", { pid, text: `NO ${levelOf(s.level).lure}S` });
    p.poppers -= 1;
    const rad = (p.heading * Math.PI) / 180;
    const T = tune(s.settings);
    const throwD = s.settings.space === "house" ? 3.5 : 12 * T.k;
    const d = { x: p.x + Math.sin(rad) * throwD, y: p.y + Math.cos(rad) * throwD, until: s.t + 15 };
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
  } else if (a === "pay") {
    const b = s.booths.find((x) => x.id === id)!;
    b.used = true;
    emit(s, "prize", { pid, text: "TICKET PRINTED" });
    ticketEarned(s, p, b.x, b.y);
  } else if (a === "booth") {
    const total = PRIZES.reduce((t, x) => t + x.w, 0);
    let roll = Math.random() * total;
    const prize = PRIZES.find((x) => (roll -= x.w) < 0) ?? PRIZES[0];
    prize.give(p, s);
    emit(s, "prize", { pid, text: prize.text });
  }
}
