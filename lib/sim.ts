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
import { beamedAt, direct, hiddenSpot, hurt, isSafe, onCamera, resetAI, senseK, STILL, stepMonster, trackPlayers, vanish, walls } from "./ai";

const rnd = (a: number, b: number) => a + Math.random() * (b - a);

/** seconds of lights before a non-party level goes dark (the Lift doors open, you get your bearings) */
export const INTRO_TIME = 22;
/** seconds the Lift ride takes */
export const LIFT_TIME = 11;
/** coins a car park pay machine wants for a ticket */
export const PAY_COST = 5;
/** Level 2: the barrier at the Lift opens for BARRIER_OPEN of every BARRIER_CYCLE seconds */
export const BARRIER_CYCLE = 18;
export const BARRIER_OPEN = 8;
/** Level 4: seconds the Runner needs to get through a barricade */
export const BARRICADE_HP = 7;
/** a booth game is won with this many hits (components/BoothGame.tsx) */
export const GAME_WIN = 8;

/** Level 2: is the barrier up, and for how long will it stay like this? */
export function barrier(s: GameState) {
  const k = (((s.t - s.phaseStart) % BARRIER_CYCLE) + BARRIER_CYCLE) % BARRIER_CYCLE;
  const open = s.phase !== "dark" || k >= BARRIER_CYCLE - BARRIER_OPEN;
  return { open, left: open ? BARRIER_CYCLE - k : BARRIER_CYCLE - BARRIER_OPEN - k };
}

export function newPlayer(lp: LobbyPlayer): Player {
  return {
    id: lp.id, name: lp.name, color: lp.color, x: 0, y: 0, heading: 0, flash: false,
    battery: BATTERY_MAX, lives: LIVES, down: false, room: null, roomTime: 0, roomKicked: false,
    invulnUntil: 0, poppers: 1, radarUntil: 0, score: 0, coinsFound: 0, pops: 0, combo: 0, lastCoinT: -99,
    connected: true, noise: 0, speed: 0, still: 0,
    motion: 0, loud: 0, gauge: 100, expose: 0, gaze: 0, carry: null, playing: null, cool: 0, stat: { caught: 0, close: 0, found: 0 },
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
  if (!first) s.splits = [...(s.splits ?? []), Math.round(s.t - (s.levelStart ?? 0))];
  s.levelStart = s.t;
  const need = s.settings.tickets;
  const w = s.crumbs.length
    ? generateFromCrumbs(s.crumbs, s.seed + L.n * 7919, L.n, need, s.lift)
    : { ...generateWorld(s.settings, s.seed + L.n * 7919), radius: s.settings.radius };
  if (!s.crumbs.length) {
    // circle layout: prize booths only at the party, pay machines in the car park
    if (L.rule === "machines") w.booths = Array.from({ length: need + 1 }, (_, i) => ({ id: `pm${i}`, kind: "pay" as const, ...spot(s, [s.lift], 0.85, 0.3) }));
    else if (L.rule !== "party") w.booths = [];
  }
  if (!L.hides) w.rooms = [];
  if (L.rule === "crystals") {
    // air pockets: somewhere to breathe on the far side of the house
    const at: Vec[] = [s.lift];
    for (let i = 0; i < (s.settings.radius >= 12 ? 3 : 2); i++) {
      const p = spot(s, at, 0.85, 0.4);
      at.push(p);
      w.booths.push({ id: `air${i}`, kind: "air", ...p });
    }
  }
  // more of you, more of them (but a tiny flat only has room for one or two), and they learn quicker
  const team = Object.values(s.players).filter((p) => p.connected).length;
  s.items = w.items;
  s.rooms = w.rooms;
  s.booths = w.booths;
  s.tickets = 0;
  s.exit = null;
  s.escape = 0;
  s.decoys = [];
  s.due = undefined;
  s.ev = null;
  s.nextEv = undefined;
  s.barriers = [];
  s.blackouts = 0;
  s.monsters = makeMonsters(Math.min(s.crumbs.length && s.crumbs.length < 24 ? 1 : s.crumbs.length && s.crumbs.length < 40 ? 2 : 4, s.settings.monsters + Math.floor(team / 2)), L.n);
  resetNav();
  resetAI();
  for (const p of Object.values(s.players)) {
    if (p.down) {
      // the team carried you into the Lift
      p.down = false;
      p.lives = 1;
    } else if (!first) p.lives = Math.max(p.lives, Math.min(LIVES, p.lives + 1)); // the Lift patches you up a little
    p.battery = BATTERY_MAX;
    p.invulnUntil = s.t + 10;
    p.room = null;
    p.roomTime = 0;
    p.roomKicked = false;
    p.poppers = Math.max(p.poppers, 1);
    Object.assign(p, { gauge: 100, expose: 0, gaze: 0, carry: null, playing: null, cool: 0, stat: { caught: 0, close: 0, found: 0 } });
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
    Object.assign(m, { ...p, state: ceiling ? "ceiling" : m.kind === "headlights" ? "patrol" : "roam", rageUntil: 0, watched: false, target: null, lit: 0, grab: 0, wx: w.x, wy: w.y, timer: 25, lt: -99 });
    avoid.push(p);
  }
  for (const p of Object.values(s.players)) {
    p.roomTime = 0;
    p.roomKicked = false;
  }
  const remaining = s.settings.tickets - s.tickets;
  const taken: Vec[] = [...Object.values(s.players), s.lift];
  const put = (kind: "ticket" | "piece" | "crystal" | "water", count: number, tag: string) => {
    for (let i = 0; i < count; i++) {
      const p = spot(s, taken, 0.92, 0.35);
      taken.push(p);
      s.items.push({ id: `${tag}${s.level}_${s.blackouts}_${i}`, kind, ...p });
    }
  };
  let text: string | undefined;
  if (L.rule === "party") {
    // golden tickets only exist in the party's blackouts, one at a time (topUp puts out the next)
    const n = Math.min(1, remaining);
    put("ticket", n, "t");
    text = n ? `${n} golden ticket${n > 1 ? "s" : ""} appeared` : undefined;
  } else if (L.rule === "pieces") {
    put("piece", remaining, "pc");
    put("water", 2, "wa");
    text = `${remaining} pieces out there · listen for the hum`;
  } else if (L.rule === "crystals") {
    put("crystal", remaining + 1, "cr");
    text = "Lamp OFF. Look for the glow. Not a sound.";
  } else if (L.rule === "machines") {
    text = `${PAY_COST} coins buy a ticket · stay out of the beams`;
  } else if (L.rule === "relay") {
    spawnRelay(s);
    text = "Follow the arrow. Don't look back.";
  }
  s.nextEv = s.t + { pieces: 38, crystals: 22, machines: 1e9, party: 7, relay: 1e9 }[L.rule] + Math.random() * 8;
  emit(s, "blackout", { n: s.blackouts, text });
}

/** Level 4: the next ticket, far from everyone, with time to walk there. */
function spawnRelay(s: GameState) {
  const ps = alivePlayers(s);
  const p = spot(s, [...ps, s.lift], 0.92, 0.5);
  s.items = s.items.filter((i) => i.kind !== "ticket");
  s.items.push({ id: `rl${s.tickets}_${Math.round(s.t)}`, kind: "ticket", ...p });
  const far = Math.max(4, ...ps.map((q) => dist(q, p)));
  s.due = s.t + 16 + far * 2.6;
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
  s.ev = null;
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

/** Keep a level winnable and stocked: nothing it needs can run out, however small the house is. */
function topUp(s: GameState) {
  const L = levelOf(s.level);
  const ps = Object.values(s.players);
  const count = (k: string) => s.items.reduce((n, i) => n + (i.kind === k ? 1 : 0), 0);
  const add = (kind: "coin" | "battery" | "piece" | "crystal" | "water") => s.items.push({ id: `tu${kind[0]}${s.level}_${Math.round(s.t * 10)}`, kind, ...spot(s, [...ps, s.lift], 0.92, 0.25) });
  const remaining = s.settings.tickets - s.tickets;
  if (count("battery") < 1) add("battery");
  if (count("coin") < (L.rule === "machines" ? 8 : 4)) add("coin");
  if (s.phase !== "dark" || remaining <= 0) return;
  const carried = ps.filter((p) => p.carry && !p.down).length;
  if (L.rule === "party") {
    if (!count("ticket")) {
      s.items.push({ id: `t${s.level}_${Math.round(s.t * 10)}`, kind: "ticket", ...spot(s, [...ps, s.lift], 0.92, 0.35) });
      emit(s, "relay", { text: "ANOTHER GOLDEN TICKET APPEARED", n: 1 });
    }
  } else if (L.rule === "pieces") {
    if (count("piece") < remaining) add("piece");
    if (count("water") < 2) add("water");
  } else if (L.rule === "crystals" && count("crystal") + carried < remaining) add("crystal");
  else if (L.rule === "machines" && s.booths.length && s.booths.every((b) => b.used) && count("ticket") + carried < remaining) s.booths[Math.floor(Math.random() * s.booths.length)].used = false;
}

/** Host only: seconds each player has moved while the music was off (Level 3). */
const slip = new Map<string, number>();
let topAt = 0;

/** What each level does all the time, on top of its monsters. */
function levelRules(s: GameState, dt: number) {
  const L = levelOf(s.level);
  const T = tune(s.settings);
  const S = senseK(T, s.settings.space === "house") / 0.55;
  const alive = alivePlayers(s);
  const say = (kind: EventKind, e?: Partial<GameEvent>) => emit(s, kind, e);
  if (s.ev && s.t >= s.ev.until) {
    // the music has stopped: now nobody moves
    if (s.ev.kind === "music") {
      s.ev = { kind: "statues", until: s.t + 5 };
      slip.clear();
      emit(s, "statues", { text: "stop" });
    } else s.ev = null;
  }
  const due = s.nextEv !== undefined && s.t >= s.nextEv;

  for (const p of alive) {
    p.cool = Math.max(0, (p.cool ?? 0) - dt);
    const inLift = p.room === LIFT_ROOM.id;
    if (L.rule === "pieces") {
      // sanity: the yellow rooms wear you down; it's worst with one of them nearby
      const near = s.monsters.some((m) => m.state !== "away" && dist(m, p) < 4.5 * S);
      p.gauge = Math.max(0, Math.min(100, (p.gauge ?? 100) + (inLift ? 7 : near ? -2.2 : -0.75) * dt));
      if (p.gauge <= 0 && (p.cool ?? 0) <= 0) {
        // your mind's gone: they know exactly where you are
        p.cool = 14;
        const m = s.monsters.filter((x) => x.state === "roam").sort((a, b) => dist(a, p) - dist(b, p))[0];
        if (m) Object.assign(m, { state: "investigate", lx: p.x, ly: p.y, lt: s.t });
      }
    } else if (L.rule === "crystals") {
      const pocket = s.booths.some((b) => b.kind === "air" && dist(b, p) < T.action);
      // the rope: nobody else near you and the air goes quicker
      const alone = alive.length > 1 && !alive.some((q) => q !== p && dist(q, p) < 6 * S);
      const was = p.gauge ?? 100;
      p.gauge = Math.max(0, Math.min(100, was + (inLift || pocket ? 28 : alone ? -1.15 : -0.85) * dt));
      if (was > 30 && p.gauge <= 30) say("air", { pid: p.id, text: "AIR LOW · LIFT OR A BLUE POCKET" });
      if (p.gauge <= 0) {
        p.gauge = 55;
        hurt(s, p, "NO AIR", say);
      }
    } else if (L.rule === "machines") {
      if (s.t - (beamedAt.get(p.id) ?? -9) > 0.3) p.expose = Math.max(0, (p.expose ?? 0) - dt / 2.5);
    } else if (L.rule === "relay") {
      const seen = !inLift && s.monsters.find((m) => m.state !== "away" && onCamera(p, m, 9 * S, 22));
      p.gaze = Math.max(0, Math.min(1, (p.gaze ?? 0) + (seen ? dt / 1.3 : -dt / 1.6)));
      if (seen && p.gaze >= 1 && (seen.rageUntil ?? 0) < s.t) {
        seen.rageUntil = s.t + 6;
        seen.target = p.id;
        p.gaze = 0.3;
        emit(s, "rage", { pid: p.id, text: seen.name });
      }
    } else if (L.rule === "party" && s.ev?.kind === "statues" && !inLift) {
      const k = (slip.get(p.id) ?? 0) + ((p.motion ?? 0) > STILL + 0.05 ? dt : 0);
      slip.set(p.id, k);
      if (k > 0.8 && k < 90) {
        slip.set(p.id, 99);
        // every guest turned round
        for (const m of s.monsters) if (m.state !== "popped" && m.state !== "away") Object.assign(m, { rageUntil: s.t + 6, state: "hunt", target: p.id, lx: p.x, ly: p.y, lt: s.t });
        emit(s, "moved", { pid: p.id });
      }
    }
    // what you carry back to the Lift
    if (inLift && p.carry && (p.carry === "crystal" || barrier(s).open)) {
      p.carry = null;
      ticketEarned(s, p, p.x, p.y);
    }
  }

  if (due && !s.ev) {
    if (L.rule === "pieces") {
      // the rooms shift: every one of them that isn't on you right now is somewhere else
      s.ev = { kind: "shift", until: s.t + 7 };
      for (const m of s.monsters) if (m.state === "roam" && !alive.some((p) => dist(p, m) < 5 * S)) vanish(s, m, 7 * S);
      s.nextEv = s.t + 40 + Math.random() * 20;
      emit(s, "shift");
    } else if (L.rule === "crystals") {
      s.ev = { kind: "roar", until: s.t + 10 };
      s.nextEv = s.t + 34 + Math.random() * 14;
      emit(s, "roar");
    } else if (L.rule === "party") {
      s.ev = { kind: "music", until: s.t + 7 };
      s.nextEv = s.t + 38 + Math.random() * 12;
      emit(s, "statues", { text: "music" });
    }
  }
}

/** The Lift counts as a hiding room (same time limit per blackout). */
export const LIFT_ROOM = { id: "lift", name: "THE LIFT" };

// ---------------------------------------------------------------- step

export function step(s: GameState, dt: number) {
  if (s.phase === "won" || s.phase === "lost") return;
  s.t = Math.round((s.t + dt) * 1000) / 1000;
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
    // (in the car park, with a ticket in your hand, not until the barrier opens)
    const inLift = dist(p, s.lift) < T.room && Math.abs((p.z ?? 0) - (s.lift.z ?? 0)) < 1.6 && !(p.carry === "ticket" && !barrier(s).open);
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
      // it lets you back in once you've been out for a while
      p.roomTime = Math.max(0, p.roomTime - dt * 0.8);
      if (p.roomKicked && p.roomTime < ROOM_MAX * 0.5) p.roomKicked = false;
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
        const hands = L.rule === "crystals" || L.rule === "machines"; // these are carried to the Lift
        if (hands && p.carry) continue;
        s.items.splice(i, 1);
        if (p.stat) p.stat.found += 1;
        if (hands) {
          p.carry = it.kind === "crystal" ? "crystal" : "ticket";
          emit(s, "carry", { pid: p.id, text: p.carry, x: it.x, y: it.y });
        } else ticketEarned(s, p, it.x, it.y);
        continue;
      } else if (it.kind === "water") {
        if ((p.gauge ?? 100) > 85) continue;
        p.gauge = Math.min(100, (p.gauge ?? 0) + 45);
        emit(s, "water", { pid: p.id, x: it.x, y: it.y });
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
    // on Level 0 the pieces only fit back together while nobody moves
    const all = alive.length > 0 && alive.every((p) => dist(p, s.exit!) < T.exit && (L.rule !== "pieces" || (p.motion ?? 0) < STILL + 0.1));
    s.escape = all ? s.escape + dt : Math.max(0, s.escape - dt * 2);
    if (s.escape >= ESCAPE_TIME) {
      if (s.level >= LAST_LEVEL) {
        s.phase = "won";
        s.splits = [...(s.splits ?? []), Math.round(s.t - (s.levelStart ?? 0))];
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
  if (s.t > topAt + 5 || s.t < topAt) {
    topAt = s.t;
    topUp(s);
  }
  if (dark) {
    levelRules(s, dt);
    for (const m of s.monsters) stepMonster(s, m, dt, (kind, e) => emit(s, kind, e));
    direct(s);
  }

  if (Object.keys(s.players).length && alivePlayers(s).length === 0) {
    s.phase = "lost";
    emit(s, "lost");
  }
}

// ---------------------------------------------------------------- input

export function applyInput(s: GameState, pid: string, x: number, y: number, heading: number, flash: boolean, z = 0, noise = 0, motion?: number) {
  const p = s.players[pid];
  if (!p) return;
  p.connected = true;
  if (![x, y, z, heading].every(Number.isFinite)) return; // never let NaN into the broadcast state
  p.x = x;
  p.y = y;
  p.z = z;
  p.heading = heading;
  p.flash = flash && p.battery > 0 && !p.down;
  // no motion sensor (joystick, GPS): how fast they go says how much they move
  const mo = typeof motion === "number" && Number.isFinite(motion) ? motion : Math.min(1, (p.speed ?? 0) / 0.9);
  p.motion = Math.round(Math.max(0, Math.min(1, mo)) * 100) / 100;
  p.noise = Number.isFinite(noise) ? Math.round(Math.max(0, Math.min(1, noise)) * 100) / 100 : 0;
}

/** Booth games give about a third of the tickets, one per booth: the rest have to come from the dark. */
const boothTicket = (s: GameState, used?: boolean) => !used && s.tickets < Math.max(1, Math.floor(s.settings.tickets / 3));

/** What should this player do right now, and where? (the line at the top of the screen; shared by everyone) */
export function goalOf(s: GameState, pid: string): { text: string; x?: number; y?: number; urgent?: boolean } | null {
  const p = s.players[pid];
  if (!p || p.down || s.phase === "mapping" || s.phase === "lift" || s.phase === "won" || s.phase === "lost") return null;
  const L = levelOf(s.level);
  const lift = { x: s.lift.x, y: s.lift.y };
  const nearest = <T2 extends Vec>(list: T2[]) => list.reduce<T2 | null>((b, q) => (!b || dist(q, p) < dist(b, p) ? q : b), null);
  const at = (q: Vec | null) => (q ? { x: q.x, y: q.y } : {});
  const friend = nearest(Object.values(s.players).filter((q) => q.down && q.connected && q.id !== pid));
  if (friend && s.coins >= REVIVE_COST) return { text: `GET ${friend.name} BACK UP`, ...at(friend), urgent: true };
  if (s.exit) return { text: L.rule === "pieces" ? "BACK TO THE LIFT · THEN HOLD STILL" : L.n === LAST_LEVEL ? "GET OUT · THE LIFT" : "EVERYONE BACK TO THE LIFT", ...lift };
  const need = s.settings.tickets;
  if (s.phase !== "dark" && L.rule !== "party") return { text: L.rule === "machines" ? "GRAB COINS WHILE IT'S LIGHT" : "LOOK AROUND · LIGHTS GO OUT SOON" };
  switch (L.rule) {
    case "pieces":
      if ((p.gauge ?? 100) < 25) return { text: "YOUR MIND IS GOING · WATER, OR THE LIFT", ...at(nearest([...s.items.filter((i) => i.kind === "water"), s.lift])), urgent: true };
      return { text: `FOLLOW THE HUM · PIECE ${s.tickets + 1} OF ${need}` };
    case "crystals":
      if ((p.gauge ?? 100) < 30) return { text: "GET AIR", ...at(nearest([...s.booths.filter((b) => b.kind === "air"), s.lift])), urgent: true };
      if (p.carry) return { text: "CARRY IT TO THE LIFT · STEP SOFTLY", ...lift };
      return { text: p.flash ? "LAMP OFF TO SEE THE CRYSTALS" : `FIND THE GLOW · CRYSTAL ${s.tickets + 1} OF ${need}` };
    case "machines": {
      if (p.carry) return { text: barrier(s).open ? "BARRIER OPEN · GO GO GO" : "TAKE IT TO THE BARRIER", ...lift };
      if (s.coins < PAY_COST) return { text: `COINS FOR A TICKET · ${s.coins} OF ${PAY_COST}`, ...at(nearest(s.items.filter((i) => i.kind === "coin" || i.kind === "bigcoin"))) };
      return { text: "PAY AT A MACHINE", ...at(nearest(s.booths.filter((b) => b.kind === "pay" && !b.used))) };
    }
    case "party": {
      const t = nearest(s.items.filter((i) => i.kind === "ticket"));
      if (s.phase === "dark") return t ? { text: "GOLDEN TICKET", ...at(t) } : { text: "SURVIVE UNTIL THE LIGHTS COME BACK" };
      const b = nearest(s.booths.filter((x) => boothTicket(s, x.used)));
      if (!b) return { text: "GET READY FOR THE DARK" };
      return s.coins < BOOTH_COST ? { text: `COINS TO PLAY A BOOTH · ${s.coins} OF ${BOOTH_COST}`, ...at(nearest(s.items.filter((i) => i.kind === "coin" || i.kind === "bigcoin"))) } : { text: "WIN A TICKET AT THE BOOTH", ...at(b) };
    }
    case "relay":
      return { text: `TICKET ${s.tickets + 1} OF ${need}`, ...at(nearest(s.items.filter((i) => i.kind === "ticket"))), urgent: s.due !== undefined && s.due - s.t < 10 };
  }
}

/** What context action is available to this player right now? (shared by host and client UI) */
export function availableAction(s: GameState, pid: string): { a: ActionKind; id?: string; label: string; cost: number } | null {
  const p = s.players[pid];
  if (!p || p.down) return null;
  if (s.phase === "mapping") return { a: "setlift", label: "PUT THE LIFT HERE", cost: 0 };
  const T = tune(s.settings);
  const downed = Object.values(s.players).find((o) => o.id !== pid && o.down && dist(o, p) < T.revive);
  if (downed) return { a: "revive", id: downed.id, label: `REVIVE ${downed.name}`, cost: REVIVE_COST };
  if (p.playing) return null;
  const canPay = !p.carry && s.phase === "dark" && s.tickets < s.settings.tickets;
  const near = <T2 extends Vec>(list: T2[]) => list.filter((q) => dist(q, p) < T.action).sort((a, b) => dist(a, p) - dist(b, p))[0] as T2 | undefined;
  const booth = near(s.booths.filter((b) => (b.kind === "pay" ? canPay && !b.used : b.kind !== "air")));
  // a pay machine always wins over a locked room beside it (you can't finish the level without paying)
  if (booth?.kind === "pay") return { a: "pay", id: booth.id, label: "PAY · GET A TICKET", cost: PAY_COST };
  const room = near(s.rooms.filter((r) => !r.unlocked));
  if (room && (!booth || dist(room, p) < dist(booth, p))) return { a: "unlock", id: room.id, label: `UNLOCK ${room.name}`, cost: room.cost };
  if (booth) return { a: "booth", id: booth.id, label: boothTicket(s, booth.used) ? "PLAY FOR A TICKET" : "PLAY FOR A PRIZE", cost: BOOTH_COST };
  return null;
}

const PRIZES = [
  { w: 32, text: "BATTERY", give: (p: Player) => (p.battery = Math.min(BATTERY_MAX, p.battery + BATTERY_PICK)) },
  { w: 30, text: "PARTY POPPER", give: (p: Player) => (p.poppers += 1) },
  { w: 14, text: "EXTRA LIFE", give: (p: Player) => (p.lives = Math.min(5, p.lives + 1)) },
  { w: 24, text: "RADAR BOOST", give: (p: Player, s: GameState) => (p.radarUntil = s.t + 60) },
];

function givePrize(s: GameState, p: Player) {
  const total = PRIZES.reduce((t, x) => t + x.w, 0);
  let roll = Math.random() * total;
  const prize = PRIZES.find((x) => (roll -= x.w) < 0) ?? PRIZES[0];
  prize.give(p, s);
  emit(s, "prize", { pid: p.id, text: prize.text });
}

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
  const G = levelOf(s.level).gadget;
  if (a === "ping" || a === "barricade") {
    if (!G || G.a !== a || s.phase !== "dark") return;
    if ((p.cool ?? 0) > 0) return emit(s, "deny", { pid, text: `${G.label} READY IN ${Math.ceil(p.cool ?? 0)}s` });
    p.cool = G.cool;
    if (a === "ping") {
      emit(s, "ping", { pid, x: p.x, y: p.y });
      // it lights everything up, and everything hears it
      if (s.ev?.kind !== "roar")
        for (const m of s.monsters) if (m.state !== "popped" && m.state !== "away" && dist(m, p) < 11) Object.assign(m, { state: "investigate", target: null, lx: p.x, ly: p.y, lt: s.t });
    } else {
      // it goes down behind you: you're walking away from the thing
      const h = (p.heading * Math.PI) / 180;
      (s.barriers ??= []).push({ id: `bk${Math.round(s.t * 10)}`, x: Math.round((p.x - Math.sin(h) * 0.7) * 100) / 100, y: Math.round((p.y - Math.cos(h) * 0.7) * 100) / 100, z: p.z ?? 0, hp: BARRICADE_HP });
      if (s.barriers.length > 4) s.barriers.shift();
      emit(s, "barricade", { pid, x: p.x, y: p.y });
    }
    return;
  }
  if (a === "boothwin") {
    // "<booth id>:<hits>" from the phone that played it
    const [bid, hits] = (id ?? "").split(":");
    const b = s.booths.find((x) => x.id === bid);
    if (!b || p.playing !== bid) return;
    p.playing = null;
    if (!(Number(hits) >= GAME_WIN)) return;
    if (boothTicket(s, b.used)) {
      b.used = true;
      return ticketEarned(s, p, b.x, b.y);
    }
    return givePrize(s, p);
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
    p.carry = "ticket";
    if (p.stat) p.stat.found += 1;
    emit(s, "carry", { pid, text: "ticket", x: b.x, y: b.y });
  } else if (a === "booth") {
    p.playing = id!;
    emit(s, "game", { pid, text: id });
  }
}
