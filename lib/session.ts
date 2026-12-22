// One object that runs a match, whether you're the host, a client, or alone.
import { DEFAULT_SETTINGS, PLAYER_COLORS, type MoveMode, type Settings } from "./config";
import type { LatLon } from "./geo";
import { getMap, markPlayed, packetOf, saveMap, type MapPacket } from "./maps";
import { layoutOf, trailsFromWalk, emptyHouse, thinTrail } from "./house";
import { ClientNet, HostNet } from "./net";
import { applyAction, applyInput, createGame, newPlayer, step } from "./sim";
import type { ActionKind, ClientMsg, GameEvent, GameState, HostMsg, LobbyPlayer } from "./types";

export type Role = "host" | "client" | "solo";

function stableId() {
  try {
    let id = localStorage.getItem("ah-id");
    if (!id) {
      id = Math.random().toString(36).slice(2, 10);
      localStorage.setItem("ah-id", id);
    }
    return id;
  } catch {
    return Math.random().toString(36).slice(2, 10);
  }
}

/** The state as it goes over the network: the host's walks stay on the host. */
function wire(s: GameState): GameState {
  const { walks, ...rest } = s;
  void walks;
  return rest;
}

export class Session {
  myId = stableId();
  settings: Settings = { ...DEFAULT_SETTINGS };
  lobby: LobbyPlayer[] = [];
  state: GameState | null = null;
  origin: LatLon | null = null;
  move: MoveMode = "steps";
  /** host only: walk a new map (id set = walk an old one again) or play a saved one */
  mapPlan: { mode: "new" | "saved"; id: string | null; name: string; spot: string } = { mode: "new", id: null, name: "", spot: "" };
  /** host only: the map this game's walk was saved as, once saved (false = saving failed) */
  savedMap: string | false | null = null;
  get simulated() {
    return this.move === "joystick";
  }
  code = "";
  connected = true;
  /** lost the host and trying to get back (clients) */
  reconnecting = false;
  /** why the host turned us away, if it did */
  kickReason: string | null = null;
  private lastTickAt = 0;
  private mapSent = -1;
  /** clients: the saved map the host picked in the lobby (to look at, and keep a copy of) */
  lobbyMap: MapPacket | null = null;
  /** host: what was last sent as the lobby map (sent again to anyone who joins) */
  private lobbyMapOut: MapPacket | null = null;
  host?: HostNet;
  client?: ClientNet;

  // local player input, written by the game view every frame
  pos = { x: 0, y: 0, z: 0 };
  heading = 0;
  flash = false;
  /** microphone loudness 0..1 (lib/mic.ts), sent to the host with the position */
  noise = 0;
  /** how much the phone is moving, 0..1 (undefined: no motion sensor, the host goes by walking speed) */
  motion: number | undefined = undefined;

  onChange: () => void = () => {};
  onEvent: (e: GameEvent) => void = () => {};
  private lastSeq = 0;
  private inputOn = false;
  private timers: ReturnType<typeof setInterval>[] = [];
  private tick = 0;

  private constructor(public role: Role, public myName: string) {}

  static solo(name: string) {
    const s = new Session("solo", name);
    s.lobby = [{ id: s.myId, name, color: PLAYER_COLORS[0] }];
    s.settings = { ...DEFAULT_SETTINGS, monsters: 2 };
    return s;
  }

  static async host(name: string) {
    const s = new Session("host", name);
    s.lobby = [{ id: s.myId, name, color: PLAYER_COLORS[0] }];
    const net = await HostNet.create();
    s.host = net;
    s.code = net.code;
    net.onMsg = (pid, peer, m) => s.onClientMsg(pid, peer, m);
    net.onClose = (pid) => {
      if (s.state) {
        const p = s.state.players[pid];
        if (p) p.connected = false;
      } else {
        s.lobby = s.lobby.filter((l) => l.id !== pid);
        s.pushLobby();
      }
      s.onChange();
    };
    return s;
  }

  static async join(code: string, name: string) {
    const s = new Session("client", name);
    const net = await ClientNet.join(code);
    s.client = net;
    s.code = code.toUpperCase();
    net.onMsg = (m) => s.onHostMsg(m);
    net.onDrop = (retrying) => {
      s.connected = false;
      s.reconnecting = retrying;
      s.onChange();
    };
    net.onBack = () => {
      s.connected = true;
      s.reconnecting = false;
      net.send({ type: "hello", id: s.myId, name }); // the host puts us back in (same player id)
      s.onChange();
    };
    net.send({ type: "hello", id: s.myId, name });
    return s;
  }

  get isAuthority() {
    return this.role !== "client";
  }

  // ------------------------------------------------------------ host side

  setSettings(patch: Partial<Settings>) {
    this.settings = { ...this.settings, ...patch };
    this.pushLobby();
    this.onChange();
  }

  /** Host: show the other phones the saved map picked in the lobby (null: walking a new one). */
  shareMap(id: string | null) {
    const m = id ? getMap(id) : null;
    let pk = m ? packetOf(m) : null;
    // a huge walk: send the other phones a lighter drawing of it (their copy is for looking and keeping)
    if (pk && JSON.stringify(pk).length > 150_000) pk = { ...pk, house: { ...pk.house, trails: pk.house.trails.map((t) => ({ ...t, pts: thinTrail(t.pts, 0.9) })) } };
    this.lobbyMapOut = pk;
    this.host?.broadcast({ type: "map", map: this.lobbyMapOut });
  }

  private pushLobby() {
    this.host?.broadcast({ type: "lobby", players: this.lobby, settings: this.settings });
  }

  private onClientMsg(pid: string | null, peer: string, m: ClientMsg) {
    if (m.type === "hello") {
      if (this.state) {
        // late join or reconnect
        if (!this.state.players[m.id]) {
          if (Object.keys(this.state.players).length >= 4) return this.host?.sendTo(peer, { type: "kick", reason: "Game is full (4 players)." });
          const color = PLAYER_COLORS[Object.keys(this.state.players).length % PLAYER_COLORS.length];
          this.state.players[m.id] = newPlayer({ id: m.id, name: m.name.slice(0, 12) || "GUEST", color });
          this.lobby.push({ id: m.id, name: m.name, color });
        }
        this.state.players[m.id].connected = true;
        this.host?.sendTo(peer, { type: "start", origin: this.origin, move: this.move, state: wire(this.state) });
      } else {
        if (!this.lobby.find((l) => l.id === m.id)) {
          if (this.lobby.length >= 4) return this.host?.sendTo(peer, { type: "kick", reason: "Game is full (4 players)." });
          const used = new Set(this.lobby.map((l) => l.color));
          const color = PLAYER_COLORS.find((c) => !used.has(c)) ?? PLAYER_COLORS[0];
          this.lobby.push({ id: m.id, name: m.name.slice(0, 12) || "GUEST", color });
        }
        this.pushLobby();
        if (this.lobbyMapOut) this.host?.sendTo(peer, { type: "map", map: this.lobbyMapOut });
      }
      this.onChange();
      return;
    }
    if (!this.state || !pid) return;
    if (m.type === "act" && m.a === "finishmap") return; // only the host opens the park
    if (m.type === "in") applyInput(this.state, pid, m.x, m.y, m.heading, m.flash, m.z ?? 0, m.n ?? 0, m.mo);
    else if (m.type === "act") applyAction(this.state, pid, m.a, m.id);
  }

  start(origin: LatLon | null, move: MoveMode) {
    if (!this.isAuthority) return;
    this.origin = origin;
    this.move = move;
    const plan = this.mapPlan;
    const mapped = this.settings.layout === "map";
    const saved = mapped && plan.mode === "saved" && plan.id ? getMap(plan.id) : null;
    // walking an old map again: its rooms, doors and tags stay (they're where they were)
    const again = mapped && plan.mode === "new" && plan.id ? getMap(plan.id) : null;
    if (saved) markPlayed(saved.id);
    this.savedMap = saved ? saved.id : null;
    const house = saved?.house ?? again?.house;
    this.state = createGame(this.settings, this.lobby, saved?.crumbs, saved?.lift, house ? layoutOf(house) : undefined);
    this.lastSeq = this.state.seq;
    this.mapSent = this.state.mapRev ?? 0;
    this.host?.broadcast({ type: "start", origin, move, state: wire(this.state) });
    this.timers.push(setInterval(() => this.hostTick(), 100));
    this.onChange();
  }

  private hostTick() {
    const s = this.state;
    if (!s) return;
    applyInput(s, this.myId, this.pos.x, this.pos.y, this.heading, this.flash, this.pos.z, this.noise, this.motion);
    // Real elapsed time (capped): browsers slow timers down, and the game clock shouldn't crawl.
    const now = performance.now();
    const dt = this.lastTickAt ? Math.min(0.5, Math.max(0.02, (now - this.lastTickAt) / 1000)) : 0.1;
    this.lastTickAt = now;
    step(s, dt);
    this.drainEvents();
    this.tick++;
    // The map (dots and the house's layout) is big and rarely changes: send it only when it changed, and
    // every few seconds as a safety net. Clients keep their copy. The walks never leave the host.
    const rev = s.mapRev ?? 0;
    const sendMap = rev !== this.mapSent || this.tick % 30 === 0;
    this.mapSent = rev;
    const { crumbs, house, walks, ...rest } = s;
    void walks;
    this.host?.broadcast({ type: "snap", state: sendMap ? { ...rest, crumbs, house } : rest }, true);
  }

  // ------------------------------------------------------------ client side

  private onHostMsg(m: HostMsg) {
    if (m.type === "lobby") {
      this.lobby = m.players;
      this.settings = m.settings;
      this.onChange();
    } else if (m.type === "start") {
      this.origin = m.origin;
      this.move = m.move;
      this.state = m.state;
      this.lastSeq = m.state.seq;
      if (!this.inputOn) {
        this.inputOn = true;
        this.timers.push(setInterval(() => this.sendInput(), 100));
      }
      this.onChange();
    } else if (m.type === "snap") {
      if (!this.inputOn) return; // wait for "start" (it sets everything up); a snap can arrive first
      const crumbs = m.state.crumbs ?? this.state?.crumbs ?? [];
      const house = m.state.house ?? this.state?.house;
      this.state = { ...m.state, crumbs, house };
      this.drainEvents();
    } else if (m.type === "map") {
      this.lobbyMap = m.map;
      this.onChange();
    } else if (m.type === "kick") {
      this.kickReason = m.reason;
      this.connected = false;
      this.client?.destroy();
      this.onChange();
    }
  }

  private sendInput() {
    this.client?.send({ type: "in", x: this.pos.x, y: this.pos.y, z: this.pos.z, heading: this.heading, flash: this.flash, n: this.noise, mo: this.motion });
  }

  /** The walk just finished on the host: keep it on this phone for next time. */
  private saveWalk() {
    const s = this.state;
    if (!s || !this.isAuthority || this.savedMap !== null) return;
    const p = this.mapPlan;
    // everyone's walk becomes the map's trails (named after who walked it)
    const house = { ...emptyHouse(), ...(s.house ?? {}) };
    house.trails = Object.entries(s.walks ?? {}).flatMap(([id, w]) => trailsFromWalk(s.players[id]?.name ?? "?", w));
    const m = saveMap(p.name, p.spot, s.crumbs, p.id ?? undefined, [s.lift.x, s.lift.y, s.lift.z ?? 0], house);
    this.savedMap = m ? m.id : false;
  }

  private drainEvents() {
    const s = this.state;
    if (!s) return;
    for (const e of s.events) {
      if (e.seq <= this.lastSeq) continue;
      this.lastSeq = e.seq;
      if (e.kind === "mapdone") this.saveWalk();
      this.onEvent(e);
    }
  }

  // ------------------------------------------------------------ both

  act(a: ActionKind, id?: string) {
    if (this.isAuthority && this.state) {
      applyAction(this.state, this.myId, a, id);
      this.drainEvents();
    } else this.client?.send({ type: "act", a, id });
  }

  destroy() {
    this.timers.forEach(clearInterval);
    this.timers = [];
    this.host?.destroy();
    this.client?.destroy();
  }
}
