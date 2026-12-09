// Peer-to-peer multiplayer over WebRTC (PeerJS). The host's phone runs the game;
// the others send their position and receive snapshots. No game server needed.
import type { DataConnection, Peer as PeerT } from "peerjs";
import type { ClientMsg, HostMsg } from "./types";

const PREFIX = "afterhours-funfair-v1-";
const CODE_CHARS = "ACDEFHJKMNPRTUVWXY3479";

export function makeCode() {
  return Array.from({ length: 4 }, () => CODE_CHARS[Math.floor(Math.random() * CODE_CHARS.length)]).join("");
}

// By default the free PeerJS cloud does matchmaking. To self-host, set NEXT_PUBLIC_PEER_HOST
// (and optionally NEXT_PUBLIC_PEER_PORT / NEXT_PUBLIC_PEER_PATH / NEXT_PUBLIC_PEER_SECURE).
function peerOptions() {
  const host = process.env.NEXT_PUBLIC_PEER_HOST;
  if (!host) return { debug: 0 };
  return {
    debug: 0,
    host,
    port: Number(process.env.NEXT_PUBLIC_PEER_PORT || 443),
    path: process.env.NEXT_PUBLIC_PEER_PATH || "/",
    secure: process.env.NEXT_PUBLIC_PEER_SECURE !== "false",
  };
}

async function newPeer(id?: string): Promise<PeerT> {
  const { Peer } = await import("peerjs");
  return new Promise((resolve, reject) => {
    const peer = id ? new Peer(id, peerOptions()) : new Peer(peerOptions());
    const timer = setTimeout(() => reject(new Error("Couldn't reach the matchmaking server. Check your internet.")), 12000);
    peer.on("open", () => {
      clearTimeout(timer);
      resolve(peer);
    });
    peer.on("error", (e: { type?: string; message?: string }) => {
      clearTimeout(timer);
      reject(Object.assign(new Error(e.message || "Network error"), { type: e.type }));
    });
  });
}

export class HostNet {
  conns = new Map<string, DataConnection>(); // peer id -> conn
  playerOf = new Map<string, string>(); // peer id -> player id
  onMsg: (playerId: string | null, peerId: string, m: ClientMsg) => void = () => {};
  onClose: (playerId: string) => void = () => {};
  private constructor(public peer: PeerT, public code: string) {}

  static async create(): Promise<HostNet> {
    for (let i = 0; i < 4; i++) {
      const code = makeCode();
      try {
        const peer = await newPeer(PREFIX + code);
        const h = new HostNet(peer, code);
        peer.on("connection", (c) => h.attach(c));
        peer.on("disconnected", () => peer.reconnect());
        return h;
      } catch (e) {
        if ((e as { type?: string }).type !== "unavailable-id") throw e;
      }
    }
    throw new Error("Couldn't create a room. Try again.");
  }

  private attach(c: DataConnection) {
    c.on("open", () => this.conns.set(c.peer, c));
    c.on("data", (d) => {
      const m = d as ClientMsg;
      if (m.type === "hello") this.playerOf.set(c.peer, m.id);
      this.onMsg(this.playerOf.get(c.peer) ?? null, c.peer, m);
    });
    const gone = () => {
      this.conns.delete(c.peer);
      const pid = this.playerOf.get(c.peer);
      if (pid) this.onClose(pid);
    };
    c.on("close", gone);
    c.on("error", gone);
  }

  broadcast(m: HostMsg) {
    for (const c of this.conns.values()) if (c.open) c.send(m);
  }

  sendTo(peerId: string, m: HostMsg) {
    const c = this.conns.get(peerId);
    if (c?.open) c.send(m);
  }

  destroy() {
    this.peer.destroy();
  }
}

export class ClientNet {
  onMsg: (m: HostMsg) => void = () => {};
  onClose: () => void = () => {};
  private constructor(public peer: PeerT, public conn: DataConnection) {}

  static async join(code: string): Promise<ClientNet> {
    const peer = await newPeer();
    const conn = peer.connect(PREFIX + code.toUpperCase().trim(), { reliable: true });
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`No game found with code ${code.toUpperCase()}.`)), 10000);
      conn.on("open", () => {
        clearTimeout(timer);
        resolve();
      });
      peer.on("error", (e: { type?: string }) => {
        clearTimeout(timer);
        reject(new Error(e.type === "peer-unavailable" ? `No game found with code ${code.toUpperCase()}.` : "Connection failed."));
      });
    });
    const n = new ClientNet(peer, conn);
    conn.on("data", (d) => n.onMsg(d as HostMsg));
    conn.on("close", () => n.onClose());
    return n;
  }

  send(m: ClientMsg) {
    if (this.conn.open) this.conn.send(m);
  }

  destroy() {
    this.peer.destroy();
  }
}
