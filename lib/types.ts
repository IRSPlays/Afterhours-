import type { MoveMode, Settings } from "./config";
import type { LatLon } from "./geo";

export type ItemKind = "coin" | "bigcoin" | "battery" | "ticket";

export interface Item {
  id: string;
  kind: ItemKind;
  x: number;
  y: number;
  z?: number; // floor height (m) relative to the calibration spot, from AR
}

/** A walked spot recorded while mapping: [x, y, floor height]. Everything spawns on these. */
export type Crumb = [number, number, number];

/** A wall marked while mapping: [x1, y1, x2, y2] (metres). Monsters behind it are hidden. */
export type Wall = [number, number, number, number];

export interface Room {
  id: string;
  name: string;
  x: number;
  y: number;
  cost: number;
  unlocked: boolean;
  z?: number;
}

export interface Booth {
  id: string;
  x: number;
  y: number;
  z?: number;
}

export type MonsterState = "away" | "roam" | "hunt" | "lit" | "lure" | "popped";

export interface Monster {
  id: string;
  name: string;
  tint: string;
  x: number;
  y: number;
  facing: number;
  /** pushed out of a sanctuary room this tick (host only) */
  pushed?: boolean;
  state: MonsterState;
  target: string | null;
  lit: number; // seconds of continuous light (0..POP_TIME)
  grab: number; // seconds spent within catch range
  wx: number; // roam waypoint
  wy: number;
  respawnAt: number;
  z?: number;
}

export interface Player {
  id: string;
  name: string;
  color: string;
  x: number;
  y: number;
  z?: number;
  heading: number;
  flash: boolean;
  battery: number;
  lives: number;
  down: boolean;
  room: string | null;
  roomTime: number;
  roomKicked: boolean;
  invulnUntil: number;
  poppers: number;
  radarUntil: number;
  score: number;
  coinsFound: number;
  pops: number;
  combo: number;
  lastCoinT: number;
  connected: boolean;
}

export type Phase = "mapping" | "lights" | "flicker" | "dark" | "won" | "lost";

export type EventKind =
  | "coin"
  | "battery"
  | "ticket"
  | "unlock"
  | "deny"
  | "caught"
  | "down"
  | "revive"
  | "pop"
  | "prize"
  | "popper"
  | "flicker"
  | "blackout"
  | "lightson"
  | "exitopen"
  | "roomkick"
  | "safe"
  | "won"
  | "lost"
  | "join"
  | "leave"
  | "mapdone"
  | "wall";

export interface GameEvent {
  seq: number;
  t: number;
  kind: EventKind;
  pid?: string; // player the event is about
  text?: string;
  x?: number;
  y?: number;
  n?: number;
}

export interface Decoy {
  x: number;
  y: number;
  until: number;
}

export interface GameState {
  seed: number;
  settings: Settings;
  t: number;
  phase: Phase;
  phaseStart: number;
  phaseEnd: number;
  blackouts: number;
  coins: number; // team wallet
  tickets: number;
  escape: number;
  players: Record<string, Player>;
  monsters: Monster[];
  items: Item[];
  rooms: Room[];
  booths: Booth[];
  exit: { x: number; y: number; z?: number } | null;
  crumbs: Crumb[];
  walls: Wall[];
  decoys: Decoy[];
  events: GameEvent[];
  seq: number;
}

export interface LobbyPlayer {
  id: string;
  name: string;
  color: string;
}

// ---- network messages ----
export type ClientMsg =
  | { type: "hello"; id: string; name: string }
  | { type: "in"; x: number; y: number; z: number; heading: number; flash: boolean }
  | { type: "act"; a: ActionKind; id?: string }
  | { type: "ping" };

export type HostMsg =
  | { type: "lobby"; players: LobbyPlayer[]; settings: Settings }
  | { type: "start"; origin: LatLon | null; move: MoveMode; state: GameState }
  /** crumbs are left out of most snapshots once mapping is over (the client keeps its copy) */
  | { type: "snap"; state: Omit<GameState, "crumbs"> & { crumbs?: GameState["crumbs"] } }
  | { type: "kick"; reason: string };

export type ActionKind = "unlock" | "booth" | "popper" | "revive" | "finishmap" | "wall" | "unwall";
