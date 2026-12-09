// One object that runs a match, whether you're the host, a client, or alone.
import { DEFAULT_SETTINGS, PLAYER_COLORS, type MoveMode, type Settings } from "./config";
import type { LatLon } from "./geo";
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
  get simulated() {
    return this.move === "joystick";
  }
  code = "";
  connected = true;
  host?: HostNet;
  client?: ClientNet;

  // local player input, written by the game view every frame
  pos = { x: 0, y: 0, z: 0 };
  heading = 0;
  flash = false;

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
    net.onClose = () => {
      s.connected = false;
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
    if (m.type === "in") applyInput(this.state, pid, m.x, m.y, m.heading, m.flash, m.z ?? 0);
    else if (m.type === "act") applyAction(this.state, pid, m.a, m.id);
  }

  start(origin: LatLon | null, move: MoveMode) {
    if (!this.isAuthority) return;
    this.origin = origin;
    this.move = move;
    this.state = createGame(this.settings, this.lobby);
    this.lastSeq = this.state.seq;
    this.host?.broadcast({ type: "start", origin, move, state: this.state });
    this.timers.push(setInterval(() => this.hostTick(), 100));
    this.onChange();
  }

  private hostTick() {
    const s = this.state;
    if (!s) return;
    applyInput(s, this.myId, this.pos.x, this.pos.y, this.heading, this.flash, this.pos.z);
    step(s, 0.1);
    this.drainEvents();
    this.tick++;
    this.host?.broadcast({ type: "snap", state: s });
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
      this.state = m.state;
      this.drainEvents();
    } else if (m.type === "kick") {
      this.connected = false;
      this.onChange();
    }
  }

  private sendInput() {
    this.client?.send({ type: "in", x: this.pos.x, y: this.pos.y, z: this.pos.z, heading: this.heading, flash: this.flash });
  }

  private drainEvents() {
    const s = this.state;
    if (!s) return;
    for (const e of s.events) {
      if (e.seq <= this.lastSeq) continue;
      this.lastSeq = e.seq;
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
