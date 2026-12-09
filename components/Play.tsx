"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Sound } from "@/lib/audio";
import { BATTERY_MAX, ESCAPE_TIME, REVIVE_COST, ROOM_MAX, scaleOf } from "@/lib/config";
import { angleDiff, bearing, clamp, dist, toLocal } from "@/lib/geo";
import { burstConfetti, drawBackdrop, drawWorld, floatText, project, type Fonts, type Particle, type View } from "@/lib/render";
import type { Sensors } from "@/lib/sensors";
import type { Session } from "@/lib/session";
import { availableAction } from "@/lib/sim";
import type { GameEvent, GameState, Phase } from "@/lib/types";
import { enableSensors } from "./Lobby";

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
  accuracy: number;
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

export default function Play({ session, sensors, sound, onExit }: { session: Session; sensors: Sensors; sound: Sound; onExit: () => void }) {
  const root = useRef<HTMLDivElement>(null);
  const video = useRef<HTMLVideoElement>(null);
  const bg = useRef<HTMLCanvasElement>(null);
  const fx = useRef<HTMLCanvasElement>(null);
  const joyKnob = useRef<HTMLElement>(null);

  const [hud, setHud] = useState<Hud | null>(null);
  const [card, setCard] = useState<Card | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [shake, setShake] = useState(0);
  const [paused, setPaused] = useState(false);
  const [needTap, setNeedTap] = useState(!sensors.stream && !sensors.cameraError && !sensors.gpsFix && !sensors.compass);
  const [hasCam, setHasCam] = useState(!!sensors.stream);
  const [bump, setBump] = useState(0);

  const flash = useRef(false);
  const local = useRef({ x: 0, y: 0, simHeading: 0, joy: { x: 0, y: 0 }, gpsSeen: -1, stepsSeen: -1, tx: 0, ty: 0, keys: new Set<string>() });
  const particles = useRef<Particle[]>([]);
  const jump = useRef<{ at: number; tint: string } | null>(null);
  const timing = useRef({ note: 0, beat: 0, ping: 0, buzz: 0 });
  const view = useRef<{ w: number; h: number; heading: number; pitch: number }>({ w: 400, h: 800, heading: 0, pitch: 0 });
  const fonts = useRef<Fonts>({ hud: "monospace", type: "monospace", display: "sans-serif", party: "cursive" });

  const toast = useCallback((text: string, color?: string) => {
    const id = ++uid;
    setToasts((ts) => [...ts.slice(-3), { id, text, color }]);
    setTimeout(() => setToasts((ts) => ts.filter((t) => t.id !== id)), 2900);
  }, []);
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
          showCard({ kind: "ticket", tag: "ADMIT ONE", title: `TICKET ${e.n}/${need}`, sub: mine ? "You found a golden ticket." : `${who} found a golden ticket.`, dur: 3.2 });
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
          if (mine) {
            const m = s?.monsters.find((mm) => mm.name === e.text);
            jump.current = { at: performance.now() / 1000, tint: m?.tint ?? "#ff4fa3" };
            sound.caught();
            setShake(1);
            setTimeout(() => setShake(0), 550);
            vibrate([250, 80, 350]);
            flash.current = false;
            if (e.kind === "caught")
              setTimeout(() => showCard({ kind: "caught", tag: `${e.text} FOUND YOU`, title: "GOTCHA =)", sub: `You lost a wristband. ${e.n} left. Get away!`, dur: 3.2 }), 900);
          } else {
            toast(e.kind === "down" ? `${who} JOINED THE PARTY · REVIVE ${REVIVE_COST}◎` : `${who} WAS CAUGHT`, "#ff4fa3");
            if (e.kind === "down") sound.deny();
          }
          break;
        case "revive":
          sound.unlock();
          if (mine) showCard({ kind: "lights", tag: "WELCOME BACK", title: "YOU'RE OUT", sub: `${e.text} pulled you out of the party.`, dur: 3 });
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
            showCard({ kind: "ticket", tag: "PRIZE BOOTH", title: e.text ?? "PRIZE", dur: 2.4 });
          }
          break;
        case "popper":
          sound.popper();
          toast(mine ? "POPPER THROWN · THEY'LL FOLLOW IT" : `${who} THREW A POPPER`, "#ff9fd0");
          break;
        case "flicker":
          sound.flicker();
          sound.say("Attention, guests. The park is now closing.");
          showCard({ kind: "warn", tag: "⚠ WARNING", title: "POWER UNSTABLE", sub: "The lights are failing. Get to somewhere safe.", dur: 3.4 });
          vibrate([100, 60, 100]);
          break;
        case "blackout":
          sound.blackout();
          setTimeout(() => sound.say("Lights out. Enjoy the party."), 1800);
          showCard({ kind: "blackout", tag: `BLACKOUT #${e.n}`, title: "LIGHTS OUT", sub: `They come out in the dark. ${e.text ? e.text + " somewhere in the park." : ""}`, dur: 4.2 });
          vibrate([400, 100, 200]);
          break;
        case "lightson":
          sound.lightsOn();
          setTimeout(() => sound.say("Power restored. Thank you for your patience."), 600);
          flash.current = false;
          showCard({ kind: "lights", tag: `SURVIVED BLACKOUT #${e.n}`, title: "LIGHTS ON", sub: "The guests have gone back to the party. You're safe — for now. Flashlight off to save battery.", dur: 3.8 });
          break;
        case "exitopen":
          sound.win();
          showCard({ kind: "exit", tag: "ALL TICKETS FOUND", title: "EXIT OPEN", sub: "Find the green light. Everyone still standing must reach it together.", dur: 4 });
          break;
        case "roomkick":
          if (mine) {
            sound.deny();
            toast("THE ROOM WANTS YOU TO LEAVE", "#ff4fa3");
          }
          break;
        case "safe":
          if (mine) toast(`SAFE · ${e.text} · ${ROOM_MAX}s`, "#ffcf6e");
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
    // debug handle for testing (open the page with ?debug)
    if (location.search.includes("debug")) (window as unknown as { __afterhours?: Session }).__afterhours = session;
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
        local.current.x = p.x;
        local.current.y = p.y;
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
    const frame = (nowMs: number) => {
      raf = requestAnimationFrame(frame);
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
      const heading = sensors.compass ? sensors.heading : L.simHeading;
      const pitch = sensors.compass ? sensors.pitch : 0;

      // --- position
      const useStick = session.simulated || (session.move === "steps" && !sensors.motion);
      if (session.move === "steps" && sensors.motion) {
        // pedometer dead-reckoning: each real step moves you one stride the way you're facing
        if (L.stepsSeen < 0) L.stepsSeen = sensors.steps;
        const n = sensors.steps - L.stepsSeen;
        if (n > 0) {
          L.stepsSeen = sensors.steps;
          const h = (heading * Math.PI) / 180;
          const stride = 0.65;
          L.tx += Math.sin(h) * stride * n;
          L.ty += Math.cos(h) * stride * n;
          const r = Math.hypot(L.tx, L.ty), lim = s.settings.radius;
          if (r > lim) {
            L.tx *= lim / r;
            L.ty *= lim / r;
          }
        }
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
      session.pos = { x: L.x, y: L.y };
      session.heading = heading;
      session.flash = flash.current;

      const dark = s.phase === "dark";
      const flashOn = flash.current && battery > 0;
      sensors.setTorch(flashOn && dark);

      // --- nearest threat
      let nearest: { d: number; rel: number } | null = null;
      if (dark) {
        for (const m of s.monsters) {
          if (m.state === "popped" || m.state === "away") continue;
          const d = dist(L, m);
          if (!nearest || d < nearest.d) nearest = { d, rel: angleDiff(heading, bearing(L, m)) };
        }
      }
      const sk = scaleOf(s.settings.radius);
      const near = 18 * Math.max(sk, 0.5);
      const danger = nearest ? clamp(1 - nearest.d / near, 0, 1) : 0;

      // --- CSS-driven layers
      const el = root.current;
      if (el) {
        const w = el.clientWidth, h = el.clientHeight;
        let beam = flashOn ? Math.min(w, h) * 0.62 : 0;
        if (flashOn && battery < 20 && Math.random() < 0.15) beam *= 0.3 + Math.random() * 0.5;
        el.style.setProperty("--beam", `${beam}px`);
        el.style.setProperty("--danger", danger.toFixed(2));
        el.style.setProperty("--static", (danger * 0.35 + (s.phase === "flicker" ? Math.random() * 0.15 : 0)).toFixed(2));
        el.classList.toggle("phase-dark", dark);
        el.classList.toggle("phase-flicker", s.phase === "flicker");
        el.classList.toggle("flash-on", flashOn);
      }

      // --- canvases
      const dpr = Math.min(2, devicePixelRatio || 1);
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
        drawWorld({
          ctx, w, h, t: now, heading, pitch, me: { x: L.x, y: L.y }, myId: session.myId, s, dark, flashOn,
          fonts: fonts.current, particles: particles.current, jump: jump.current, radarBoost: (me?.radarUntil ?? 0) > s.t,
          bottomInset: 0,
        });
      }

      // --- sound
      sound.setHum(s.phase === "lights" ? 1 : s.phase === "flicker" ? (Math.random() < 0.3 ? 0 : 1) : 0);
      sound.setStatic(danger * 0.7);
      const T = timing.current;
      const hear = 38 * Math.max(sk, 0.5);
      if (nearest && nearest.d < hear && now > T.note) {
        const pan = Math.sin((nearest.rel * Math.PI) / 180);
        sound.musicBox(pan, Math.pow(1 - nearest.d / hear, 1.5) * 0.55);
        T.note = now + 0.28 + (nearest.d / hear) * 0.45;
      }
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
      if (nowMs - hudAt > 100 && me) {
        hudAt = nowMs;
        const hs = { ...s, players: { ...s.players, [me.id]: { ...me, x: L.x, y: L.y } } };
        let signal: number | null = null;
        for (const it of s.items) {
          if (it.kind !== "coin" && it.kind !== "bigcoin") continue;
          const d = dist(L, it);
          if (signal === null || d < signal) signal = d;
        }
        const room = me.room ? s.rooms.find((r) => r.id === me.room) : null;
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
          oob: session.move === "steps" ? Math.hypot(L.tx, L.ty) >= s.settings.radius - 0.05 : Math.hypot(L.x, L.y) > s.settings.radius + 6,
          signal: signal === null ? null : signal / Math.max(sk, 0.4),
          safe: room && !me.roomKicked && dark ? room.name : null,
          roomLeft: Math.max(0, ROOM_MAX - me.roomTime),
          connected: session.connected,
          accuracy: sensors.accuracy,
        });
      }
    };
    raf = requestAnimationFrame(frame);
    return () => {
      cancelAnimationFrame(raf);
      removeEventListener("keydown", kd);
      removeEventListener("keyup", ku);
    };
  }, [session, sensors, sound]);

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
    sound.click();
    sound.tone(flash.current ? 1400 : 700, 0.05, { type: "square", vol: 0.06, delay: 0.03 });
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

  const tapToBegin = async () => {
    await enableSensors(sensors, sound, video.current);
    setHasCam(!!sensors.stream);
    setNeedTap(false);
  };

  const s = session.state;
  const ended = hud && (hud.phase === "won" || hud.phase === "lost");
  const batteryFrac = hud ? hud.battery / BATTERY_MAX : 1;
  const C = 2 * Math.PI * 44;

  return (
    <div
      ref={root}
      className={`play ${shake ? "shake" : ""}`}
      onPointerDown={lookStart}
      onPointerMove={lookMove}
      onPointerUp={lookEnd}
      onPointerCancel={lookEnd}
    >
      <video ref={video} playsInline muted autoPlay style={{ display: hasCam ? "block" : "none" }} />
      <canvas ref={bg} className="bg" style={{ display: hasCam ? "none" : "block" }} />
      <div className="dark-layer" />
      <div className="beam-tint" />
      <canvas ref={fx} className="fx" />
      <div className="danger" />
      <div className="static-layer grain-img" />

      {hud && (
        <div className="hud">
          <div className="hud-top">
            <div className="rec">
              <span className="r">REC</span>
              <span className="clock">{hud.clock}</span>
            </div>
            <div className="status">
              <span className="lvl">LEVEL FUN =)</span>
              {hud.phase === "lights" && <span className="ph">PARK OPEN · SAFE</span>}
              {hud.phase === "flicker" && <span className="ph warn">⚠ POWER UNSTABLE</span>}
              {hud.phase === "dark" && <span className="ph bad">BLACKOUT · HIDE</span>}
              {!hud.connected && <span className="ph bad">HOST LOST</span>}
            </div>
          </div>

          <div className="pills">
            <div className="pill" title="wristbands (lives)">
              {Array.from({ length: Math.max(3, hud.lives) }, (_, i) => (
                <i key={i} className={`band ${i < hud.lives ? "" : "lost"}`} />
              ))}
            </div>
            <div className={`pill ${bump ? "bump" : ""}`} key={`c${bump}`}>
              <i className="coin" /> {hud.coins}
            </div>
            <div className="pill tix">
              🎟 {hud.tickets}/{hud.ticketsNeeded}
            </div>
            {hud.safe && (
              <div className="pill" style={{ color: "#ffcf6e" }}>
                SAFE {Math.ceil(hud.roomLeft)}s
              </div>
            )}
          </div>

          {hud.phase === "dark" && (
            <div className="power">
              POWER RESTORES IN
              <div className="bar">
                <i style={{ width: `${hud.power * 100}%` }} />
              </div>
            </div>
          )}

          <div className="toasts">
            {toasts.map((t) => (
              <div key={t.id} className="toast" style={{ ["--c" as string]: t.color }}>
                {t.text}
              </div>
            ))}
          </div>

          <button className="menu-btn" onClick={() => setPaused(true)}>
            ☰ MENU
          </button>

          {hud.escape > 0 && hud.phase !== "won" && (
            <div className="escape-meter">
              ESCAPING…
              <div className="bar">
                <i style={{ width: `${hud.escape * 100}%` }} />
              </div>
            </div>
          )}

          {hud.action && !hud.down && (
            <button className={`action-btn ${hud.coins < hud.action.cost ? "poor" : ""}`} onClick={doAction}>
              {hud.action.label}
              <small>
                {hud.action.cost} COINS{hud.coins < hud.action.cost ? ` · NEED ${hud.action.cost - hud.coins} MORE` : ""}
              </small>
            </button>
          )}

          {!(session.simulated || (session.move === "steps" && !sensors.motion)) ? (
            <div className="signal">
              <div className="bars">
                {[0, 1, 2, 3, 4].map((i) => {
                  const lvl = hud.signal === null ? 0 : hud.signal < 6 ? 5 : hud.signal < 12 ? 4 : hud.signal < 20 ? 3 : hud.signal < 30 ? 2 : 1;
                  return <i key={i} className={i < lvl ? "on" : ""} style={{ height: 6 + i * 4 }} />;
                })}
              </div>
              COIN SENSE · {session.move === "steps" ? `${sensors.steps} STEPS` : `GPS ±${Math.round(hud.accuracy)}m`}
            </div>
          ) : (
            <>
              <div className="joystick" onPointerDown={joy.start} onPointerMove={joy.move} onPointerUp={joy.end} onPointerCancel={joy.end}>
                <i ref={joyKnob} />
              </div>
              {!sensors.compass && <div className="look-hint">DRAG TO LOOK · WASD / ARROWS · F = LIGHT</div>}
            </>
          )}

          <button className="popper-btn" disabled={hud.poppers <= 0 || hud.down} onClick={() => session.act("popper")}>
            🎉 POPPER ×{hud.poppers}
          </button>

          <button
            className={`flash-btn ${hud.flash ? "on" : ""} ${hud.battery < 30 ? "low" : ""} ${hud.battery <= 0 ? "empty" : ""}`}
            onClick={toggleFlash}
            aria-label="Toggle flashlight"
          >
            <svg viewBox="0 0 96 96">
              <circle cx="48" cy="48" r="44" fill="none" stroke="rgba(255,255,255,0.12)" strokeWidth="5" />
              <circle
                cx="48" cy="48" r="44" fill="none" strokeWidth="5" strokeLinecap="round"
                stroke={batteryFrac < 0.17 ? "#e0241f" : batteryFrac < 0.4 ? "#ffd23f" : "#f2e9c9"}
                strokeDasharray={`${C * batteryFrac} ${C}`}
                style={{ transition: "stroke-dasharray 0.3s" }}
              />
            </svg>
            <div className="lbl">
              <div className="t">{fmt(hud.battery)}</div>
              {hud.flash ? "LIGHT ON" : "LIGHT"}
            </div>
          </button>

          {hud.oob && (
            <div className="oob">
              {session.move === "steps" ? "EDGE OF THE PARK" : "YOU'RE LEAVING THE PARK"}
              <br />
              TURN BACK
            </div>
          )}
        </div>
      )}

      {card && !hud?.down && (
        <div key={card.id} className={`card ${card.kind}`} style={{ ["--dur" as string]: `${card.dur}s` }}>
          {card.tag && <div className="tag">{card.tag}</div>}
          <h1>{card.title}</h1>
          {card.sub && <p>{card.sub}</p>}
        </div>
      )}

      {hud?.down && !ended && (
        <div className="party-overlay">
          <div className="kicker">YOUR WRISTBANDS ARE GONE</div>
          <h1>YOU&apos;RE AT THE PARTY NOW =)</h1>
          <p>
            Stay where you are. A teammate can pull you out for {REVIVE_COST} coins if they reach you. Everyone is having <i>such</i> a nice time.
          </p>
        </div>
      )}

      {ended && s && (
        <div className={`end ${hud!.phase}`}>
          <div className="kicker">END OF TAPE · {camClock(s.t)}</div>
          <h1>{hud!.phase === "won" ? "YOU ESCAPED" : "EVERYONE JOINED THE PARTY =)"}</h1>
          <p className="sub">
            {hud!.phase === "won"
              ? `You walked out of Level Fun after ${s.blackouts} blackout${s.blackouts === 1 ? "" : "s"}. The music is still playing behind you.`
              : "The lights came back on eventually. Nobody was there to see it."}
          </p>
          <div className="stats">
            {Object.values(s.players)
              .sort((a, b) => b.score - a.score)
              .map((p, i) => (
                <div className="row" key={p.id} style={{ animationDelay: `${0.6 + i * 0.15}s` }}>
                  <span style={{ color: p.color }}>
                    {i === 0 ? "★ " : ""}
                    {p.name}
                  </span>
                  <span>
                    ◎{p.coinsFound} · POPS {p.pops} · <b>{p.score}</b>
                  </span>
                </div>
              ))}
            <div className="row" style={{ animationDelay: "1.2s" }}>
              <span>TIME IN THE PARK</span>
              <b>{fmt(s.t)}</b>
            </div>
          </div>
          <button className="btn primary" style={{ maxWidth: 380 }} onClick={onExit}>
            BACK TO THE ENTRANCE <small>↩</small>
          </button>
        </div>
      )}

      {paused && (
        <div className="pause">
          <div className="panel">
            <h3>PAUSED · THE GAME KEEPS RUNNING</h3>
            <h2>{session.code ? `ROOM ${session.code}` : "SOLO"}</h2>
            <p className="tiny">
              {session.simulated ? "JOYSTICK MODE" : session.move === "steps" ? `STEP MODE · ${sensors.steps} STEPS` : `GPS ±${Math.round(sensors.accuracy)}m`} · {sensors.compass ? "COMPASS OK" : "NO COMPASS"} ·{" "}
              {sensors.torchSupported ? "REAL TORCH" : "SCREEN LIGHT"}
            </p>
            <button className="btn" onClick={() => setPaused(false)}>
              RESUME <small>▶</small>
            </button>
            {session.move === "steps" && (
              <>
                <button
                  className="btn"
                  onClick={() => {
                    Object.assign(local.current, { x: 0, y: 0, tx: 0, ty: 0 });
                    sound.click();
                    setPaused(false);
                    toast("RE-CENTRED · YOU'RE IN THE MIDDLE", "#7fd8ff");
                  }}
                >
                  I&apos;M AT THE MIDDLE <small>FIX DRIFT</small>
                </button>
                <div className="field">
                  <label>STEP SENSITIVITY</label>
                  <div className="seg">
                    {([[1.5, "STRICT"], [1, "NORMAL"], [0.65, "SENSITIVE"]] as const).map(([v, l]) => (
                      <button
                        key={l}
                        className={sensors.stepSensitivity === v ? "on" : ""}
                        onClick={() => {
                          sensors.stepSensitivity = v;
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
              className="btn"
              onClick={() => {
                sound.speech = !sound.speech;
                setPaused(false);
                setTimeout(() => setPaused(true));
              }}
            >
              ANNOUNCER <small>{sound.speech ? "ON" : "OFF"}</small>
            </button>
            <button className="btn danger" onClick={onExit}>
              LEAVE GAME <small>{session.role === "host" ? "ENDS IT FOR ALL" : ""}</small>
            </button>
          </div>
        </div>
      )}

      {needTap && (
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
