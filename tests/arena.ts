// Bots play every level on a made-up house, to check each one can be won and is dangerous.
//   npx tsx tests/arena.ts [level|all] [games]      one level at a time
//   npx tsx tests/arena.ts full [games] [players]    whole runs, level 0 to the end
//   MAP=tiny npx tsx tests/arena.ts                  the smallest map anyone could make
// "careful" bots follow the level's rules; "careless" ones just walk at the goal with the light on.
import { applyAction, applyInput, availableAction, barrier, createGame, goalOf, step, GAME_WIN } from "../lib/sim";
import { DEFAULT_SETTINGS } from "../lib/config";
import { angleDiff, bearing, dist, moveToward, type Vec } from "../lib/geo";
import { steer, forgetRoute } from "../lib/nav";
import { beamOf, walls } from "../lib/ai";
import type { Crumb, GameState, Player } from "../lib/types";

/** A flat with a 9 m hallway and five rooms off it: walked round each room's edge. */
export function house(): Crumb[] {
  const out: Crumb[] = [];
  const add = (x: number, y: number) => {
    if (!out.some((c) => Math.hypot(c[0] - x, c[1] - y) < 0.85)) out.push([x, y, 0]);
  };
  const line = (x0: number, y0: number, x1: number, y1: number) => {
    const n = Math.ceil(Math.hypot(x1 - x0, y1 - y0) / 0.3);
    for (let i = 0; i <= n; i++) add(x0 + ((x1 - x0) * i) / n, y0 + ((y1 - y0) * i) / n);
  };
  const room = (x: number, y: number, w: number, h: number) => {
    line(x, y, x + w, y); line(x + w, y, x + w, y + h); line(x + w, y + h, x, y + h); line(x, y + h, x, y);
  };
  line(0, 0, 0, 9);
  line(0, 2, 1.8, 2); room(1.8, 0.5, 3, 3);
  line(0, 7, 1.8, 7); room(1.8, 5.5, 3.5, 3);
  line(0, 3, -1.8, 3); room(-5, 1.5, 3.2, 3);
  line(0, 8, -1.8, 8); room(-4.6, 6.5, 2.8, 3);
  return out;
}

/** Two small rooms and a door: about the least anyone could map. */
export function tiny(): Crumb[] {
  const out: Crumb[] = [];
  for (let x = 0; x <= 5; x++) for (let y = 0; y <= 2; y++) if (x !== 3 || y === 1) out.push([x * 0.95, y * 0.95, 0]);
  return out;
}
const MAP = process.env.MAP === "tiny" ? tiny : house;

type Style = "careful" | "careless";
const SPEED = 0.85; // m/s, someone walking through their house looking at a phone

function bot(s: GameState, p: Player, style: Style, mem: Record<string, number>, dt: number) {
  const care = style === "careful";
  const danger = s.monsters.filter((m) => !["away", "popped"].includes(m.state)).sort((a, b) => dist(a, p) - dist(b, p))[0];
  const dd = danger ? dist(danger, p) : 99;
  const g = goalOf(s, p.id);
  const lvl = s.level;
  let goal: Vec | null = g?.x !== undefined ? { x: g.x, y: g.y! } : null;
  let speed = SPEED, flash = !care, head: number | null = null, noise = 0;
  // nothing on the tracker for pieces and crystals: search by ear/eye (a walk between random spots, then in on it)
  if (!goal && s.phase === "dark" && (lvl === 0 || lvl === 1)) {
    const near = s.items.filter((i) => i.kind === "piece" || i.kind === "crystal").sort((a, b) => dist(a, p) - dist(b, p))[0];
    if (near && dist(near, p) < 5.5) goal = near;
    else {
      if (!mem.wt || s.t > mem.wt || Math.hypot(mem.wx - p.x, mem.wy - p.y) < 1) {
        const c = s.crumbs[Math.floor(Math.random() * s.crumbs.length)];
        Object.assign(mem, { wx: c[0], wy: c[1], wt: s.t + 14 });
      }
      goal = { x: mem.wx, y: mem.wy };
    }
    flash = lvl === 0 && !care;
  }
  if (lvl === 1 && s.phase === "dark") {
    flash = false;
    if (care && s.ev?.kind !== "roar") speed = 0.5;
    if (Math.random() < (care ? 0.002 : 0.012)) noise = 0.5; // someone says something
  }
  if (lvl === 0 && care && dd < 4.2 && danger.state !== "roam") speed = 0;
  // (nobody stands frozen for ever: after a while they carry on)
  if (lvl === 0 && care && dd < 2.4 && (mem.frozen = (mem.frozen ?? 0) + dt) < 8) speed = 0;
  if (dd > 2.4) mem.frozen = 0;
  if (lvl === 2 && care && s.phase === "dark") {
    const B = beamOf(s);
    const lit = s.monsters.some((m) => dist(m, p) < B.len && Math.abs(angleDiff(m.facing, bearing(m, p))) < B.half + 8 && walls.see(m, p));
    if (lit || (danger?.state === "hunt" && danger.target === p.id)) {
      // back out of its sight
      if (!mem.ft || s.t > mem.ft) {
        const hide = s.crumbs.filter((c) => Math.hypot(c[0] - p.x, c[1] - p.y) < 5 && !s.monsters.some((m) => walls.see(m, { x: c[0], y: c[1] }))).sort((a, b) => Math.hypot(a[0] - p.x, a[1] - p.y) - Math.hypot(b[0] - p.x, b[1] - p.y))[0];
        if (hide) Object.assign(mem, { hx: hide[0], hy: hide[1], ft: s.t + 2.5 });
      }
      if (mem.ft && s.t < mem.ft) goal = { x: mem.hx, y: mem.hy };
    }
    if (p.carry && !barrier(s).open && dist(p, s.lift) < 3) speed = 0;
  }
  if (lvl === 3 && s.phase === "dark") {
    if (s.ev?.kind === "statues" && (care || Math.random() < 0.6)) speed = 0;
    if (care && danger && dd < 5 && danger.kind !== "ghost") { head = bearing(p, danger); flash = dd < 3.5; }
    if (care && danger?.kind === "ghost" && dd < 3) { head = bearing(p, danger); flash = true; }
    if (!goal || (care && p.lives < 2 && !p.roomKicked)) goal = s.lift;
  }
  if (lvl === 4 && s.phase === "dark") {
    if (care && dd < 3 && (p.cool ?? 0) <= 0) applyAction(s, p.id, "barricade");
    if (!care && Math.random() < 0.02) mem.look = s.t + 1.6;
    if (mem.look && s.t < mem.look && danger) head = bearing(p, danger);
    flash = false;
  }
  if (s.exit && lvl === 0 && dist(p, s.lift) < 1.2) speed = 0;
  if (p.down) speed = 0;
  let x = p.x, y = p.y;
  if (goal && speed > 0 && dist(p, goal) > 0.3) {
    const to = steer(`bot${p.id}`, p, goal, s.crumbs, [], s.t);
    if (head === null) head = bearing(p, to);
    const n = moveToward(p, to, speed * dt);
    x = n.x; y = n.y;
  }
  const act = availableAction(s, p.id);
  if (act && s.coins >= act.cost && (act.a !== "unlock")) {
    if (act.a !== "booth" || s.phase === "lights") applyAction(s, p.id, act.a, act.id);
  }
  if (p.playing) applyAction(s, p.id, "boothwin", `${p.playing}:${Math.random() < 0.7 ? GAME_WIN : 2}`);
  applyInput(s, p.id, x, y, head ?? p.heading, flash, 0, noise, speed > 0 && goal ? 0.9 : 0.1);
}

const pct = (a: number, b: number) => `${Math.round((100 * a) / b)}%`;

export function run(level: number, style: Style, games: number, players = 1) {
  const real = Date.now();
  let won = 0, lost = 0, time = 0, caught = 0, close = 0, stuck = 0;
  const ev: Record<string, number> = {};
  for (let g = 0; g < games; g++) {
    forgetRoute("bot");
    const lobby = Array.from({ length: players }, (_, i) => ({ id: `p${i}`, name: `P${i}`, color: "" }));
    const s = createGame({ ...DEFAULT_SETTINGS, layout: "map", level }, lobby, MAP());
    const mem = lobby.map(() => ({}) as Record<string, number>);
    let seq = 0;
    const t0 = s.t;
    while (s.level === level && s.phase !== "lift" && s.phase !== "won" && s.phase !== "lost" && s.t - t0 < 900) {
      Object.values(s.players).forEach((p, i) => bot(s, p, style, mem[i], 0.1));
      step(s, 0.1);
      for (const e of s.events) if (e.seq > seq) { seq = e.seq; ev[e.kind] = (ev[e.kind] ?? 0) + 1; }
      if (Object.values(s.players).some((p) => !Number.isFinite(p.x))) throw new Error("NaN");
    }
    const ok = s.phase === "lift" || s.phase === "won";
    if (ok) { won++; time += s.t - t0; } else if (s.phase === "lost") lost++; else stuck++;
    for (const p of Object.values(s.players)) { caught += p.stat?.caught ?? 0; close += p.stat?.close ?? 0; }
  }
  const pick = ["sniff", "passed", "noise", "spotted", "lost_you", "rage", "relay", "moved", "pop", "caught", "breakin", "air"].filter((k) => ev[k]).map((k) => `${k} ${(ev[k] / games).toFixed(1)}`).join(" · ");
  console.log(`L${level} ${players}p ${style.padEnd(8)} won ${pct(won, games).padStart(4)}  lost ${pct(lost, games).padStart(4)}  stuck ${stuck}  ${won ? Math.round(time / won) : "-"}s to win  | per game: ${pick}  (${Date.now() - real}ms)`);
  return { won: won / games, stuck };
}

/** The whole way up, level 0 to the end, like a real evening. */
function full(style: Style, players: number, games: number) {
  let won = 0, time = 0;
  const fell = [0, 0, 0, 0, 0];
  for (let g = 0; g < games; g++) {
    const lobby = Array.from({ length: players }, (_, i) => ({ id: `p${i}`, name: `P${i}`, color: "" }));
    const s = createGame({ ...DEFAULT_SETTINGS, layout: "map", level: 0 }, lobby, MAP());
    const mem = lobby.map(() => ({}) as Record<string, number>);
    while (s.phase !== "won" && s.phase !== "lost" && s.t < 3000) {
      Object.values(s.players).forEach((p, i) => bot(s, p, style, mem[i], 0.1));
      step(s, 0.1);
    }
    if (s.phase === "won") { won++; time += s.t; } else fell[s.level]++;
  }
  console.log(`FULL RUN ${players}p ${style.padEnd(8)} won ${pct(won, games)} in ${won ? Math.round(time / won / 60) : "-"} min · lost on L0..4: ${fell.join(" ")}`);
}

if (process.argv[2] === "full") {
  full("careful", Number(process.argv[4] ?? 1), Number(process.argv[3] ?? 20));
  full("careless", Number(process.argv[4] ?? 1), Number(process.argv[3] ?? 20));
  process.exit(0);
}
const only = process.argv[2] !== undefined && process.argv[2] !== "all" ? [Number(process.argv[2])] : [0, 1, 2, 3, 4];
const n = Number(process.argv[3] ?? 40);
let bad = 0;
for (const l of only) for (const st of ["careful", "careless"] as const) if (run(l, st, n).stuck > n * 0.05) bad++;
if (bad) { console.log("SOME GAMES NEVER END"); process.exit(1); }
