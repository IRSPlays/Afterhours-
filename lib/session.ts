// One object that runs a match, whether you're the host, a client, or alone.
import { DEFAULT_SETTINGS, PLAYER_COLORS, type MoveMode, type Settings } from "./config";
import type { LatLon } from "./geo";
import { getMap, markPlayed, saveMap } from "./maps";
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
  private crumbsSent = -1;
  host?: HostNet;
  client?: ClientNet;

  // local player input, written by the game view every frame
  pos = { x: 0, y: 0, z: 0 };
  heading = 0;
  flash = false;
  /** microphone loudness 0..1 (lib/mic.ts), sent to the host with the position */
  noise = 0;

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
        this.host?.sendTo(peer, { type: "start", origin: this.origin, move: this.move, state: this.state });
      } else {
        if (!this.lobby.find((l) => l.id === m.id)) {
          if (this.lobby.length >= 4) return this.host?.sendTo(peer, { type: "kick", reason: "Game is full (4 players)." });
          const used = new Set(this.lobby.map((l) => l.color));
          const color = PLAYER_COLORS.find((c) => !used.has(c)) ?? PLAYER_COLORS[0];
          this.lobby.push({ id: m.id, name: m.name.slice(0, 12) || "GUEST", color });
        }
        this.pushLobby();
      }
      this.onChange();
      return;
    }
    if (!this.state || !pid) return;
    if (m.type === "act" && m.a === "finishmap") return; // only the host opens the park
    if (m.type === "in") applyInput(this.state, pid, m.x, m.y, m.heading, m.flash, m.z ?? 0, m.n ?? 0);
    else if (m.type === "act") applyAction(this.state, pid, m.a, m.id);
  }

  start(origin: LatLon | null, move: MoveMode) {
    if (!this.isAuthority) return;
    this.origin = origin;
    this.move = move;
    const plan = this.mapPlan;
    const saved = this.settings.layout === "map" && plan.mode === "saved" && plan.id ? getMap(plan.id) : null;
    if (saved) markPlayed(saved.id);
    this.savedMap = saved ? saved.id : null;
    this.state = createGame(this.settings, this.lobby, saved?.crumbs, saved?.lift);
    this.lastSeq = this.state.seq;
    this.host?.broadcast({ type: "start", origin, move, state: this.state });
    this.timers.push(setInterval(() => this.hostTick(), 100));
    this.onChange();
  }

  private hostTick() {
    const s = this.state;
    if (!s) return;
    applyInput(s, this.myId, this.pos.x, this.pos.y, this.heading, this.flash, this.pos.z, this.noise);
    // Real elapsed time (capped): browsers slow timers down, and the game clock shouldn't crawl.
    const now = performance.now();
    const dt = this.lastTickAt ? Math.min(0.5, Math.max(0.02, (now - this.lastTickAt) / 1000)) : 0.1;
    this.lastTickAt = now;
    step(s, dt);
    this.drainEvents();
    this.tick++;
    // The walked map is big and rarely changes: send it only while mapping, when it changed,
    // and every few seconds as a safety net. Clients keep their copy.
    const sendCrumbs = s.phase === "mapping" || s.crumbs.length !== this.crumbsSent || this.tick % 30 === 0;
    if (sendCrumbs) this.crumbsSent = s.crumbs.length;
    const { crumbs, ...rest } = s;
    this.host?.broadcast({ type: "snap", state: sendCrumbs ? s : rest }, true);
    void crumbs;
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
      this.state = { ...m.state, crumbs };
      this.drainEvents();
    } else if (m.type === "kick") {
      this.kickReason = m.reason;
      this.connected = false;
      this.client?.destroy();
      this.onChange();
    }
  }

  private sendInput() {
    this.client?.send({ type: "in", x: this.pos.x, y: this.pos.y, z: this.pos.z, heading: this.heading, flash: this.flash, n: this.noise });
  }

  /** The walk just finished on the host: keep it on this phone for next time. */
  private saveWalk() {
    const s = this.state;
    if (!s || !this.isAuthority || this.savedMap !== null) return;
    const p = this.mapPlan;
    const m = saveMap(p.name, p.spot, s.crumbs, p.id ?? undefined, [s.lift.x, s.lift.y, s.lift.z ?? 0]);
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
