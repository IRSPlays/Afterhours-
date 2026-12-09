// Peer-to-peer multiplayer over WebRTC (PeerJS). The host's phone runs the game;
// the others send their position and receive snapshots. No game server needed.
//
// Phones on real networks drop out all the time (screen off, app switch, Wi-Fi ↔ 4G), so both
// sides heal themselves: the host keeps its room code registered and notices silent clients;
// clients reconnect to the host on their own.
import type { DataConnection, Peer as PeerT } from "peerjs";
import type { ClientMsg, HostMsg } from "./types";

const PREFIX = "afterhours-funfair-v1-";
const CODE_CHARS = "ACDEFHJKMNPRTUVWXY3479";
/** A client that sends nothing for this long is treated as gone (it pings every 1.5 s). */
const SILENT_MS = 6000;
/** Skip a snapshot for a client whose channel still has this much unsent (it's on a slow link). */
const BACKLOG = 48 * 1024;

export function makeCode() {
  return Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
}

// By default the free PeerJS cloud does matchmaking. To self-host, set NEXT_PUBLIC_PEER_HOST
// (and optionally NEXT_PUBLIC_PEER_PORT / NEXT_PUBLIC_PEER_PATH / NEXT_PUBLIC_PEER_SECURE).
//
// Different internets (one phone on 4G, another on Wi-Fi): phones can rarely reach each other directly,
// so traffic goes through a TURN relay. /api/ice hands out relay credentials (Cloudflare / Metered if
// configured on the server, else PeerJS's free public relay).
type Ice = { urls: string | string[]; username?: string; credential?: string };
let icePromise: Promise<Ice[] | null> | null = null;

export function iceServers(): Promise<Ice[] | null> {
  if (!icePromise) {
    icePromise = (async () => {
      const turn = process.env.NEXT_PUBLIC_TURN_URL;
      if (turn) {
        return [
          { urls: "stun:stun.l.google.com:19302" },
          { urls: turn.split(","), username: process.env.NEXT_PUBLIC_TURN_USER, credential: process.env.NEXT_PUBLIC_TURN_PASS },
        ];
      }
      try {
        const ctl = new AbortController();
        const t = setTimeout(() => ctl.abort(), 5000);
        const r = await fetch("/api/ice", { signal: ctl.signal, cache: "no-store" });
        clearTimeout(t);
        if (!r.ok) return null;
        const j = (await r.json()) as { iceServers?: Ice[] };
        return j.iceServers?.length ? j.iceServers : null;
      } catch {
        return null; // PeerJS's built-in defaults (incl. its public relay) are used instead
      }
    })();
    // credentials expire: fetch fresh ones for the next game
    icePromise.then(() => setTimeout(() => (icePromise = null), 6 * 3600 * 1000));
  }
  return icePromise;
}

async function peerOptions() {
  const host = process.env.NEXT_PUBLIC_PEER_HOST;
  const ice = await iceServers();
  // ?relay in the URL forces everything through the TURN relay: a quick way to check it works
  const relayOnly = typeof location !== "undefined" && location.search.includes("relay");
  const base = {
    debug: 0,
    ...(ice ? { config: { iceServers: ice, iceCandidatePoolSize: 2, ...(relayOnly ? { iceTransportPolicy: "relay" as const } : {}) } } : {}),
  };
  if (!host) return base;
  return {
    ...base,
    host,
    port: Number(process.env.NEXT_PUBLIC_PEER_PORT || 443),
    path: process.env.NEXT_PUBLIC_PEER_PATH || "/",
    secure: process.env.NEXT_PUBLIC_PEER_SECURE !== "false",
  };
}

async function newPeer(id?: string): Promise<PeerT> {
  const { Peer } = await import("peerjs");
  const opts = await peerOptions();
  return new Promise((resolve, reject) => {
    const peer = id ? new Peer(id, opts) : new Peer(opts);
    const timer = setTimeout(() => {
      peer.destroy();
      reject(new Error("Couldn't reach the matchmaking server. Check your internet."));
    }, 15000);
    // Only for the first connection: afterwards errors while offline are normal and must NOT destroy
    // the peer (that would kill the room code for good).
    const onErr = (e: { type?: string; message?: string }) => {
      clearTimeout(timer);
      peer.off("error", onErr);
      peer.destroy();
      reject(Object.assign(new Error(e.message || "Network error"), { type: e.type }));
    };
    peer.on("open", () => {
      clearTimeout(timer);
      peer.off("error", onErr);
      resolve(peer);
    });
    peer.on("error", onErr);
  });
}

/** Keep a peer registered with the matchmaking server (needed for anyone to (re)join by code). */
function keepRegistered(peer: PeerT, refresh: boolean) {
  let wait = 1000;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const tryNow = (soon = false) => {
    if (peer.destroyed) return;
    if (soon) {
      // the network just came back: forget the backoff and try right away
      wait = 500;
      if (timer) clearTimeout(timer);
      timer = null;
    }
    if (timer) return;
    timer = setTimeout(() => {
      timer = null;
      if (peer.destroyed || !peer.disconnected) return;
      try {
        peer.reconnect();
      } catch {
        /* retried below */
      }
      wait = Math.min(wait * 2, 8000);
      setTimeout(() => peer.disconnected && tryNow(), wait + 2000);
    }, wait);
  };
  peer.on("disconnected", () => tryNow());
  peer.on("open", () => (wait = 1000));
  peer.on("error", () => {}); // e.g. "network" / "server-error" while offline: the retry loop handles it
  // The link to the server can die silently (phone switched apps or networks); re-register when
  // the page comes back or the network returns, and every so often just in case.
  const kick = () => {
    if (peer.destroyed) return;
    if (refresh && !peer.disconnected) {
      try {
        peer.disconnect(); // keeps existing data connections; only drops the server link
      } catch {
        /* ignore */
      }
    }
    tryNow(true);
  };
  const onVis = () => document.visibilityState === "visible" && kick();
  document.addEventListener("visibilitychange", onVis);
  addEventListener("online", kick);
  const iv = setInterval(() => document.visibilityState === "visible" && kick(), 45000);
  return () => {
    document.removeEventListener("visibilitychange", onVis);
    removeEventListener("online", kick);
    clearInterval(iv);
    if (timer) clearTimeout(timer);
  };
}

export class HostNet {
  conns = new Map<string, DataConnection>(); // peer id -> conn
  playerOf = new Map<string, string>(); // peer id -> player id
  private seen = new Map<string, number>(); // peer id -> last message time
  onMsg: (playerId: string | null, peerId: string, m: ClientMsg) => void = () => {};
  onClose: (playerId: string) => void = () => {};
  private stopKeep: () => void = () => {};
  private reaper: ReturnType<typeof setInterval>;
  private constructor(public peer: PeerT, public code: string) {
    this.reaper = setInterval(() => this.reap(), 1000);
  }

  static async create(): Promise<HostNet> {
    for (let i = 0; i < 4; i++) {
      const code = makeCode();
      try {
        const peer = await newPeer(PREFIX + code);
        const h = new HostNet(peer, code);
        peer.on("connection", (c) => h.attach(c));
        h.stopKeep = keepRegistered(peer, true);
        return h;
      } catch (e) {
        if ((e as { type?: string }).type !== "unavailable-id") throw e;
      }
    }
    throw new Error("Couldn't create a room. Try again.");
  }

  /** True while the room code can be joined (registered with the matchmaking server). */
  get online() {
    return !this.peer.disconnected && !this.peer.destroyed;
  }

  private attach(c: DataConnection) {
    c.on("open", () => {
      this.conns.set(c.peer, c);
      this.seen.set(c.peer, Date.now());
    });
    c.on("data", (d) => {
      this.seen.set(c.peer, Date.now());
      const m = d as ClientMsg;
      if (m.type === "ping") return;
      if (m.type === "hello") this.playerOf.set(c.peer, m.id);
      this.onMsg(this.playerOf.get(c.peer) ?? null, c.peer, m);
    });
    c.on("close", () => this.drop(c));
    c.on("error", () => this.drop(c));
  }

  private drop(c: DataConnection) {
    if (this.conns.get(c.peer) !== c) return; // already dropped (or replaced)
    this.conns.delete(c.peer);
    this.seen.delete(c.peer);
    try {
      c.close();
    } catch {
      /* ignore */
    }
    const pid = this.playerOf.get(c.peer);
    // only report the player gone if they haven't already come back on a newer connection
    if (pid && ![...this.conns.keys()].some((k) => this.playerOf.get(k) === pid)) this.onClose(pid);
  }

  /** A phone that loses signal or gets killed never says goodbye: notice the silence. */
  private reap() {
    const now = Date.now();
    for (const [peerId, c] of this.conns) if (now - (this.seen.get(peerId) ?? now) > SILENT_MS) this.drop(c);
  }

  private backedUp(c: DataConnection) {
    return (c.dataChannel?.bufferedAmount ?? 0) > BACKLOG;
  }

  /** droppable: fine to skip for a client on a slow link (the next snapshot replaces it). */
  broadcast(m: HostMsg, droppable = false) {
    for (const c of this.conns.values()) if (c.open && !(droppable && this.backedUp(c))) c.send(m);
  }

  sendTo(peerId: string, m: HostMsg) {
    const c = this.conns.get(peerId);
    if (c?.open) c.send(m);
  }

  destroy() {
    clearInterval(this.reaper);
    this.stopKeep();
    this.peer.destroy();
  }
}

export class ClientNet {
  onMsg: (m: HostMsg) => void = () => {};
  /** Lost the host; `reconnecting` says whether we're trying to get back. */
  onDrop: (reconnecting: boolean) => void = () => {};
  /** Back with the host after a drop (send hello again). */
  onBack: () => void = () => {};
  private conn: DataConnection | null = null;
  private ping: ReturnType<typeof setInterval>;
  private silent: ReturnType<typeof setInterval>;
  private lastHeard = Date.now();
  private closed = false;
  private retrying = false;
  private stopKeep: () => void;

  private constructor(public peer: PeerT, private code: string) {
    this.ping = setInterval(() => this.send({ type: "ping" }), 1500);
    // the host sends 10 snapshots a second; a long silence means the link is dead even if not "closed"
    this.silent = setInterval(() => {
      if (this.conn && !this.retrying && Date.now() - this.lastHeard > SILENT_MS) this.lost();
    }, 1000);
    this.stopKeep = keepRegistered(peer, false);
  }

  static async join(code: string): Promise<ClientNet> {
    const c = code.toUpperCase().trim();
    const peer = await newPeer();
    const n = new ClientNet(peer, c);
    try {
      await n.connect();
    } catch (e) {
      n.destroy();
      throw e;
    }
    return n;
  }

  private connect() {
    const peer = this.peer;
    const conn = peer.connect(PREFIX + this.code, { reliable: true });
    return new Promise<void>((resolve, reject) => {
      const fail = (msg: string) => {
        clearTimeout(timer);
        peer.off("error", onErr);
        try {
          conn.close();
        } catch {
          /* ignore */
        }
        reject(new Error(msg));
      };
      const timer = setTimeout(
        () => fail(`Couldn't connect to game ${this.code}. If the code is right, the host's phone may be locked or on a different network — try again.`),
        20000,
      );
      const onErr = (e: { type?: string }) => {
        if (e.type === "peer-unavailable") fail(`No game found with code ${this.code}. Is the host's phone still on the game screen?`);
        else if (e.type === "network" || e.type === "server-error" || e.type === "socket-error") fail("No internet connection.");
      };
      peer.on("error", onErr);
      conn.on("open", () => {
        clearTimeout(timer);
        peer.off("error", onErr);
        this.conn = conn;
        this.lastHeard = Date.now();
        conn.on("data", (d) => {
          this.lastHeard = Date.now();
          this.onMsg(d as HostMsg);
        });
        conn.on("close", () => this.conn === conn && this.lost());
        conn.on("error", () => this.conn === conn && this.lost());
        resolve();
      });
    });
  }

  private async lost() {
    if (this.closed || this.retrying) return;
    this.retrying = true;
    try {
      this.conn?.close();
    } catch {
      /* ignore */
    }
    this.conn = null;
    this.onDrop(true);
    for (let i = 0; i < 40 && !this.closed; i++) {
      await new Promise((r) => setTimeout(r, Math.min(1000 + i * 500, 4000)));
      if (this.closed) return;
      if (this.peer.disconnected) continue; // wait for the matchmaking link to come back first
      try {
        await this.connect();
        this.retrying = false;
        this.onBack();
        return;
      } catch {
        /* keep trying */
      }
    }
    this.retrying = false;
    if (!this.closed) this.onDrop(false);
  }

  send(m: ClientMsg) {
    if (this.conn?.open) this.conn.send(m);
  }

  destroy() {
    this.closed = true;
    clearInterval(this.ping);
    clearInterval(this.silent);
    this.stopKeep();
    this.peer.destroy();
  }
}
