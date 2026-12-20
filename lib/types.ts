import type { MoveMode, Settings } from "./config";
import type { LatLon } from "./geo";
import type { Layout, TrailPt } from "./house";
import type { MapPacket } from "./maps";

/** "piece" (Level 0) and "crystal" (Level 1) count as golden tickets too. */
export type ItemKind = "coin" | "bigcoin" | "battery" | "ticket" | "piece" | "crystal";

export interface Item {
  id: string;
  kind: ItemKind;
  x: number;
  y: number;
  z?: number; // floor height (m) relative to the calibration spot, from AR
}

/** A walked spot recorded while mapping: [x, y, floor height]. Everything spawns on these. */
export type Crumb = [number, number, number];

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
  /** "pay": a car park pay machine that prints a ticket for coins (Level 2). Default: a prize booth. */
  kind?: "prize" | "pay";
  /** a pay machine that already printed its ticket */
  used?: boolean;
  x: number;
  y: number;
  z?: number;
}

/** investigate: going to something it heard. search: looking around where it lost you. ceiling: a Crawler waiting above. */
export type MonsterState = "away" | "roam" | "hunt" | "lit" | "lure" | "popped" | "investigate" | "search" | "ceiling";

/** What kind of party guest: the classic one, a fast clown, or a ghost that drifts through walls. */
export type MonsterKind = "guest" | "clown" | "ghost" | "bacteria" | "crawler" | "headlights" | "runner";

export interface Monster {
  id: string;
  name: string;
  kind: MonsterKind;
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
  /** last place it saw or heard its prey, and when (host only, -99 = nothing) */
  lx?: number;
  ly?: number;
  lt?: number;
  /** seconds left in a search / on the ceiling */
  timer?: number;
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
  /** how loud this player's microphone is right now, 0..1 (0 when the mic is off) */
  noise?: number;
  /** walking speed (m/s, smoothed, host only) */
  speed?: number;
  /** seconds this player has stood still (host only) */
  still?: number;
}

/** "lift": everyone is in the Lift, going to the next level. */
export type Phase = "mapping" | "lights" | "flicker" | "dark" | "lift" | "won" | "lost";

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
  | "liftgo"
  | "level"
  | "relay"
  | "noise"
  | "setlift";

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
  /** the level being played (lib/levels.ts) */
  level: number;
  /** where the Lift stands (the calibration spot unless moved while mapping) */
  lift: { x: number; y: number; z?: number };
  /** Level 4: when the current ticket disappears */
  due?: number;
  players: Record<string, Player>;
  monsters: Monster[];
  items: Item[];
  rooms: Room[];
  booths: Booth[];
  exit: { x: number; y: number; z?: number } | null;
  crumbs: Crumb[];
  /** what the house is made of (rooms, walls, doors, tagged spots): sent with the crumbs */
  house?: Layout;
  /** bumped whenever crumbs or house change, so clients know to take the new copy */
  mapRev?: number;
  /** host only, never sent: each player's walk while mapping (becomes the map's trails) */
  walks?: Record<string, TrailPt[]>;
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
  | { type: "in"; x: number; y: number; z: number; heading: number; flash: boolean; n?: number }
  | { type: "act"; a: ActionKind; id?: string }
  | { type: "ping" };

export type HostMsg =
  | { type: "lobby"; players: LobbyPlayer[]; settings: Settings }
  | { type: "start"; origin: LatLon | null; move: MoveMode; state: GameState }
  /** crumbs are left out of most snapshots once mapping is over (the client keeps its copy) */
  | { type: "snap"; state: Omit<GameState, "crumbs" | "house" | "walks"> & { crumbs?: GameState["crumbs"]; house?: Layout } }
  /** in the lobby: the saved map the host picked, so the other phones can see it and keep a copy */
  | { type: "map"; map: MapPacket | null }
  | { type: "kick"; reason: string };

export type ActionKind = "unlock" | "booth" | "popper" | "revive" | "finishmap" | "setlift" | "pay";
