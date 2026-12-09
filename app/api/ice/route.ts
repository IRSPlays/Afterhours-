// ICE servers for WebRTC, so phones on DIFFERENT internets (home Wi-Fi, 4G, venue Wi-Fi) can connect.
// Direct phone-to-phone links usually fail across mobile networks; a TURN server relays the traffic.
//
// Set ONE of these in Vercel → Project → Settings → Environment Variables (they stay secret on the server):
//   Cloudflare:  CLOUDFLARE_TURN_KEY_ID + CLOUDFLARE_TURN_KEY_API_TOKEN   (Cloudflare dashboard → Realtime → TURN)
//   Metered:     METERED_TURN_API_KEY + METERED_TURN_APP   (APP = the "xxx" in xxx.metered.live)
// Without them, PeerJS's free shared TURN relay is used (works, but best-effort).
import { connection } from "next/server";

type Ice = { urls: string | string[]; username?: string; credential?: string };

const STUN: Ice[] = [{ urls: ["stun:stun.cloudflare.com:3478", "stun:stun.l.google.com:19302"] }];
// PeerJS's public relay (the same one PeerJS uses by default)
const PEERJS_TURN: Ice[] = [
  { urls: ["turn:eu-0.turn.peerjs.com:3478", "turn:us-0.turn.peerjs.com:3478"], username: "peerjs", credential: "peerjsp" },
];

async function withTimeout(url: string, init: RequestInit) {
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 4000);
  try {
    return await fetch(url, { ...init, signal: ctl.signal, cache: "no-store" });
  } finally {
    clearTimeout(t);
  }
}

async function cloudflare(): Promise<Ice[] | null> {
  const id = process.env.CLOUDFLARE_TURN_KEY_ID, token = process.env.CLOUDFLARE_TURN_KEY_API_TOKEN;
  if (!id || !token) return null;
  const r = await withTimeout(`https://rtc.live.cloudflare.com/v1/turn/keys/${id}/credentials/generate-ice-servers`, {
    method: "POST",
    headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
    body: JSON.stringify({ ttl: 86400 }),
  });
  if (!r.ok) throw new Error(`cloudflare ${r.status}`);
  const j = (await r.json()) as { iceServers?: Ice[] | Ice };
  const list = Array.isArray(j.iceServers) ? j.iceServers : j.iceServers ? [j.iceServers] : [];
  // port 53 is blocked by most browsers; drop those URLs
  return list
    .map((s) => ({ ...s, urls: (Array.isArray(s.urls) ? s.urls : [s.urls]).filter((u) => !/:53(\?|$)/.test(u)) }))
    .filter((s) => s.urls.length);
}

async function metered(): Promise<Ice[] | null> {
  const key = process.env.METERED_TURN_API_KEY, app = process.env.METERED_TURN_APP;
  if (!key || !app) return null;
  const r = await withTimeout(`https://${app}.metered.live/api/v1/turn/credentials?apiKey=${encodeURIComponent(key)}`, {});
  if (!r.ok) throw new Error(`metered ${r.status}`);
  return (await r.json()) as Ice[];
}

export async function GET() {
  await connection(); // fresh credentials for every request, never prerendered
  let relay: Ice[] | null = null;
  let source = "peerjs";
  for (const [name, get] of [["cloudflare", cloudflare], ["metered", metered]] as const) {
    try {
      relay = await get();
      if (relay?.length) {
        source = name;
        break;
      }
    } catch (e) {
      console.error("TURN credentials failed:", name, (e as Error).message);
    }
  }
  const iceServers = [...STUN, ...(relay?.length ? relay : PEERJS_TURN)];
  return Response.json({ iceServers, source }, { headers: { "Cache-Control": "no-store" } });
}
