"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Sound } from "@/lib/audio";
import { BATTERY_MAX, ESCAPE_TIME, REVIVE_COST, ROOM_MAX, scaleOf } from "@/lib/config";
import { angleDiff, bearing, clamp, dist, toLocal } from "@/lib/geo";
import { PathFilter } from "@/lib/pdr";
import { burstConfetti, drawBackdrop, drawRadar, drawWorld, floatText, project, shownPos, type Fonts, type Particle, type View } from "@/lib/render";
import { basisProjector, gyroBasis, headingBasis } from "@/lib/camera";
import type { World3D } from "@/lib/world3d";
import { LENS_HALF, type Sensors } from "@/lib/sensors";
import type { Session } from "@/lib/session";
import { availableAction, barrier, GAME_WIN, goalOf, LIFT_ROOM, LIFT_TIME, MAX_CRUMBS, MIN_CRUMBS, startLevel } from "@/lib/sim";
import { SNIFF_TIME, STILL } from "@/lib/ai";
import { levelOf, LEVELS } from "@/lib/levels";
import { mic, micLevel, setMic } from "@/lib/mic";
import type { GameEvent, GameState, MonsterKind, Phase, Player } from "@/lib/types";
import { enableSensors } from "./Lobby";
import { BoothGame, EndCard, Gadget, Gauges, GoalNote, LevelBrief, LiftTag, type LiftInfo, Prompt, type GaugeInfo, type Goal, type PromptInfo } from "./GameHud";
import { XRTracker, xrSupported } from "@/lib/xr";
import { occlusion } from "@/lib/occlusion";
import { camDepth } from "@/lib/camdepth";
import { perf, RES_K, setLow, setRes, type Res } from "@/lib/perf";
import { useWakeLock } from "@/lib/wakelock";

/** Visible horizontal FOV of a camera feed shown with object-fit: cover. */
function coverFov(v: HTMLVideoElement | null, w: number, h: number, half = 34) {
  if (!v || !v.videoWidth) return 0;
  // half the lens's field of view across the long side: main camera ~68°, ultra-wide ~104°, telephoto ~30°
  const tanLong = Math.tan((half * Math.PI) / 180);
  const long = Math.max(v.videoWidth, v.videoHeight);
  const tanW = tanLong * (v.videoWidth / long);
  const scale = Math.max(w / v.videoWidth, h / v.videoHeight);
  const visible = w / (v.videoWidth * scale);
  return (2 * Math.atan(tanW * visible) * 180) / Math.PI;
}

/** Average brightness of the camera picture, 0..1 (a tiny 8×8 copy, twice a second). */
let lumCanvas: HTMLCanvasElement | null = null;
function sampleLuma(v: HTMLVideoElement): number | null {
  if (!v.videoWidth) return null;
  lumCanvas ??= document.createElement("canvas");
  lumCanvas.width = lumCanvas.height = 8;
  const c = lumCanvas.getContext("2d", { willReadFrequently: true });
  if (!c) return null;
  try {
    c.drawImage(v, 0, 0, 8, 8);
    const d = c.getImageData(0, 0, 8, 8).data;
    let sum = 0;
    for (let i = 0; i < d.length; i += 4) sum += 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    return sum / (64 * 255);
  } catch {
    return null;
  }
}

interface Hud {
  phase: Phase;
  clock: string;
  coins: number;
  tickets: number;
  ticketsNeeded: number;
  lives: number;
  battery: number;
  flash: boolean;
  poppers: number;
  down: boolean;
  action: ReturnType<typeof availableAction>;
  power: number;
  escape: number;
  oob: boolean;
  signal: number | null;
  safe: string | null;
  roomLeft: number;
  connected: boolean;
  reconnecting: boolean;
  /** client: the host's game clock stopped (host phone locked / app switched) */
  stalled: boolean;
  /** host: room code not registered right now (new players can't join until it's back) */
  roomOffline: boolean;
  accuracy: number;
  xrLost: boolean;
  crumbs: number;
  /** motion tracker range (m) and how many guests are on it */
  range: number;
  contacts: number;
  /** the level being played, and seconds left in the Lift ride */
  level: number;
  liftLeft: number;
  /** the next thing to do, this level's gauge, the one thing to do this second, and what's in your hands */
  goal: Goal | null;
  gauge: GaugeInfo | null;
  prompt: PromptInfo | null;
  carry: string | null;
  lift: LiftInfo | null;
  cool: number;
  /** how this level went, shown on the Lift ride */
  sum: string;
}

const JOY_MOTION = 0.9; // m/s that counts as "moving" when there's no motion sensor (same as the host's)

/** This level's own gauge (lib/levels.ts gauge). */
function gaugeOf(s: GameState, me: Player, noise: number): GaugeInfo | null {
  if (s.phase !== "dark" || me.down) return null;
  const L = levelOf(s.level);
  switch (L.rule) {
    case "pieces":
      return { label: L.gauge, k: (me.gauge ?? 100) / 100, good: true };
    case "crystals":
      return { label: L.gauge, k: (me.gauge ?? 100) / 100, good: true, noise: Math.max(noise, me.loud ?? 0) };
    case "machines": {
      const B = barrier(s);
      return {
        label: L.gauge, k: me.expose ?? 0, good: false,
        ...(me.carry && !s.exit ? { line: `BARRIER ${B.open ? "OPEN" : "SHUT"} · ${Math.ceil(B.left)}s`, lineHot: B.open } : {}),
      };
    }
    case "party": {
      const near = s.monsters.filter((m) => m.state !== "away" && m.state !== "popped" && dist(m, me) < 9);
      if (!near.length) return null;
      const held = near.filter((m) => m.watched).length;
      return { label: L.gauge, k: held / near.length, good: true, line: `${held} FROZEN · ${near.length - held} MOVING` };
    }
    case "relay":
      return {
        label: L.gauge, k: me.gaze ?? 0, good: false,
        ...(s.due !== undefined && !s.exit ? { line: `TICKET RUNS OUT IN ${Math.max(0, Math.ceil(s.due - s.t))}s` } : {}),
      };
  }
}

/** The one thing to do this second, if there is one. */
function promptOf(s: GameState, me: Player, moving: number): PromptInfo | null {
  // (safe in the Lift or a hiding room, none of it applies to you)
  if (s.phase !== "dark" || me.down || (me.room !== null && !me.roomKicked)) return null;
  const L = levelOf(s.level);
  const left = s.ev ? s.ev.until - s.t : 0;
  if (L.rule === "pieces") {
    const m = s.monsters.find((x) => x.target === me.id && (x.state === "sniff" || (x.state === "hunt" && dist(x, me) < 4.5)));
    if (m?.state === "sniff") return { title: "HOLD STILL", sub: moving > STILL ? "It feels that. Stop." : "It's smelling the air next to you.", tone: "bad", left: clamp((m.timer ?? 0) / SNIFF_TIME, 0, 1), bad: moving };
    if (m) return { title: "FREEZE", sub: "Stop walking. Don't move the phone.", tone: "bad" };
  } else if (L.rule === "crystals") {
    if (s.ev?.kind === "roar") return { title: "MOVE NOW", sub: "The cave is roaring. They can't hear you.", tone: "good", left: clamp(left / 10, 0, 1) };
    if (s.monsters.some((m) => m.state === "hunt" && m.target === me.id && dist(m, me) < 5)) return { title: "SHHH", sub: "Stop. Don't speak. Let it lose you.", tone: "bad", bad: me.loud ?? 0 };
  } else if (L.rule === "machines") {
    if (s.monsters.some((m) => m.state === "hunt" && m.target === me.id)) return { title: "GET OUT OF SIGHT", sub: "Round a corner, or into another room.", tone: "bad" };
    if ((me.expose ?? 0) > 0.35) return { title: "IT SEES YOU", sub: "Step out of its stare. Now.", tone: "warn" };
  } else if (L.rule === "party") {
    if (s.ev?.kind === "statues") return { title: "DON'T MOVE", sub: moving > STILL ? "They can see you moving." : "Not until the music comes back.", tone: "bad", left: clamp(left / 5, 0, 1), bad: moving };
    if (s.ev?.kind === "music") return { title: "MUSICAL STATUES", sub: "Get ready to stand still.", tone: "warn", left: clamp(left / 7, 0, 1) };
  } else if ((me.gaze ?? 0) > 0.3) return { title: "LOOK AWAY", sub: "Turn round. Don't put it on your camera.", tone: "bad" };
  return null;
}

interface Card { id: number; kind: string; title: string; sub?: string; tag?: string; dur: number }
interface Toast { id: number; text: string; color?: string }

const fmt = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

function camClock(t: number) {
  const base = 23 * 3600 + 47 * 60 + 12 + t;
  const h = Math.floor(base / 3600) % 24;
  const m = Math.floor((base % 3600) / 60);
  const s = Math.floor(base % 60);
  return `${h >= 12 ? "PM" : "AM"} ${String(h % 12 || 12).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")}`;
}

let uid = 0;

/** Turn test: shows which way the phone thinks you turned, with a FLIP for browsers that get it backwards. */
function TurnTest({ sensors, onFlip }: { sensors: Sensors; onFlip: () => void }) {
  const ref = useRef<number | null>(null);
  const [d, setD] = useState(0);
  const [, force] = useState(0);
  useEffect(() => {
    const iv = setInterval(() => {
      if (!sensors.gyro) return force((n) => n + 1);
      if (ref.current === null) ref.current = sensors.gyroHeading;
      setD(angleDiff(ref.current, sensors.gyroHeading));
    }, 120);
    return () => clearInterval(iv);
  }, [sensors]);
  const big = Math.abs(d) >= 15;
  return (
    <div className="turn-test">
      <div className="kicker">TURN TEST · TURN SLOWLY TO YOUR RIGHT</div>
      <div className={`turn-read ${big ? (d > 0 ? "right" : "left") : ""}`}>
        {!sensors.gyro ? "WAITING FOR GYRO…" : !big ? "· STRAIGHT ·" : d > 0 ? `RIGHT ${Math.round(d)}° →` : `← LEFT ${Math.round(-d)}°`}
      </div>
      <div className="turn-row">
        <button
          className="btn"
          onClick={() => {
            ref.current = null;
            setD(0);
          }}
        >
          RESET
        </button>
        <button
          className="btn"
          onClick={() => {
            sensors.setFlipTurn(!sensors.flipTurn);
            localStorage.setItem("ah-flip", sensors.flipTurn ? "1" : "0");
            ref.current = null;
            setD(0);
            onFlip();
          }}
        >
          SAYS LEFT? FLIP <small>{sensors.flipTurn ? "FLIPPED" : "NORMAL"}</small>
        </button>
      </div>
    </div>
  );
}

/** A party popper (Twemoji art, CC-BY 4.0: see public/art/CREDITS.md). */
export function PopperIcon() {
  // eslint-disable-next-line @next/next/no-img-element
  return <img src="/art/popper.svg" alt="" aria-hidden="true" />;
}

/** The Lift between levels. "ride": the doors slide shut, the car shakes and jolts, the floor counter rolls and
 *  lands on the next level. "open": the doors open again onto the new level. It's all one CSS timeline started
 *  from where the ride is now (negative delay), so a late join or a re-render doesn't restart it. */
function LiftDoors({ mode, level, left = 0, sum }: { mode: "ride" | "open"; level: number; left?: number; sum?: string }) {
  const [delay] = useState(() => (mode === "ride" ? -(LIFT_TIME - left) : 0));
  const k = mode === "ride" ? 1 - left / LIFT_TIME : 1;
  const next = Math.min(LEVELS.length - 1, mode === "ride" ? level + 1 : level);
  const lit = mode === "open" || k > 0.82 ? next : level;
  // the counter shows garbage floors on the way up, then lands
  const shown = mode === "open" || k > 0.82 ? String(next) : k < 0.16 ? String(level) : ["?", "█", String(level), "−1", "∞", "=)", "!"][Math.floor(k * 37) % 7];
  const msg = mode === "open"
    ? LEVELS[next].name
    : k > 0.82 ? `LEVEL ${next} · ${LEVELS[next].name}`
      : k > 0.5 && k < 0.62 ? "…"
        : ["PLEASE REMAIN CALM", "STAY IN THE LIFT", "GOING UP", "EVERYONE IS HAVING FUN =)"][Math.floor(k * 9) % 4];
  return (
    <div className={`lift-ride ${mode}`} style={{ ["--d" as string]: `${delay.toFixed(2)}s` }} aria-live="polite">
      <div className="lift-car">
        <div className="lift-door l"><i /></div>
        <div className="lift-door r"><i /></div>
        <div className="lift-head">
          <div className="lift-floors">
            {LEVELS.map((L) => <b key={L.n} className={L.n === lit ? "on" : ""}>{L.n}</b>)}
          </div>
          <span className="lift-arrow">▲</span>
        </div>
        <div className="lift-panel">
          <div className="lift-floor">{shown}</div>
          <div className="lift-name">{msg}</div>
          {mode === "ride" && sum && <div className="lift-sum">{sum}</div>}
          {mode === "ride" && <div className="lift-sub">Anyone who was down gets back up with one life.</div>}
        </div>
        <div className="lift-dim" />
      </div>
    </div>
  );
}

/** Garble a digit now and then when something is close: the pager is not built for this. */
const glitchText = (t: string, on: boolean) => (on && Math.random() < 0.25 ? t.replace(/\d/, "█") : t);

/** The staff pager in your hands: tracker, counters and the three physical buttons. */
function Pager({ hud, name, sense, trk, onLight, onPopper, onMenu }: {
  hud: Hud; name: string; sense: string; trk: React.RefObject<HTMLCanvasElement | null>;
  onLight: () => void; onPopper: () => void; onMenu: () => void;
}) {
  const dark = hud.phase === "dark";
  const alarm = dark && hud.contacts > 0;
  const L = levelOf(hud.level);
  const G = L.gui;
  const frac = clamp(hud.battery / BATTERY_MAX, 0, 1);
  const segs = Math.ceil(frac * 6);
  const lives = Math.max(3, hud.lives);
  const status = hud.safe
    ? `${hud.safe === LIFT_ROOM.name ? "IN LIFT" : "SAFE ROOM"} ${Math.ceil(hud.roomLeft)}s`
    : dark
      ? `PWR ${"▮".repeat(Math.round((1 - hud.power) * 5))}${"▯".repeat(5 - Math.round((1 - hud.power) * 5))}`
      : hud.phase === "flicker"
        ? "PWR UNSTABLE"
        : hud.phase === "mapping"
          ? `MAP ${hud.crumbs} SPOTS`
          : `${hud.clock.slice(0, 8)} · OPEN`;
  const note = hud.phase === "mapping"
    ? "walk EVERY path first"
    : hud.safe === LIFT_ROOM.name
      ? "in the Lift.\nsafe. for now."
      : dark
        ? L.cycle && hud.flash ? "keep it ON the face" : G.noteDark
        : hud.phase === "flicker"
          ? "lights going.\nget to the Lift??"
          : G.note;
  const coin = hud.signal === null ? "" : hud.signal < 6 ? " · ◎ HOT" : hud.signal < 14 ? " · ◎ WARM" : "";
  return (
    <div className={`pager lv${L.n} ${alarm ? "alarm" : ""} ${hud.phase === "flicker" ? "flicker" : ""} ${dark ? "dark" : ""}`}>
      <div className="pg-body" aria-hidden="true" />
      <svg className="pg-crack" aria-hidden="true" viewBox="0 0 384 60" preserveAspectRatio="none">
        <path d="M272 6 L279 19 L276 31 L284 44 M279 19 L292 24 L301 22 M276 31 L262 38" />
      </svg>
      <i className="pg-screw" aria-hidden="true" />
      <i className="pg-hole" aria-hidden="true" />
      <div className="pg-label" aria-hidden="true">{G.device}</div>
      <div className="pg-name">{G.owner} ({name.slice(0, 10)})</div>
      <div className="pg-led">
        <span>{alarm ? "PROXIM" : hud.phase === "flicker" ? "PWR?" : "RX"}</span>
        <i />
      </div>

      <div className="crt">
        <canvas ref={trk} className="trk" aria-label="Motion tracker" />
        <div className="trk-lbl">
          {glitchText(`${hud.range}m · ${hud.contacts ? `${hud.contacts} C0NTACT${hud.contacts > 1 ? "S" : ""}` : "CLE_R"}`, alarm)}
        </div>
        <div className="pg-stats">
          <div className="row">
            <span>{G.rows[0]}</span>
            <b key={hud.coins} className="bumpy">{glitchText(String(hud.coins).padStart(3, "0"), alarm)}</b>
          </div>
          <div className="row tix">
            <span>{G.rows[1]}</span>
            <b>{hud.tickets}/{hud.ticketsNeeded}</b>
          </div>
          <div className="row">
            <span>{G.rows[2]}</span>
            <b className="sq">{Array.from({ length: lives }, (_, i) => (i < hud.lives ? "■" : "□")).join("")}</b>
          </div>
          <div className={`row light ${frac < 0.17 ? "low" : ""}`}>
            <span>{G.rows[3]}</span>
            <b>{fmt(hud.battery)}</b>
          </div>
          <div className="segs" aria-hidden="true">
            {[0, 1, 2, 3, 4, 5].map((i) => <i key={i} className={i < segs ? "on" : ""} />)}
          </div>
          <div className="st">{status}</div>
          <div className="st dim">{sense}{coin}</div>
        </div>
        <div className="burn" aria-hidden="true">{G.burn}</div>
        <div className="dead" aria-hidden="true" />
        <div className="roll" aria-hidden="true" />
        <svg className="glass" aria-hidden="true" viewBox="0 0 236 128" preserveAspectRatio="none">
          <path d="M40 22 L53 31 L66 33 L84 46 M40 22 L27 9 L22 -2 M40 22 L21 30 L4 27 M40 22 L35 41 L41 58 L37 76 M53 31 L58 18" />
          <circle cx="40" cy="22" r="5" />
        </svg>
      </div>
      <div className="pg-tape" aria-hidden="true" />

      <button
        className={`pg-light ${hud.flash ? "on" : ""} ${frac < 0.17 ? "low" : ""} ${hud.battery <= 0 ? "empty" : ""}`}
        onClick={onLight}
        aria-label="Toggle flashlight"
      >
        <span>{hud.flash ? G.lightOn : G.light}</span>
      </button>
      <button className="pg-pop" disabled={hud.poppers <= 0 || hud.down} onClick={onPopper} aria-label="Throw party popper">
        <PopperIcon />×{hud.poppers}
      </button>
      <button className="pg-menu" onClick={onMenu}>
        <span className="worn">ME</span>NU
      </button>
      <div className="sticky">{note}</div>
    </div>
  );
}

/** The full-screen effect layers the game loop drives (found once). */
type Layers = Record<"dark" | "tint" | "danger" | "fringe" | "grain" | "glitch", HTMLElement | null>;

export default function Play({ session, sensors, sound, onExit }: { session: Session; sensors: Sensors; sound: Sound; onExit: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const glitchRef = useRef({ until: 0 });
  // the 3D layer loads in the background; until it's ready (or if WebGL is missing) the 2D drawings are used.
  // It's rebuilt from scratch, on a fresh canvas, whenever the graphics setting changes (some of what HIGH
  // costs, like smoothed edges and the motion-blur buffer, can only be chosen when a canvas is made).
  const w3dMod = useRef<typeof import("@/lib/world3d") | null>(null);
  const w3dLow = useRef<boolean | null>(null);
  const build3d = useCallback(() => {
    const host = glHost.current, mod = w3dMod.current;
    if (!host || !mod) return;
    world3d.current?.dispose();
    world3d.current = null;
    gl.current?.remove();
    const c = document.createElement("canvas");
    c.className = "gl";
    host.appendChild(c);
    gl.current = c;
    w3dLow.current = perf.low;
    world3d.current = mod.World3D.create(c, perf.low);
  }, []);
  useEffect(() => {
    let dead = false;
    import("@/lib/world3d").then((mod) => {
      if (dead) return;
      w3dMod.current = mod;
      build3d();
    }).catch(() => {});
    return () => {
      dead = true;
      world3d.current?.dispose();
      world3d.current = null;
      gl.current?.remove();
      gl.current = null;
    };
  }, [build3d]);
  const video = useRef<HTMLVideoElement>(null);
  const bg = useRef<HTMLCanvasElement>(null);
  const fx = useRef<HTMLCanvasElement>(null);
  const gl = useRef<HTMLCanvasElement | null>(null);
  const glHost = useRef<HTMLDivElement>(null);
  const trk = useRef<HTMLCanvasElement>(null);
  const trkAt = useRef(0);
  const world3d = useRef<World3D | null>(null);
  const joyKnob = useRef<HTMLElement>(null);

  const [hud, setHud] = useState<Hud | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [shake, setShake] = useState(0);
  const [paused, setPaused] = useState(false);
  const [needTap, setNeedTap] = useState(session.move !== "ar" && !sensors.stream && !sensors.camAllowed && !sensors.cameraError && !sensors.gpsFix && !sensors.compass);
  // AR / step modes share one calibration: centre spot + common landmark.
  const needsCal = session.move === "ar" || session.move === "steps";
  const [calibrated, setCalibrated] = useState(!needsCal);
  const calibratedRef = useRef(!needsCal);
  calibratedRef.current = calibrated;
  // checking/off/nosupport = waiting for the player to choose; "steps" = they chose step tracking
  const [xrState, setXrState] = useState<"checking" | "off" | "nosupport" | "starting" | "on" | "steps">(session.move === "ar" ? "checking" : "steps");
  const [xrError, setXrError] = useState<string | null>(null);
  const xr = useRef<XRTracker | null>(null);
  const yaw = useRef(0);
  const tickRef = useRef<(ms: number) => void>(() => {});
  const fovZoom = useRef(1);
  const mvAvg = useRef(0);

  // Keep the screen on: you walk without touching it, and a locked phone stops sending its position
  // (a locked HOST phone freezes the game for everyone).
  useWakeLock();

  useEffect(() => {
    if (session.move === "ar") xrSupported().then((ok) => setXrState(ok ? "off" : "nosupport"));
  }, [session]);
  const [hasCam, setHasCam] = useState(!!sensors.stream);
  const [bump, setBump] = useState(0);
  // the Lift doors opening onto a new level (for a moment after the "level" event)
  // the level's three rules, up while the doors open
  const [brief, setBrief] = useState<number | null>(null);
  const [booth, setBooth] = useState<string | null>(null);
  const boothRef = useRef<string | null>(null);
  boothRef.current = booth;
  /** Level 1: when and where the last sonar ping went off */
  const pingRef = useRef<{ at: number; x: number; y: number } | null>(null);
  const [liftOpen, setLiftOpen] = useState<{ n: number; at: number } | null>(null);

  const flash = useRef(false);
  const local = useRef({ x: 0, y: 0, z: 0, simHeading: 0, joy: { x: 0, y: 0 }, gpsSeen: -1, distSeen: -1, tx: 0, ty: 0, keys: new Set<string>(), pfOn: false, drift: 0, lastT: -1, lastTAt: 0, hunters: new Set<string>(), sx: 0, sy: 0, run: 0, slowAt: 0, lumAt: 0, lum: 0.5 });
  const pf = useRef(new PathFilter());
  const calSrc = useRef<"gyro" | "compass" | "sim" | null>(null);
  const particles = useRef<Particle[]>([]);
  const jump = useRef<{ at: number; tint: string; kind?: MonsterKind } | null>(null);
  const timing = useRef({ note: 0, beat: 0, ping: 0, buzz: 0, breath: 0, phantom: 0, scrape: 0, ghostsAt: 0, ghosts: [] as { x: number; y: number }[], playingAt: 0 });
  const view = useRef<{ w: number; h: number; heading: number; pitch: number }>({ w: 400, h: 800, heading: 0, pitch: 0 });
  const fonts = useRef<Fonts>({ hud: "monospace", type: "monospace", display: "sans-serif", party: "cursive" });

  const toast = useCallback((text: string, color?: string) => {
    const id = ++uid;
    setToasts((ts) => [...ts.filter((t) => t.text !== text).slice(-3), { id, text, color }]);
    setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== id)), 2900);
  }, []);
  const toastRef = useRef(toast);
  toastRef.current = toast;
  const showCard = useCallback((c: Omit<Card, "id">) => {
    const id = ++uid;
    setCard({ ...c, id });
    setTimeout(() => setCard((cur) => (cur?.id === id ? null : cur)), c.dur * 1000);
  }, []);
  const vibrate = (p: number | number[]) => {
    try {
      navigator.vibrate?.(p);
    } catch {
      /* unsupported */
    }
  };

  /** Where on screen is this world point? (for effects) */
  const screenPos = useCallback((x: number, y: number) => {
    const v = view.current;
    const p = project({ ...v, me: { x: local.current.x, y: local.current.y } } as unknown as View, { x, y }, 0.5);
    return p.visible ? { x: p.x, y: p.y - p.size } : { x: v.w / 2, y: v.h * 0.6 };
  }, []);

  // ------------------------------------------------------------ events from the game
  useEffect(() => {
    const nameOf = (s: GameState | null, pid?: string) => (pid && s?.players[pid]?.name) || "SOMEONE";
    session.onEvent = (e: GameEvent) => {
      const s = session.state;
      const mine = e.pid === session.myId;
      const who = nameOf(s, e.pid);
      const P = particles.current;
      switch (e.kind) {
        case "coin":
          if (mine) {
            const combo = s?.players[session.myId]?.combo ?? 1;
            sound.coin(combo);
            const sp = screenPos(e.x!, e.y!);
            floatText(P, sp.x, sp.y, `+${e.n}${e.text ? " " + e.text : ""}`, "#ffd94a", e.text ? 32 : 26);
            vibrate(15);
          }
          setBump((b) => b + 1);
          break;
        case "battery":
          if (mine) {
            sound.battery();
            const sp = screenPos(e.x!, e.y!);
            floatText(P, sp.x, sp.y, "+1:00 LIGHT", "#5dff9b", 28);
            vibrate(40);
          } else toast(`${who} FOUND A BATTERY`, "#5dff9b");
          break;
        case "ticket": {
          sound.ticket();
          const need = s?.settings.tickets ?? 3;
          const word = levelOf(s?.level).ticket;
          showCard({ kind: "ticket", tag: "ADMIT ONE", title: `${word} ${e.n}/${need}`, sub: levelOf(s?.level).rule === "crystals" || levelOf(s?.level).rule === "machines" ? `${mine ? "You" : who} got it to the Lift.` : mine ? "You found one." : `${who} found one.`, dur: 3.2 });
          burstConfetti(P, view.current.w / 2, view.current.h * 0.45, 70, 10);
          vibrate([60, 40, 60]);
          break;
        }
        case "unlock":
          sound.unlock();
          toast(`${e.text} UNLOCKED · SAFE ROOM`, "#ffcf6e");
          break;
        case "deny":
          if (mine) {
            sound.deny();
            toast(e.text ?? "CAN'T", "#ff6b6b");
          }
          break;
        case "caught":
        case "down":
          if (mine) setBooth(null);
          if (mine && e.text === "NO AIR") {
            // nothing got you: you just ran out
            sound.gasp();
            vibrate([400, 100, 400]);
            if (e.kind === "caught") showCard({ kind: "caught", tag: "OUT OF AIR", title: "YOU BLACKED OUT", sub: `${e.n} left. Get to the Lift or a blue pocket.`, dur: 3.2 });
          } else if (mine) {
            const m = s?.monsters.find((mm) => mm.name === e.text);
            jump.current = { at: performance.now() / 1000, tint: m?.tint ?? "#ff4fa3", kind: m?.kind };
            sound.caught(m?.kind);
            setShake(1);
            setTimeout(() => setShake(0), 550);
            vibrate([250, 80, 350]);
            flash.current = false;
            if (e.kind === "caught")
              setTimeout(() => showCard({ kind: "caught", tag: `${e.text} FOUND YOU`, title: levelOf(s?.level).n === 3 ? "GOTCHA =)" : "IT GOT YOU", sub: `${e.n} ${e.n === 1 ? "life" : "lives"} left. Walk away from it now: it can't touch you for a few seconds.`, dur: 3.2 }), 900);
          } else {
            toast(e.kind === "down" ? `${who} IS DOWN · ${REVIVE_COST}◎ TO GET THEM UP` : `${who} WAS CAUGHT`, "#ff4fa3");
            if (e.kind === "down") sound.deny();
          }
          break;
        case "revive":
          sound.unlock();
          if (mine) showCard({ kind: "lights", tag: "WELCOME BACK", title: "GET UP", sub: `${e.text} got you back on your feet.`, dur: 3 });
          else toast(`${who} IS BACK`, "#7dffa8");
          break;
        case "pop": {
          const d = dist(local.current, { x: e.x!, y: e.y! });
          if (d < 40) sound.pop();
          const sp = screenPos(e.x!, e.y!);
          burstConfetti(P, sp.x, sp.y, 90, 11);
          if (mine) floatText(P, sp.x, sp.y - 40, "POP! +150", "#ff9fd0", 34);
          toast(`${e.text} POPPED · BACK SOON`, "#ff9fd0");
          vibrate(80);
          break;
        }
        case "prize":
          if (mine) {
            sound.prize();
            showCard({ kind: "ticket", tag: "PRIZE", title: e.text ?? "PRIZE", dur: 2.4 });
          }
          break;
        case "popper":
          sound.lure(levelOf(s?.level).n);
          {
            const lure = levelOf(s?.level).lure;
            toast(mine ? `${lure} THROWN · THEY'LL FOLLOW IT` : `${who} USED A ${lure}`, "#ff9fd0");
          }
          break;
        case "flicker":
          sound.flicker();
          if (levelOf(s?.level).cycle) sound.say("Attention, guests. The park is now closing.");
          showCard({ kind: "warn", tag: "⚠ WARNING", title: "POWER UNSTABLE", sub: levelOf(s?.level).cycle ? "The lights are failing. Guests move when you aren't looking." : "The lights are going. Whatever lives here is waking up.", dur: 3.4 });
          vibrate([100, 60, 100]);
          break;
        case "blackout":
          sound.blackout();
          {
            const L = levelOf(s?.level);
            if (L.cycle) {
              setTimeout(() => sound.say("Lights out. Enjoy the party."), 1800);
              showCard({ kind: "blackout", tag: `BLACKOUT #${e.n}`, title: "LIGHTS OUT", sub: `They come out in the dark. ${e.text ? e.text + " somewhere in the house." : ""}`, dur: 4.2 });
            } else showCard({ kind: "blackout", tag: `LEVEL ${L.n} · ${L.name}`, title: L.n === 4 ? "IT'S BEHIND YOU" : "LIGHTS OUT", sub: e.text ?? "", dur: 4.2 });
            if (L.n >= 2 && /[a-z]{4}/i.test(L.pa)) setTimeout(() => sound.say(L.pa.toLowerCase()), 1800);
          }
          setBrief(null);
          vibrate([400, 100, 200]);
          break;
        case "lightson":
          sound.lightsOn();
          setTimeout(() => sound.say("Power restored. Thank you for your patience."), 600);
          flash.current = false;
          showCard({ kind: "lights", tag: `SURVIVED BLACKOUT #${e.n}`, title: "LIGHTS ON", sub: "The guests have gone back to the party. Booths are open. Earn a ticket before it goes dark again.", dur: 3.8 });
          break;
        case "mapdone":
          sound.unlock();
          showCard({ kind: "lights", tag: `${e.n} SPOTS MAPPED`, title: "HOUSE MAPPED", sub: `${session.savedMap ? `Saved on this phone as ${session.state?.settings.mapName ?? "a map"}: next time it opens straight away. ` : session.savedMap === false ? "Couldn't save this map (phone storage full: bin an old map in the lobby). " : ""}Everything in the game is on the paths you walked.`, dur: 4.2 });
          break;
        case "exitopen":
          sound.win();
          showCard({ kind: "exit", tag: `ALL ${levelOf(s?.level).ticket}S FOUND`, title: e.text ?? "THE LIFT IS OPEN", sub: levelOf(s?.level).rule === "pieces" ? "Back to the Lift, everyone. Then hold still while the pieces join up." : "Back to the Lift. Everyone still standing has to be inside it together.", dur: 4.5 });
          break;
        case "roomkick":
          if (mine) {
            sound.deny();
            toast("YOU'VE BEEN IN HERE TOO LONG · GET OUT", "#ff4fa3");
          }
          break;
        case "safe":
          if (mine) toast(`SAFE · ${e.text} · ${ROOM_MAX}s`, "#ffcf6e");
          break;
        case "level": {
          const L = levelOf(e.n);
          sound.ding();
          sound.liftDoors(1.3, 0.55);
          const at = Date.now();
          setLiftOpen({ n: L.n, at });
          setTimeout(() => setLiftOpen((o) => (o?.at === at ? null : o)), 2600);
          pingRef.current = null;
          setBooth(null);
          setTimeout(() => setBrief(L.n), 1500);
          setTimeout(() => setBrief((b) => (b === L.n ? null : b)), 19000);
          if (L.n !== 0 || (s?.t ?? 0) > 5) vibrate([60, 60, 60]);
          break;
        }
        case "liftgo":
          // the doors shut (the ride itself is drawn by LiftDoors), the car starts, jolts halfway
          sound.ding();
          sound.liftDoors(1.4, 0.3);
          setTimeout(() => sound.liftRumble(), 1700);
          setTimeout(() => vibrate([250]), 6100);
          flash.current = false;
          vibrate([100, 200, 100, 200, 400]);
          break;
        case "relay":
          if (levelOf(s?.level).rule === "party") {
            sound.ding();
            toast(e.text ?? "ANOTHER TICKET", "#ffd23f");
            break;
          }
          sound.deny();
          toast(e.text ?? "TOO SLOW", "#ff3a3a");
          vibrate([200, 100, 200]);
          break;
        case "sniff":
          if (mine) {
            sound.sniff();
            // (no buzzing now: the phone's own buzz would feel like moving)
          }
          break;
        case "passed":
          if (mine) {
            sound.unlock();
            toast("IT'S GONE · +100", "#7dffa8");
          }
          break;
        case "shift":
          sound.flicker();
          sound.roar();
          toast("THE ROOMS ARE SHIFTING", "#ffe27a");
          break;
        case "water":
          if (mine) {
            sound.gulp();
            toast("ALMOND WATER · HEAD CLEARER", "#cfeaf5");
          }
          break;
        case "carry":
          if (mine) {
            if (e.text === "crystal") sound.crystal();
            else sound.prize();
            toast(e.text === "crystal" ? "CRYSTAL · CARRY IT TO THE LIFT" : "TICKET · TAKE IT TO THE BARRIER", "#ffd23f");
            vibrate([40, 40, 40]);
          } else toast(`${who} HAS A ${e.text === "crystal" ? "CRYSTAL" : "TICKET"}`, "#ffd23f");
          break;
        case "drop":
          toast(mine ? "YOU DROPPED IT" : `${who} DROPPED THEIR ${e.text === "crystal" ? "CRYSTAL" : "TICKET"}`, "#ff6b6b");
          break;
        case "ping":
          sound.sonar();
          pingRef.current = { at: performance.now() / 1000, x: e.x!, y: e.y! };
          if (mine) vibrate(80);
          break;
        case "roar":
          sound.roar();
          vibrate([500, 60, 300, 60, 200]);
          break;
        case "air":
          if (mine) {
            sound.gasp();
            toast(e.text ?? "AIR LOW", "#6fb4ff");
            vibrate([80, 80, 80]);
          }
          break;
        case "spotted":
          sound.cackle();
          if (mine) vibrate([300, 60, 300]);
          else toast(`${who} HAS BEEN SPOTTED`, "#ffb347");
          break;
        case "lost_you":
          if (mine) {
            sound.away();
            toast("IT LOST YOU", "#7dffa8");
          }
          break;
        case "statues":
          if (e.text === "stop") sound.scratch();
          else sound.say("Musical statues!", false);
          break;
        case "moved":
          sound.scream();
          toast(mine ? "YOU MOVED" : `${who} MOVED`, "#ff3a3a");
          break;
        case "rage":
          sound.scream();
          toast(mine ? "YOU LOOKED TOO LONG" : `${who} LOOKED AT IT`, "#ff3a3a");
          vibrate([200, 50, 200, 50, 200]);
          break;
        case "barricade":
          sound.barricade();
          if (mine) toast("BARRICADED · KEEP WALKING", "#ffcf9a");
          break;
        case "breakin":
          if (dist(local.current, { x: e.x!, y: e.y! }) < 12) sound.smash();
          toast("IT BROKE THROUGH", "#ff3a3a");
          break;
        case "game":
          if (mine && e.text) {
            sound.click();
            setBooth(e.text);
          }
          break;
        case "noise":
          if (mine) {
            toast("IT HEARD YOU · STOP", "#6affe0");
            vibrate([30, 30, 30, 30, 30]);
          }
          break;
        case "setlift":
          sound.unlock();
          toast(mine ? "THE LIFT WILL BE HERE" : `${who} MOVED THE LIFT`, "#ffd23f");
          break;
        case "won":
          sound.win();
          burstConfetti(P, view.current.w / 2, view.current.h * 0.4, 160, 13);
          break;
        case "lost":
          sound.caught();
          break;
      }
    };
    return () => {
      session.onEvent = () => {};
    };
  }, [session, sound, screenPos, showCard, toast]);

  // ------------------------------------------------------------ main loop
  useEffect(() => {
    const css = getComputedStyle(document.documentElement);
    const f = (n: string, fb: string) => css.getPropertyValue(n).trim() || fb;
    fonts.current = { hud: f("--font-hud", "monospace"), type: f("--font-type", "monospace"), display: f("--font-display", "sans-serif"), party: f("--font-party", "cursive") };
    if (video.current) sensors.attach(video.current);
    // the lobby only asked for the camera; it starts here, when it's actually shown
    if (!sensors.stream && sensors.camAllowed && video.current && session.move !== "ar") {
      sensors.startCamera(video.current).then(() => setHasCam(!!sensors.stream));
    }
    document.documentElement.classList.add("in-play"); // (globals.css: hides the menu screens' grain overlays)
    // debug handle for testing (open the page with ?debug)
    if (location.search.includes("debug")) Object.assign(window, { __afterhours: session, __sound: sound, __w3d: world3d, __depth: camDepth, __startLevel: startLevel });
    // camera depth model for hiding monsters behind real things (downloads ~19 MB once, then cached)
    if (occlusion.on && session.move !== "ar") camDepth.start();
    setHasCam(!!sensors.stream);

    const st = session.state;
    // start at your real position / the centre of the park
    if (session.move !== "gps") {
      // everyone starts together in the middle; spread slightly so markers don't overlap
      local.current.x = (Math.random() - 0.5) * 1.5;
      local.current.y = -0.5;
      local.current.tx = local.current.x;
      local.current.ty = local.current.y;
    }
    if (st) {
      const p = st.players[session.myId];
      if (p && (p.x || p.y)) {
        local.current.x = local.current.tx = p.x;
        local.current.y = local.current.ty = p.y;
      }
    }

    const onKey = (e: KeyboardEvent, down: boolean) => {
      const k = e.key.toLowerCase();
      if (["w", "a", "s", "d", "arrowup", "arrowdown", "arrowleft", "arrowright", "q", "e"].includes(k)) {
        if (down) local.current.keys.add(k);
        else local.current.keys.delete(k);
      }
      if (down && k === "f") toggleFlashRef.current();
    };
    const kd = (e: KeyboardEvent) => onKey(e, true);
    const ku = (e: KeyboardEvent) => onKey(e, false);
    addEventListener("keydown", kd);
    addEventListener("keyup", ku);

    let raf = 0;
    let last = performance.now();
    let hudAt = 0;
    let layers: Layers | null = null;
    let staticAt = 0;
    let trkRO: ResizeObserver | null = null;
    const trkSize = { w: 0, h: 0 };
    const tick = (nowMs: number) => {
      const now = nowMs / 1000;
      const dt = Math.min(0.1, (nowMs - last) / 1000);
      last = nowMs;
      const L = local.current;
      const s = session.state;
      if (!s) return;
      const me = s.players[session.myId];

      // --- orientation
      sensors.update(dt);
      const k = L.keys;
      if (k.has("arrowleft") || k.has("q")) L.simHeading -= 90 * dt;
      if (k.has("arrowright") || k.has("e")) L.simHeading += 90 * dt;
      L.simHeading = (L.simHeading + 360) % 360;
      const X = xr.current;
      const xrOn = !!X?.active;
      const stepLike = !xrOn && (session.move === "steps" || session.move === "ar");
      let heading: number, pitch: number;
      let projYaw: number | null = null; // non-null = draw with the full-orientation camera projection
      if (xrOn) {
        // Real AR tracking: exact position and direction straight from the camera.
        const wv = X!.world();
        heading = wv.heading;
        pitch = wv.pitch ?? 0;
        // Only trust position while ARCore is really tracking; otherwise the world would follow you.
        if (X!.cal && X!.tracking) {
          L.x = L.tx = wv.x;
          L.y = L.ty = wv.y;
          L.z = wv.z;
        }
      } else if (stepLike) {
        // Gyro heading (steady near metal) rotated so 0° = the shared landmark.
        // Same sensor that was used to calibrate, or the zero direction would be meaningless.
        const src = calSrc.current ?? (sensors.gyro ? "gyro" : sensors.compass ? "compass" : "sim");
        if (calSrc.current && calSrc.current !== "gyro" && sensors.gyro && calibratedRef.current && !session.simulated) {
          // the gyro woke up after calibrating: its zero is different, so aim at the landmark again
          calSrc.current = null;
          calibratedRef.current = false;
          setCalibrated(false);
          toastRef.current("GYRO READY · AIM AT THE LANDMARK AGAIN");
        }
        const base = src === "gyro" ? sensors.gyroHeading : src === "compass" ? sensors.heading : L.simHeading;
        // + the gyro drift the path filter has worked out from where you could actually have walked
        heading = (base - yaw.current + L.drift + 720) % 360;
        pitch = sensors.pitch;
        if (src === "gyro" && sensors.gyro) projYaw = yaw.current - L.drift;
      } else if (!session.simulated && sensors.gyro) {
        // GPS mode: gyro for smooth, lag-free turning, corrected by the compass for true north
        const off = sensors.compass ? sensors.compassOffset : 0;
        heading = (sensors.gyroHeading - off + 720) % 360;
        pitch = sensors.pitch;
        projYaw = off;
      } else {
        heading = sensors.compass ? sensors.heading : L.simHeading;
        pitch = sensors.compass ? sensors.pitch : 0;
      }

      // --- position
      const useStick = session.simulated || (stepLike && !sensors.motion);
      if (stepLike && sensors.motion) {
        // pedometer dead-reckoning: each real step moves you one (cadence-based) stride the way you face
        // Until you've calibrated on the start spot, steps go in an unknown direction: ignore them
        // (otherwise they'd add map spots in the wrong place).
        if (L.distSeen < 0 || !calibratedRef.current) L.distSeen = sensors.distance;
        const n = sensors.distance - L.distSeen;
        if (n > 0) {
          L.distSeen = sensors.distance;
          const mapReady = s.phase !== "mapping" && s.crumbs.length >= MIN_CRUMBS;
          if (mapReady) {
            // Map-matched: keep you on the paths people walked, and learn the gyro's drift.
            const F = pf.current;
            if (!L.pfOn) {
              F.reset(L.tx, L.ty, true);
              L.pfOn = true;
            }
            F.step(n, (heading - L.drift + 360) % 360, s.crumbs);
            L.tx = F.x;
            L.ty = F.y;
          } else {
            L.pfOn = false;
            const h = (heading * Math.PI) / 180;
            L.tx += Math.sin(h) * n;
            L.ty += Math.cos(h) * n;
            const r = Math.hypot(L.tx, L.ty), lim = s.phase === "mapping" ? 999 : s.settings.radius;
            if (r > lim) {
              L.tx *= lim / r;
              L.ty *= lim / r;
            }
          }
        }
        if (L.pfOn && pf.current.confidence > 0.4) L.drift += (pf.current.bias - L.drift) * Math.min(1, dt * 0.4);
        L.x += (L.tx - L.x) * Math.min(1, dt * 5);
        L.y += (L.ty - L.y) * Math.min(1, dt * 5);
      }
      if (useStick) {
        let fwd = -L.joy.y, side = L.joy.x;
        if (k.has("w") || k.has("arrowup")) fwd += 1;
        if (k.has("s") || k.has("arrowdown")) fwd -= 1;
        if (k.has("a")) side -= 1;
        if (k.has("d")) side += 1;
        const h = (heading * Math.PI) / 180;
        const sp = 1.6 * dt * Math.max(0.5, scaleOf(s.settings.radius));
        L.x += (Math.sin(h) * fwd + Math.cos(h) * side) * sp;
        L.y += (Math.cos(h) * fwd - Math.sin(h) * side) * sp;
        const r = Math.hypot(L.x, L.y), lim = s.settings.radius + (session.move === "steps" ? 0 : 12);
        if (r > lim) {
          L.x *= lim / r;
          L.y *= lim / r;
        }
        L.tx = L.x;
        L.ty = L.y;
      } else if (session.move === "gps" && session.origin && sensors.gpsFix) {
        if (sensors.gpsCount !== L.gpsSeen) {
          const first = L.gpsSeen < 0;
          L.gpsSeen = sensors.gpsCount;
          const p = toLocal(session.origin, sensors.lat, sensors.lon);
          L.tx = p.x;
          L.ty = p.y;
          if (first) {
            L.x = p.x;
            L.y = p.y;
          }
        }
        const rate = clamp(10 / Math.max(sensors.accuracy, 1), 0.7, 3);
        L.x += (L.tx - L.x) * Math.min(1, dt * rate);
        L.y += (L.ty - L.y) * Math.min(1, dt * rate);
      }

      const battery = me?.battery ?? 0;
      if (battery <= 0 || me?.down) flash.current = false;
      if (!Number.isFinite(L.x) || !Number.isFinite(L.y)) Object.assign(L, { x: 0, y: 0, tx: 0, ty: 0 });
      if (!Number.isFinite(L.tx) || !Number.isFinite(L.ty)) Object.assign(L, { tx: L.x, ty: L.y });
      session.pos = { x: L.x, y: L.y, z: xrOn ? L.z : 0 };
      session.heading = heading;
      session.flash = flash.current;

      const dark = s.phase === "dark";
      const flashOn = flash.current && battery > 0;
      sensors.setTorch(flashOn && dark);

      // --- nearest threat
      let nearest: { d: number; rel: number; kind: MonsterKind; state: string } | null = null;
      if (dark) {
        for (const m of s.monsters) {
          if (m.state === "popped" || m.state === "away") continue;
          const d = dist(L, m);
          if (!nearest || d < nearest.d) nearest = { d, rel: angleDiff(heading, bearing(L, m)), kind: m.kind, state: m.state };
        }
      }
      const sk = scaleOf(s.settings.radius);
      const house = s.settings.space === "house";
      const near = house ? 6.5 : 18 * Math.max(sk, 0.5);
      const LV = levelOf(s.level);

      // --- light matching: the 3D layer's exposure follows how bright the real room is
      if (sensors.stream && video.current && nowMs - L.lumAt > 500) {
        L.lumAt = nowMs;
        const lum = sampleLuma(video.current);
        if (lum !== null) L.lum += (lum - L.lum) * 0.5;
      }
      if (world3d.current) world3d.current.exposure = sensors.stream ? clamp(0.55 + L.lum * 0.9, 0.55, 1.3) : 1;

      // --- the microphone (only a loudness number is sent)
      setMic(mic.allowed && s.settings.mic && (dark || s.phase === "flicker"), sound);
      session.noise = s.settings.mic && dark ? micLevel(dt, sound) : 0;
      // how much the phone moves (holding still is a rule on some levels); a joystick player's walking speed counts
      session.motion = !useStick && sensors.motion ? sensors.shake : undefined;

      // --- safety: indoors, a quick walk is fine, running is not
      const mv = Math.hypot(L.x - L.sx, L.y - L.sy) / Math.max(dt, 1 / 120);
      L.sx = L.x;
      L.sy = L.y;
      mvAvg.current += (Math.min(mv, 4) - mvAvg.current) * Math.min(1, dt * 4);
      L.run = mv > 2.3 ? L.run + dt : Math.max(0, L.run - dt * 2);
      if (house && L.run > 0.8 && now > L.slowAt) {
        L.slowAt = now + 6;
        toastRef.current("⚠ SLOW DOWN · NO RUNNING INDOORS", "#ffcf6e");
        vibrate([200, 100, 200]);
      }

      // --- Level 0: the hum gets louder and the lights stutter near a ticket piece
      let hum = 0;
      if (LV.rule === "pieces" && (dark || s.phase === "flicker")) {
        for (const it of s.items) if (it.kind === "piece") hum = Math.max(hum, clamp(1 - dist(L, it) / (house ? 7 : 20), 0, 1));
      }
      const danger = nearest ? clamp(1 - nearest.d / near, 0, 1) : 0;

      // --- CSS-driven layers. Each value goes only on the layers that use it: a value set on the whole play
      // screen makes the browser re-check the style of everything in it (the whole HUD) every time it changes.
      const el = root.current;
      if (el) {
        const w = innerWidth, h = innerHeight; // (the play screen fills the window: no layout read needed)
        let beam = flashOn ? Math.min(w, h) * 0.62 : 0;
        if (flashOn && battery < 20 && Math.random() < 0.15) beam *= 0.3 + Math.random() * 0.5;
        if (!layers || !layers.dark?.isConnected) {
          const q = (c: string) => el.querySelector<HTMLElement>(c);
          layers = { dark: q(".dark-layer"), tint: q(".beam-tint"), danger: q(".danger"), fringe: q(".cam-fringe"), grain: q(".static-layer"), glitch: q(".cam-glitch") } as Layers;
        }
        const css = (k: string, v: string, ...on: (HTMLElement | null)[]) => {
          for (const e of on) if (e && e.style.getPropertyValue(k) !== v) e.style.setProperty(k, v);
        };
        const Y = layers;
        css("--beam", `${Math.round(beam / 4) * 4}px`, Y.dark, Y.tint);
        css("--danger", danger.toFixed(1), Y.danger, Y.fringe);
        // static: the flicker phase crackles it, ~8 times a second (not every frame)
        const gNow = performance.now();
        if (gNow > staticAt) {
          staticAt = gNow + 120;
          css("--static", perf.low ? "0" : (danger * 0.35 + (s.phase === "flicker" ? Math.random() * 0.15 : 0)).toFixed(2), Y.grain);
        }
        // tracking glitch: a band tears across the tape now and then (more often in the dark / when close)
        if (!perf.low && gNow > glitchRef.current.until + 400 && Math.random() < (dark ? 0.006 : 0.0015) + danger * 0.02) {
          glitchRef.current.until = gNow + 90 + Math.random() * 220;
          css("--gy", `${Math.round(Math.random() * 90)}%`, Y.glitch);
          css("--gh", `${Math.round(8 + Math.random() * 40)}px`, Y.glitch);
          css("--gx", `${Math.round((Math.random() - 0.5) * 30)}px`, Y.glitch);
        }
        el.classList.toggle("glitching", gNow < glitchRef.current.until);
        el.classList.toggle("near", danger > 0);
        el.classList.toggle("phase-dark", dark);
        el.classList.toggle("phase-flicker", s.phase === "flicker");
        el.classList.toggle("flash-on", flashOn);
        if (el.dataset.lvl !== String(LV.n)) {
          el.dataset.lvl = String(LV.n);
          el.style.setProperty("--lvl-tint", LV.theme.tint);
          el.style.setProperty("--lvl-a", String(LV.theme.tintA));
          el.style.setProperty("--lvl-glow", LV.theme.glow);
        }
        el.classList.toggle("in-lift", s.phase === "lift");
        el.classList.toggle("inside", s.phase !== "mapping" && dist(L, s.lift) < 1.5);
        for (const k of ["shift", "roar", "statues"]) el.classList.toggle(`ev-${k}`, dark && s.ev?.kind === k);
        el.classList.toggle("humming", hum > 0.05 && Math.random() < hum * 0.5);
      }

      // --- Level 0: the rooms shift under you, and with your mind going the device starts to lie
      let tricks: { spin: number; ghosts?: { x: number; y: number }[] } | null = null;
      if (dark && LV.rule === "pieces" && me && !me.down) {
        const lost = clamp(1 - (me.gauge ?? 100) / 35, 0, 1);
        const T = timing.current;
        if (lost > 0 && now > T.ghostsAt) {
          T.ghostsAt = now + 5 + Math.random() * 6;
          T.ghosts = Math.random() < 0.4 + lost * 0.5 ? Array.from({ length: 1 + Math.round(lost * 2) }, () => ({ x: L.x + (Math.random() - 0.5) * 12, y: L.y + (Math.random() - 0.5) * 12 })) : [];
        }
        if (lost > 0 && now > T.phantom) {
          T.phantom = now + 7 + Math.random() * 10 * (1.4 - lost);
          sound.phantom(Math.random() < 0.5 ? -0.9 : 0.9);
        }
        const turning = s.ev?.kind === "shift" ? Math.sin(((s.ev.until - s.t) / 7) * Math.PI) * 170 : 0;
        tricks = { spin: turning + Math.sin(now * 0.9) * 28 * lost, ghosts: lost > 0 ? T.ghosts : undefined };
      }

      // --- canvases
      // 2D overlay: LOW draws at 0.75× (only labels and particles live here); HIGH caps at 1.5×
      const dpr = Math.max(0.4, (perf.low ? 1 : Math.min(1.5, devicePixelRatio || 1)) * RES_K[perf.res]);
      const w = innerWidth, h = innerHeight;
      view.current = { w, h, heading, pitch };
      for (const c of [fx.current, bg.current]) {
        if (c && c.width !== Math.round(w * dpr)) {
          c.width = Math.round(w * dpr);
          c.height = Math.round(h * dpr);
        }
      }
      if (!sensors.stream && bg.current) {
        const b = bg.current.getContext("2d")!;
        b.setTransform(dpr, 0, 0, dpr, 0, 0);
        drawBackdrop(b, w, h, heading, pitch, now);
      }
      const ctx = fx.current?.getContext("2d");
      if (ctx) {
        ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
        if (jump.current && now - jump.current.at > 1.7) jump.current = null;
        const fov = coverFov(video.current, w, h, LENS_HALF[sensors.lens]);
        const hf = fov > 10 && fov < 150 ? fov * fovZoom.current : 0;
        const eu = projYaw !== null && sensors.stream ? sensors.eulerDelayed() : null;
        const W3 = xrOn ? null : world3d.current;
        const basis = xrOn
          ? null
          : eu
            ? gyroBasis(eu, projYaw!, { x: L.x, y: L.y }, w, h, hf, sensors.height * 0.82)
            : headingBasis(heading, pitch, { x: L.x, y: L.y }, w, h, hf);
        const proj = xrOn
          ? X!.cal && X!.tracking
            ? (gx: number, gy: number, hm: number) => X!.project(gx, gy, hm, w, h)
            : () => null // tracking lost: hide the world rather than let it drift
          : basisProjector(basis!);
        const vw: View = {
          ctx, w, h, t: now, heading, pitch, me: { x: L.x, y: L.y }, myId: session.myId, s, dark, flashOn,
          fonts: fonts.current, particles: particles.current, jump: jump.current, radarBoost: (me?.radarUntil ?? 0) > s.t,
          bottomInset: 0, dt, hfov: hf, xr: proj, three: !!W3, noRadar: true,
          depth: xrOn ? X!.depth : null, dpr,
          ping: pingRef.current ? now - pingRef.current.at : undefined, pingAt: pingRef.current ?? undefined,
          spin: tricks ? tricks.spin : 0, ghosts: tricks?.ghosts,
        };
        drawWorld(vw);
        const tc = trk.current;
        if (tc) {
          // its size is measured only when it changes (reading it every frame can force a layout)
          if (!trkRO) {
            trkRO = new ResizeObserver(([e]) => {
              trkSize.w = e.contentRect.width;
              trkSize.h = e.contentRect.height;
            });
            trkRO.observe(tc);
            trkSize.w = tc.clientWidth;
            trkSize.h = tc.clientHeight;
          }
          const tw = trkSize.w, th = trkSize.h;
          if (tw && tc.width !== Math.round(tw * dpr)) {
            tc.width = Math.round(tw * dpr);
            tc.height = Math.round(th * dpr);
          }
          const t2 = tc.getContext("2d");
          if (t2 && tw && nowMs - trkAt.current > (perf.low ? 66 : 33)) {
            trkAt.current = nowMs;
            t2.setTransform(dpr, 0, 0, dpr, 0, 0);
            t2.clearRect(0, 0, tw, th);
            drawRadar(vw, { ctx: t2, cx: tw / 2, cy: th / 2 - 4, R: Math.min(tw, th) / 2 - 10, alarm: dark && danger > 0, scr: LV.gui.screen });
          }
        }
        if (gl.current) {
          const show = W3 ? "block" : "none";
          if (gl.current.style.display !== show) gl.current.style.display = show;
        }
        if (W3) W3.blur = !perf.low;
        if (W3 && basis) {
          const beamK = flashOn ? (battery < 20 && Math.random() < 0.15 ? 0.3 + Math.random() * 0.5 : 1) : 0;
          const occ = occlusion.on && (!!sensors.stream || location.search.includes("depthwasm"));
          if (occ) camDepth.capture(video.current, basis);
          W3.render({ basis, s, t: now, dt, dark, flashOn, beam: beamK, jump: jump.current, shown: shownPos, depth: occ ? camDepth.latest : null });
        }
      }

      // --- sound
      sound.update(s.phase, danger, s.level, hum, dark ? s.ev?.kind ?? null : null);
      // a guest has just started hunting YOU: it growls, from its direction
      for (const m of s.monsters) {
        const huntingMe = m.state === "hunt" && m.target === session.myId;
        if (huntingMe && !L.hunters.has(m.id)) sound.growl(Math.sin((angleDiff(heading, bearing(L, m)) * Math.PI) / 180), m.kind);
        if (huntingMe) L.hunters.add(m.id);
        else L.hunters.delete(m.id);
      }
      sound.setStatic(danger * 0.7);
      const T = timing.current;
      const hear = house ? 14 : 38 * Math.max(sk, 0.5);
      if (nearest && nearest.d < hear && now > T.note) {
        const pan = Math.sin((nearest.rel * Math.PI) / 180);
        const vol = Math.pow(1 - nearest.d / hear, 1.5) * 0.55;
        // the party's guests bring their music box; everything else is heard by its own sound
        if (LV.n === 3) {
          sound.musicBox(pan, vol);
          T.note = now + 0.28 + (nearest.d / hear) * 0.45;
        } else {
          sound.presence(nearest.kind, pan, vol * 1.6, nearest.d / hear, nearest.state);
          // (about as long as each one's recording, so they follow on instead of piling up)
          const run = nearest.state === "hunt";
          T.note = now + (nearest.kind === "runner" ? (run ? 1.85 : 0.8) : nearest.kind === "smiler" ? (run ? 1.3 : 2.2) : nearest.kind === "crawler" ? 2.4 : run ? 0.65 : 1.1) + (nearest.d / hear) * 1.2;
        }
      }
      // something close that you can't see: it breathes on the side it's on
      if (nearest && nearest.d < (house ? 3.2 : 7) && Math.abs(nearest.rel) > 55 && now > T.breath && s.ev?.kind !== "statues") {
        T.breath = now + 4.5 + Math.random() * 3;
        sound.breath(Math.sin((nearest.rel * Math.PI) / 180), 0.45);
      }
      // the host thinks this phone is in a booth game but it isn't on screen (the page was reloaded): leave it
      if (me?.playing && !boothRef.current) {
        T.playingAt ||= now;
        if (now - T.playingAt > 3) {
          T.playingAt = 0;
          session.act("boothwin", `${me.playing}:0`);
        }
      } else T.playingAt = 0;
      if (nearest && nearest.d < near && now > T.beat) {
        sound.heartbeat(0.3 + 0.4 * danger);
        T.beat = now + 0.42 + (nearest.d / near) * 0.9;
        if (nearest.d < near * 0.45) vibrate(30);
      }
      if (dark && now > T.ping) {
        sound.ping();
        T.ping = now + 2;
      }

      // --- HUD (10 Hz)
      if (nowMs - hudAt > (perf.low ? 200 : 125) && me) {
        hudAt = nowMs;
        const hs = { ...s, players: { ...s.players, [me.id]: { ...me, x: L.x, y: L.y } } };
        let signal: number | null = null;
        const trkRange = Math.round(((me.radarUntil ?? 0) > s.t ? 60 : 30) * Math.max(sk, 0.4));
        let trkContacts = 0;
        if (dark) for (const m of s.monsters) if (m.state !== "popped" && m.state !== "away" && dist(L, m) < trkRange) trkContacts++;
        for (const it of s.items) {
          if (it.kind !== "coin" && it.kind !== "bigcoin") continue;
          const d = dist(L, it);
          if (signal === null || d < signal) signal = d;
        }
        const room = me.room === LIFT_ROOM.id ? LIFT_ROOM : me.room ? s.rooms.find((r) => r.id === me.room) : null;
        setHud({
          phase: s.phase,
          clock: camClock(s.t),
          coins: s.coins,
          tickets: s.tickets,
          ticketsNeeded: s.settings.tickets,
          lives: me.lives,
          battery,
          flash: flashOn,
          poppers: me.poppers,
          down: me.down,
          action: availableAction(hs, me.id),
          power: dark ? clamp((s.phaseEnd - s.t) / (s.phaseEnd - s.phaseStart), 0, 1) : 0,
          escape: s.escape / ESCAPE_TIME,
          oob: s.phase === "mapping" ? false : session.move === "steps" ? Math.hypot(L.tx, L.ty) >= s.settings.radius - 0.05 : Math.hypot(L.x, L.y) > s.settings.radius + 6,
          signal: signal === null ? null : signal / Math.max(sk, 0.4),
          safe: room && !me.roomKicked && dark ? room.name : null,
          roomLeft: Math.max(0, ROOM_MAX - me.roomTime),
          connected: session.connected,
          reconnecting: session.reconnecting,
          stalled: (() => {
            if (session.isAuthority) return false;
            if (s.t !== L.lastT) {
              L.lastT = s.t;
              L.lastTAt = now;
            }
            return session.connected && now - L.lastTAt > 2.5;
          })(),
          roomOffline: !!session.host && !session.host.online,
          accuracy: sensors.accuracy,
          crumbs: s.crumbs.length,
          range: trkRange,
          contacts: trkContacts,
          xrLost: !!xr.current?.active && !!xr.current.cal && !xr.current.tracking,
          level: s.level,
          liftLeft: s.phase === "lift" ? Math.max(0, s.phaseEnd - s.t) : 0,
          ...(() => {
            const g = goalOf(hs, me.id);
            const at = g?.x !== undefined && g.y !== undefined ? { x: g.x, y: g.y } : null;
            const moving = session.motion ?? Math.min(1, mvAvg.current / JOY_MOTION);
            const st = me.stat;
            return {
              goal: g ? { text: g.text, urgent: !!g.urgent, dist: at ? dist(L, at) : null, rel: at ? angleDiff(heading, bearing(L, at)) : null } : null,
              gauge: gaugeOf(hs, hs.players[me.id], session.noise),
              prompt: promptOf(hs, hs.players[me.id], moving),
              carry: me.carry ? (me.carry === "crystal" ? "◆ CARRYING A CRYSTAL" : "★ CARRYING A TICKET") : null,
              lift: s.phase === "mapping" || s.phase === "lift" ? null : (() => {
                const inside = me.room === LIFT_ROOM.id || dist(L, s.lift) < 1.5;
                return {
                  dist: dist(L, s.lift), rel: angleDiff(heading, bearing(L, s.lift)), inside, go: !!s.exit,
                  safe: dark && me.room === LIFT_ROOM.id && !me.roomKicked ? Math.max(0, ROOM_MAX - me.roomTime) : null,
                  shut: me.roomKicked || (me.carry === "ticket" && !barrier(s).open),
                };
              })(),
              cool: me.cool ?? 0,
              sum: s.phase === "lift" ? `LEVEL ${s.level} CLEARED IN ${fmt(s.phaseStart - (s.levelStart ?? 0))}${st?.close ? ` · ${st.close} CLOSE CALL${st.close > 1 ? "S" : ""}` : ""} · CAUGHT ${st?.caught ?? 0}` : "",
            };
          })(),
        });
      }
    };
    tickRef.current = tick;
    // the browser's frame loop; while AR runs, the AR session drives tick() instead.
    //
    // Frame-rate governor. Watches the frame rate the WHOLE game, not just at the start: phones get hot after
    // a few minutes and slow themselves down, so a game that starts smooth can turn laggy later. When frames
    // keep running long it gives things up one at a time, cheapest loss first, and never flips back and forth:
    //   1. HIGH: fewer pixels in the 3D layer (dynamic resolution, 1× down to 0.65×)
    //   2. the camera AI for hiding monsters behind walls runs less often, then pauses (it's the biggest heater)
    //   3. the priciest screen effects go (html.lean: the night grade on the camera, the jumping scratches)
    //   4. LOW graphics (unless the player picked HIGH themselves: then it only suggests it)
    //   5. on LOW: a lower resolution (unless the player picked one)
    // LOW also caps drawing at 30 fps.
    let lastDraw = 0;
    const gov = { avg: 0, n: 0, at: 0, slow: 0, fast: 0, step: 0, start: 0, told: false };
    const loop = (ms: number) => {
      raf = requestAnimationFrame(loop);
      if (xr.current?.active) return;
      if (perf.low && ms - lastDraw < 30) return;
      const frameMs = lastDraw ? ms - lastDraw : 16;
      lastDraw = ms;
      // the graphics setting changed (menu or governor): rebuild the 3D layer and re-tune the camera
      if (w3dLow.current !== null && w3dLow.current !== perf.low) {
        build3d();
        sensors.applyRes();
        if (perf.low && !occlusion.chosen) camDepth.stop();
        else if (occlusion.on && session.move !== "ar") camDepth.start();
      }
      tick(ms);
      // ignore one-off hitches (a card, a hidden tab) and the first seconds (loading)
      if (!gov.start) gov.start = ms + 2500;
      if (ms < gov.start || frameMs > 250 || document.hidden) return;
      gov.avg += frameMs;
      gov.n++;
      if (ms - gov.at < 1000) return;
      const avg = gov.avg / gov.n;
      gov.at = ms;
      gov.avg = gov.n = 0;
      const W3 = world3d.current;
      // HIGH aims for 60 fps (slow = under ~42), LOW is capped at 30 (slow = under ~24)
      const slowMs = perf.low ? 42 : 24;
      if (avg > slowMs) {
        gov.slow++;
        gov.fast = 0;
      } else {
        gov.fast++;
        gov.slow = 0;
      }
      // 1. dynamic resolution (HIGH): down after 2 slow seconds, back up only after 6 quick ones
      if (W3 && !perf.low) {
        if (gov.slow >= 2 && W3.scale > 0.65) {
          W3.scale = Math.max(0.65, W3.scale - 0.1);
          gov.slow = 0;
          return;
        }
        if (gov.fast >= 6 && avg < 18 && W3.scale < 1) {
          W3.scale = Math.min(1, W3.scale + 0.05);
          gov.fast = 0;
        }
      }
      if (gov.slow < 3) return; // the steps below only after 3 slow seconds in a row
      gov.slow = 0;
      const fps = Math.round(1000 / avg);
      // 2. the camera AI: half as often, then paused
      if (camDepth.state === "ready" || camDepth.state === "loading") {
        if (camDepth.minGap < 400) {
          camDepth.minGap = 400;
          return;
        }
        if (!occlusion.chosen) {
          camDepth.stop();
          toastRef.current("PHONE IS HOT · WALL HIDING PAUSED");
          return;
        }
      }
      // 3. the priciest screen effects (the night colour grade on the camera, the jumping scratches)
      if (!perf.low && !document.documentElement.classList.contains("lean")) {
        document.documentElement.classList.add("lean");
        return;
      }
      // 4. LOW graphics
      if (!perf.low) {
        if (!perf.chosen) {
          setLow(true, false);
          toastRef.current(`LOW GRAPHICS ON (${fps} FPS) · CHANGE IN MENU`);
        } else if (!gov.told) {
          gov.told = true;
          toastRef.current(`RUNNING SLOW (${fps} FPS) · TRY LOW GRAPHICS IN MENU`);
        }
        return;
      }
      // 5. LOW and still slow: fewer pixels
      if (!perf.resChosen && perf.res !== "xlow") {
        perf.res = perf.res === "high" ? "medium" : perf.res === "medium" ? "low" : "xlow";
        sensors.applyRes();
      }
    };
    raf = requestAnimationFrame(loop);
    return () => {
      cancelAnimationFrame(raf);
      xr.current?.end();
      removeEventListener("keydown", kd);
      removeEventListener("keyup", ku);
      setMic(false, sound);
      document.documentElement.classList.remove("in-play", "lean");
      trkRO?.disconnect();
    };
  }, [session, sensors, sound, build3d]);

  // ------------------------------------------------------------ input handlers
  const toggleFlash = useCallback(() => {
    const me = session.state?.players[session.myId];
    if (!me || me.down) return;
    if (me.battery <= 0) {
      sound.deny();
      toast("FLASHLIGHT DEAD · FIND A BATTERY", "#ff6b6b");
      return;
    }
    flash.current = !flash.current;
    sound.torch(flash.current);
  }, [session, sound, toast]);
  const toggleFlashRef = useRef(toggleFlash);
  toggleFlashRef.current = toggleFlash;

  const doAction = () => {
    if (!hud?.action) return;
    sound.click();
    session.act(hud.action.a, hud.action.id);
  };

  const joy = {
    start: (e: React.PointerEvent<HTMLDivElement>) => {
      (e.target as HTMLElement).setPointerCapture?.(e.pointerId);
      joy.move(e);
    },
    move: (e: React.PointerEvent<HTMLDivElement>) => {
      if (e.buttons === 0 && e.pointerType === "mouse") return;
      const r = e.currentTarget.getBoundingClientRect();
      let x = (e.clientX - r.left - r.width / 2) / (r.width / 2);
      let y = (e.clientY - r.top - r.height / 2) / (r.height / 2);
      const m = Math.hypot(x, y);
      if (m > 1) {
        x /= m;
        y /= m;
      }
      local.current.joy = { x, y };
      if (joyKnob.current) joyKnob.current.style.transform = `translate(${x * 37}px, ${y * 37}px)`;
    },
    end: () => {
      local.current.joy = { x: 0, y: 0 };
      if (joyKnob.current) joyKnob.current.style.transform = "";
    },
  };

  // drag anywhere to look around when the phone has no compass
  const drag = useRef<number | null>(null);
  const lookStart = (e: React.PointerEvent) => {
    if (sensors.compass) return;
    if ((e.target as HTMLElement).closest("button, .joystick")) return;
    drag.current = e.clientX;
  };
  const lookMove = (e: React.PointerEvent) => {
    if (drag.current === null) return;
    local.current.simHeading = (local.current.simHeading - (e.clientX - drag.current) * 0.25 + 360) % 360;
    drag.current = e.clientX;
  };
  const lookEnd = () => (drag.current = null);

  const startAR = async () => {
    sound.init();
    sound.click();
    setXrState("starting");
    sensors.startCompass();
    sensors.startMotion();
    sensors.stopCamera(); // AR needs the camera to itself
    setHasCam(false);
    try {
      const t = new XRTracker();
      t.setDepthRate(perf.low ? 4 : 2); // depth for occlusion: every 2nd frame on HIGH (plenty for walls), every 4th on LOW
      xr.current = t;
      await t.start(
        root.current!,
        (ms) => tickRef.current(ms),
        () => {
          // AR ended (e.g. back button): let the player choose again
          xr.current = null;
          setXrState("off");
          setXrError("AR STOPPED · START IT AGAIN OR USE STEPS");
          setCalibrated(false);
          enableSensors(sensors, sound, video.current).then(() => setHasCam(!!sensors.stream));
        },
      );
      setXrError(null);
      setXrState("on");
    } catch (e) {
      xr.current = null;
      setXrState("off");
      setXrError(`AR COULDN'T START: ${((e as Error).message || "unknown").slice(0, 80)}`);
      sound.deny();
      await enableSensors(sensors, sound, video.current);
      setHasCam(!!sensors.stream);
    }
  };

  const useSteps = async () => {
    sound.click();
    setXrError(null);
    setXrState("steps");
    await enableSensors(sensors, sound, video.current);
    setHasCam(!!sensors.stream);
  };

  const calibrate = async () => {
    sound.init();
    const L = local.current;
    if (xr.current?.active) {
      xr.current.calibrate();
    } else {
      if (!sensors.motion || (!sensors.gyro && !sensors.compass)) await enableSensors(sensors, sound, video.current);
      setHasCam(!!sensors.stream);
      calSrc.current = sensors.gyro ? "gyro" : sensors.compass ? "compass" : "sim";
      yaw.current = sensors.gyro ? sensors.gyroHeading : sensors.compass ? sensors.heading : L.simHeading;
      Object.assign(L, { x: 0, y: 0, tx: 0, ty: 0, distSeen: sensors.distance, pfOn: false, drift: 0 });
      pf.current.reset(0, 0);
    }
    setCalibrated(true);
    setNeedTap(false);
    sound.unlock();
    vibrate(60);
    toast("CALIBRATED · LANDMARK IS STRAIGHT AHEAD", "#7fd8ff");
  };

  const tapToBegin = async () => {
    await enableSensors(sensors, sound, video.current);
    setHasCam(!!sensors.stream);
    setNeedTap(false);
  };

  const s = session.state;
  const joyMode = session.simulated || (session.move === "steps" && !sensors.motion);
  const paWarn = !!hud && (!hud.connected || hud.stalled || hud.roomOffline);
  const paText = !hud
    ? ""
    : !hud.connected
      ? hud.reconnecting ? "PAGER: SIGNAL LOST · RECONNECTING…" : "PAGER: HOST LOST"
      : hud.stalled
        ? "PAGER: HOST PAUSED · HOST, KEEP THE GAME OPEN"
        : hud.roomOffline
          ? "PAGER: ROOM OFFLINE · RECONNECTING"
          : "";
  const ended = hud && (hud.phase === "won" || hud.phase === "lost");

  return (
    <div
      ref={root}
      className={`play ${shake ? "shake" : ""} ${xrState === "on" ? "xr" : ""}`}
      onPointerDown={lookStart}
      onPointerMove={lookMove}
      onPointerUp={lookEnd}
      onPointerCancel={lookEnd}
    >
      <video ref={video} playsInline muted autoPlay style={{ display: hasCam && xrState !== "on" ? "block" : "none" }} />
      <canvas ref={bg} className="bg" style={{ display: hasCam || xrState === "on" ? "none" : "block" }} />
      <div className="dark-layer" />
      <div className="beam-tint" />
      <div ref={glHost} className="gl-host" />
      <canvas ref={fx} className="fx" />
      <div className="danger" />
      <div className="static-layer grain-img" />
      <div className="lift-frame" aria-hidden="true" />
      <div className="cam cam-smudge" />
      <div className="cam cam-scratch" />
      <div className="cam cam-fringe" />
      <div className="cam cam-glitch" />
      <div className="cam cam-vhs" />
      <div className="cam cam-frame">
        <i />
        <i />
        <i />
        <i />
      </div>

      {hud && (
        <div className="hud">
          <div className="rec">
            <span className="r">REC</span>
            <span className="clock">{hud.clock}</span>
          </div>
          <GoalNote goal={hud.goal} warn={paWarn ? paText : null} />
          <Gauges g={hud.gauge} carry={hud.carry} />
          {hud.phase === "dark" && <div className="scrawl pa-scrawl">{levelOf(hud.level).scrawl}</div>}
          <div className="lvl-tag">LEVEL {hud.level} · {levelOf(hud.level).name}</div>
          {hud.phase === "lift" && <LiftDoors mode="ride" level={hud.level} left={hud.liftLeft} sum={hud.sum} />}
          {hud.phase !== "lift" && liftOpen !== null && <LiftDoors key={liftOpen.at} mode="open" level={liftOpen.n} />}

          {!booth && !brief && <Prompt p={hud.prompt} />}
          <div className="toasts">
            {toasts.map((t) => (
              <div key={t.id} className="toast" style={{ ["--c" as string]: t.color }}>
                {t.text}
              </div>
            ))}
          </div>

          {session.move === "steps" && calibrated && !session.simulated && (
            <button
              className="anchor-btn"
              onClick={() => {
                sound.click();
                setCalibrated(false);
              }}
            >
              {s && Math.hypot(s.lift.x, s.lift.y) < 1 ? <>⌖ IN THE LIFT <small>RE-AIM</small></> : <>⌖ AT START <small>RE-AIM</small></>}
            </button>
          )}

          {hud.escape > 0 && hud.phase !== "won" && (
            <div className="escape-meter">
              {hud.level === 0 ? "HOLD STILL · DOORS CLOSING…" : hud.level < LEVELS.length - 1 ? "IN THE LIFT · DOORS CLOSING…" : "ESCAPING…"}
              <div className="bar">
                <i style={{ width: `${hud.escape * 100}%` }} />
              </div>
            </div>
          )}

          {hud.phase === "mapping" && calibrated && (
            <div className="mapping">
              <div className="kicker">STEP 2 · MAP THE {s?.settings.space === "house" ? "HOUSE" : "PLAYGROUND"}{session.state?.settings.mapName ? ` · ${session.state.settings.mapName}` : ""}</div>
              <h2>WALK EVERYWHERE YOU&apos;RE ALLOWED TO GO</h2>
              <p>
                {s?.settings.space === "house"
                  ? "Walk slowly through every room and hallway you want to play in, round the furniture, into the corners. Monsters can only walk where you walked, and anywhere you didn't walk counts as a wall. Everyone can help."
                  : "Walk along the walkways, between the tables and around the play structures. Coins and everything else will only appear on the paths you walk. Everyone can help."}{" "}
                The Lift is where you calibrated: tap PUT THE LIFT HERE to move it (a hallway is good).
              </p>
              <div className="map-count">
                <b>{hud.crumbs}</b> SPOTS MAPPED {hud.crumbs < MIN_CRUMBS ? `· NEED ${MIN_CRUMBS}` : hud.crumbs >= MAX_CRUMBS ? "· MAP FULL" : hud.crumbs < 40 ? "· MORE IS BETTER" : "· GREAT"}
              </div>
              {session.isAuthority ? (
                <button className="btn primary" disabled={hud.crumbs < MIN_CRUMBS} onClick={() => session.act("finishmap")}>
                  DONE · OPEN LEVEL {hud.level} <small>{hud.crumbs}</small>
                </button>
              ) : (
                <p className="tiny">THE HOST TAPS DONE WHEN EVERYONE HAS WALKED AROUND</p>
              )}
            </div>
          )}

          {hud.action && !booth && !hud.prompt && !hud.down && (hud.phase !== "mapping" || calibrated) && (
            <button className={`action-btn ${joyMode ? "up" : ""} ${hud.action.cost > 0 && hud.coins < hud.action.cost ? "poor" : ""}`} onClick={doAction}>
              {hud.action.label}
              {hud.action.cost > 0 && (
                <small>
                  {hud.action.cost} COINS{hud.coins < hud.action.cost ? ` · NEED ${hud.action.cost - hud.coins} MORE` : ""}
                </small>
              )}
            </button>
          )}

          {joyMode && (
            <>
              <div className="joystick" onPointerDown={joy.start} onPointerMove={joy.move} onPointerUp={joy.end} onPointerCancel={joy.end}>
                <i ref={joyKnob} />
              </div>
              {!sensors.compass && <div className="look-hint">DRAG TO LOOK · WASD / ARROWS · F = LIGHT</div>}
            </>
          )}

          {hud.phase === "dark" && !hud.down && <Gadget level={hud.level} cool={hud.cool} onUse={() => session.act(levelOf(hud.level).gadget!.a)} />}

          {hud.lift && !hud.down && !booth && <LiftTag l={hud.lift} level={hud.level} />}

          <Pager
            hud={hud}
            name={s?.players[session.myId]?.name ?? "YOU"}
            sense={joyMode ? "JOYSTICK" : xrState === "on" ? "AR LOCK" : session.move === "gps" ? `GPS ±${Math.round(hud.accuracy)}m` : `${sensors.steps} STEPS`}
            trk={trk}
            onLight={toggleFlash}
            onPopper={() => session.act("popper")}
            onMenu={() => setPaused(true)}
          />

          {hud.xrLost && (
            <div className="oob" style={{ color: "#7fd8ff" }}>
              TRACKING LOST
              <br />
              <span style={{ fontSize: 20 }}>POINT AT THE GROUND · MOVE SLOWLY</span>
            </div>
          )}
          {hud.oob && (
            <div className="oob">
              {session.move === "steps" ? "EDGE OF THE PARK" : "YOU'RE LEAVING THE PARK"}
              <br />
              TURN BACK
            </div>
          )}
        </div>
      )}

      {brief !== null && hud && !ended && (hud.phase === "lights" || hud.phase === "flicker") && <LevelBrief level={brief} onDone={() => { sound.click(); setBrief(null); }} />}

      {booth && hud && !hud.down && !ended && hud.phase !== "lift" && (
        <BoothGame
          key={booth}
          which={(s?.booths.findIndex((b) => b.id === booth) ?? 0) % 2 ? "striker" : "pop"}
          target={GAME_WIN}
          dark={hud.phase === "dark"}
          onHit={(good) => (good ? sound.pop() : sound.deny())}
          onEnd={(hits) => {
            session.act("boothwin", `${booth}:${hits}`);
            if (hits < GAME_WIN) toast(`${hits} OF ${GAME_WIN} · NOT ENOUGH`, "#ff6b6b");
            boothRef.current = null;
            setBooth(null);
          }}
        />
      )}

      {card && !hud?.down && (!hud?.prompt || card.kind === "caught") && (
        <div key={card.id} className={`card ${card.kind}`} style={{ ["--dur" as string]: `${card.dur}s` }}>
          {card.tag && <div className="tag">{card.tag}</div>}
          <h1>{card.title}</h1>
          {card.sub && <p>{card.sub}</p>}
        </div>
      )}

      {hud?.down && !ended && (
        <div className="party-overlay">
          <div className="kicker">NO LIVES LEFT</div>
          <h1>{["IT HAS YOU", "THE CAVE KEEPS YOU", "PARKED FOREVER", "YOU'RE AT THE PARTY NOW =)", "CAUGHT"][hud.level]}</h1>
          <p>
            Stay where you are and shout. A teammate can get you back up for {REVIVE_COST} coins if they reach you, and so does the next ride in the Lift.
          </p>
        </div>
      )}

      {ended && s && <EndCard s={s} won={hud!.phase === "won"} clock={camClock(s.t)} onExit={onExit} />}

      {paused && (
        <div className="pause handbook-wrap">
          <div className="clipboard" aria-hidden="true" />
          <div className="clip-metal" aria-hidden="true" />
          <div className="panel handbook">
            <div className="hb-head">
              <h2>STAFF HANDBOOK</h2>
              <span>FORM 7-B</span>
            </div>
            <h3>SHIFT ON BREAK · {hud?.clock.slice(0, 8)} · {session.code ? `ROOM ${session.code}` : "SOLO"}</h3>
            <p className="tiny">
              {session.simulated ? "JOYSTICK MODE" : session.move === "steps" ? `STEP MODE · ${sensors.steps} STEPS` : `GPS ±${Math.round(sensors.accuracy)}m`} · {sensors.compass ? "COMPASS OK" : "NO COMPASS"} ·{" "}
              {sensors.torchSupported ? "REAL TORCH" : "SCREEN LIGHT"}
            </p>
            <button className="btn opt" onClick={() => setPaused(false)}>
              <i className="box">✓</i> RESUME SHIFT
            </button>
            {needsCal && (
              <>
                <button
                  className="btn opt"
                  onClick={() => {
                    sound.click();
                    setPaused(false);
                    setCalibrated(false);
                  }}
                >
                  <i className="box" /> RECALIBRATE AT START SPOT <small>FIX DRIFT</small>
                </button>
                {xrState !== "on" && (
                  <div className="field">
                    <label>STRIDE · IF YOU MOVE TOO FAR / NOT FAR ENOUGH</label>
                    <div className="seg">
                      {([[0.8, "SHORT"], [1, "NORMAL"], [1.2, "LONG"]] as const).map(([v, l]) => (
                        <button
                          key={l}
                          className={sensors.strideScale === v ? "on" : ""}
                          onClick={() => {
                            sensors.strideScale = v;
                            sound.click();
                            setPaused(false);
                            setTimeout(() => setPaused(true));
                          }}
                        >
                          {l}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
                <div className="field">
                  <label>STEP SENSITIVITY</label>
                  <div className="seg">
                    {([[1.4, "STRICT"], [1, "NORMAL"], [0.7, "SENSITIVE"]] as const).map(([v, l]) => (
                      <button
                        key={l}
                        className={sensors.stepSensitivity === v ? "on" : ""}
                        onClick={() => {
                          sensors.stepSensitivity = v;
                          localStorage.setItem("ah-sens", String(v));
                          sound.click();
                          setPaused(false);
                          setTimeout(() => setPaused(true));
                        }}
                      >
                        {l}
                      </button>
                    ))}
                  </div>
                </div>
              </>
            )}
            <button
              className="btn opt"
              onClick={() => {
                sound.speech = !sound.speech;
                setPaused(false);
                setTimeout(() => setPaused(true));
              }}
            >
              <i className="box">{sound.speech ? "✓" : ""}</i> ANNOUNCER <small>{sound.speech ? "ON" : "OFF"}</small>
            </button>
            {xrState !== "on" && !session.simulated && (
              <div className="field">
                <label>CAMERA ALIGN · IF ITEMS SLIDE WHEN YOU TURN</label>
                <div className="seg">
                  {([[0.85, "NARROW"], [1, "AUTO"], [1.15, "WIDE"]] as const).map(([v, l]) => (
                    <button
                      key={l}
                      className={fovZoom.current === v ? "on" : ""}
                      onClick={() => {
                        fovZoom.current = v;
                        sound.click();
                        setPaused(false);
                        setTimeout(() => setPaused(true));
                      }}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="field">
              <label>GRAPHICS · LOW = SMOOTHER ON SLOW PHONES</label>
              <div className="seg">
                {([[false, "HIGH"], [true, "LOW"]] as const).map(([v, l]) => (
                  <button
                    key={l}
                    className={perf.low === v ? "on" : ""}
                    onClick={() => {
                      setLow(v);
                      sound.click();
                      setPaused(false);
                      setTimeout(() => setPaused(true));
                    }}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
            <div className="field">
              <label>RESOLUTION · LOWER = FASTER, LESS SHARP</label>
              <div className="seg">
                {([["high", "HIGH"], ["medium", "MEDIUM"], ["low", "LOW"], ["xlow", "EXTRA LOW"]] as [Res, string][]).map(([v, l]) => (
                  <button
                    key={v}
                    className={perf.res === v ? "on" : ""}
                    onClick={() => {
                      setRes(v);
                      sensors.applyRes();
                      sound.click();
                      setPaused(false);
                      setTimeout(() => setPaused(true));
                    }}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
            {sensors.stream && (
              <div className="field">
                <label>CAMERA MODE · VIDEO = SMOOTH · PHOTO = TALLER, BRIGHTER</label>
                <div className="seg">
                  {([["video", "VIDEO"], ["photo", "PHOTO"]] as const).map(([v, l]) => (
                    <button
                      key={v}
                      className={sensors.camMode === v ? "on" : ""}
                      onClick={() => {
                        sensors.setCamMode(v);
                        sound.click();
                        setPaused(false);
                        setTimeout(() => setPaused(true));
                      }}
                    >
                      {l}
                    </button>
                  ))}
                </div>
              </div>
            )}
            <div className="field">
              <label>
                HIDE MONSTERS BEHIND WALLS ·{" "}
                {xr.current
                  ? xr.current.depthSupported
                    ? "AR DEPTH"
                    : "NEEDS ARCORE DEPTH"
                  : camDepth.state === "loading"
                    ? `CAMERA AI · LOADING ${Math.round(camDepth.progress * 100)}%`
                    : camDepth.state === "ready"
                      ? `CAMERA AI · ${camDepth.ms ? Math.round(camDepth.ms) + " MS" : "READY"}`
                      : camDepth.state === "fail"
                        ? "NOT ON THIS PHONE (NO WEBGPU)"
                        : "CAMERA AI · OFF"}
              </label>
              <div className="seg">
                {([[true, "ON"], [false, "OFF"]] as const).map(([v, l]) => (
                  <button
                    key={l}
                    className={occlusion.on === v ? "on" : ""}
                    onClick={() => {
                      occlusion.set(v);
                      if (v && !xr.current) camDepth.start();
                      if (!v) camDepth.stop();
                      sound.click();
                      setPaused(false);
                      setTimeout(() => setPaused(true));
                    }}
                  >
                    {l}
                  </button>
                ))}
              </div>
            </div>
            {s && (
              <div className="rota">
                <h4>TONIGHT&apos;S ROTA</h4>
                {Object.values(s.players).map((p) => {
                  const mine = p.id === session.myId;
                  const d = Math.round(Math.hypot(p.x - local.current.x, p.y - local.current.y));
                  return (
                    <div key={p.id} className={!p.connected ? "gone" : ""}>
                      <span style={{ color: p.color }}>{p.name}{mine ? " (YOU)" : ""}</span>
                      <em>{!p.connected ? "NO SIGNAL" : p.down ? "AT THE PARTY" : mine ? "ON BREAK" : `FLOOR · ${d}m`}</em>
                    </div>
                  );
                })}
              </div>
            )}
            <button className="btn opt danger" onClick={onExit}>
              <i className="box" /> CLOCK OUT / LEAVE <small>{session.role === "host" ? "ENDS IT FOR ALL" : ""}</small>
            </button>
            <div className="stamp" aria-hidden="true">ON BREAK</div>
            <p className="hb-foot">The park keeps going while you read this.</p>
          </div>
        </div>
      )}

      {!calibrated && !ended && (
        <div className="calib">
          <div className="crosshair" />
          <div className="calib-panel">
            <div className="kicker">CALIBRATION · EVERY PHONE</div>
            <h2>STAND ON THE CENTRE SPOT</h2>
            <p>
              Everyone uses the <b>same spot</b> and the <b>same landmark</b> (a pillar, the slide, a door). Stand on the spot (side by
              side is fine), aim the crosshair at the landmark, hold still, then tap CALIBRATE. Whenever you pass this spot again,
              tap <b>⌖ AT START</b> to wipe out any drift.
            </p>
            {session.state?.settings.layout === "map" && session.state.settings.mapName && (
              <div className="calib-map">
                MAP · <b>{session.state.settings.mapName}</b>
                {session.state.settings.mapSpot ? <> · STAND ON: <b>{session.state.settings.mapSpot}</b></> : null}
              </div>
            )}
            {xrError && <p className="err">{xrError}</p>}
            {session.move === "steps" && !session.simulated && <TurnTest sensors={sensors} onFlip={() => sound.click()} />}
            {(xrState === "checking" || xrState === "off" || xrState === "nosupport") && (
              <>
                <button className="btn primary" disabled={xrState !== "off"} onClick={startAR}>
                  START AR TRACKING <small>{xrState === "checking" ? "CHECKING…" : xrState === "nosupport" ? "NOT ON THIS PHONE" : "MOST ACCURATE"}</small>
                </button>
                <button className="btn" onClick={useSteps}>
                  USE STEP TRACKING <small>ANY PHONE</small>
                </button>
              </>
            )}
            {xrState === "starting" && <p className="tiny">STARTING AR… ALLOW THE CAMERA</p>}
            {xrState === "on" && !xr.current?.tracking && <p className="tiny warn-text">MOVE YOUR PHONE SLOWLY SIDE TO SIDE SO IT CAN SEE THE GROUND…</p>}
            {xrState === "on" && xr.current?.tracking && <p className="tiny ok-text">✓ AR TRACKING LOCKED</p>}
            {xrState === "on" && xr.current?.tracking && !xr.current.floorFound && (
              <p className="tiny warn-text">NOW POINT AT THE GROUND NEAR YOUR FEET UNTIL IT&apos;S FOUND…</p>
            )}
            {xrState === "on" && xr.current?.floorFound && <p className="tiny ok-text">✓ GROUND FOUND · AIM AT THE LANDMARK AND CALIBRATE</p>}
            {xrState === "steps" && <p className="tiny">STEP TRACKING · GYRO + STEP COUNTER</p>}
            {(xrState === "on" || xrState === "steps") && (
              <button className="btn primary" disabled={xrState === "on" && !xr.current?.tracking} onClick={calibrate}>
                CALIBRATE <small>AIMED AT LANDMARK</small>
              </button>
            )}
          </div>
        </div>
      )}

      {needTap && calibrated && (
        <div className="pause" onClick={tapToBegin}>
          <div className="kicker">
            <span className="dot">●</span> THE GAME HAS STARTED
          </div>
          <h1 className="logo" data-text="TAP" style={{ marginTop: 0, fontSize: 90 }}>
            TAP
          </h1>
          <p className="tiny">TO START RECORDING (CAMERA · GPS · COMPASS)</p>
        </div>
      )}
    </div>
  );
}
