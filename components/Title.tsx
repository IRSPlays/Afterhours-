"use client";

import { useEffect, useRef, useState } from "react";
import { install, isIOS, offline } from "@/lib/offline";
import { drawGuest } from "@/lib/render";
import { perf } from "@/lib/perf";
import { LEVELS } from "@/lib/levels";
import type { LobbyMode } from "./Lobby";
import type { TitleScene } from "@/lib/title3d";

/** A taped tag on the title screen: put the game on the home screen, and whether it works offline. */
function InstallTag() {
  const [, force] = useState(0);
  const [ios, setIos] = useState(false);
  useEffect(() => {
    setIos(isIOS());
    offline.onChange = () => force((n) => n + 1);
    force((n) => n + 1);
    return () => {
      offline.onChange = () => {};
    };
  }, []);
  const ready = offline.kept > 0;
  if (offline.installed && !ready) return null;
  return (
    <div className="install-tag">
      {!offline.installed && offline.installEvent && (
        <button onClick={() => install()}>
          ADD TO HOME SCREEN <small>WORKS LIKE AN APP</small>
        </button>
      )}
      {!offline.installed && !offline.installEvent && ios && (
        <p>
          ADD TO HOME SCREEN: tap <b>Share</b>, then <b>Add to Home Screen</b>
        </p>
      )}
      {ready && <p className="ok">✓ SAVED FOR OFFLINE · PLAY ALONE WORKS WITHOUT INTERNET</p>}
    </div>
  );
}

/** The Party Pooper slowly leans into frame at the edge of the title screen, then slips away.
 *  3D when WebGL is there; the old 2D drawing otherwise (or until three.js has loaded). */
function PeekingGuest() {
  const ref = useRef<HTMLCanvasElement>(null);
  const ref3 = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext("2d")!;
    let raf = 0;
    let scene: TitleScene | null = null;
    let dead = false;
    import("@/lib/title3d")
      .then(({ TitleScene }) => {
        if (dead || !ref3.current) return;
        scene = TitleScene.create(ref3.current, perf.low);
        if (scene) ctx.clearRect(0, 0, c.width, c.height);
      })
      .catch(() => {});
    const t0 = performance.now();
    const frame = (now: number) => {
      const w = innerWidth, h = innerHeight;
      const t = (now - t0) / 1000;
      if (scene) {
        scene.render(t, w, h);
        raf = requestAnimationFrame(frame);
        return;
      }
      const dpr = perf.low ? 1 : Math.min(2, window.devicePixelRatio || 1);
      if (c.width !== w * dpr) {
        c.width = w * dpr;
        c.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const cycle = t % 14;
      // lean in between 5s and 10s, otherwise hidden
      const lean = cycle < 5 ? 0 : cycle < 7 ? (cycle - 5) / 2 : cycle < 9.5 ? 1 : cycle < 10 ? 1 - (cycle - 9.5) / 0.5 : 0;
      if (lean > 0) {
        const H = h * 0.95;
        const x = w + H * 0.05 - lean * H * 0.16;
        ctx.save();
        ctx.globalAlpha = 0.95;
        drawGuest(ctx, x, h * 1.02, H, { t, l: 0.08, lit: 0, grab: 0, hunting: cycle > 8.6, moving: false, tint: "#ff4fa3", seed: 1 });
        ctx.restore();
      }
      raf = requestAnimationFrame(frame);
    };
    raf = requestAnimationFrame(frame);
    return () => {
      dead = true;
      cancelAnimationFrame(raf);
      scene?.dispose();
    };
  }, []);
  return (
    <>
      <canvas ref={ref} className="title-canvas" style={{ width: "100%", height: "100%" }} />
      <canvas ref={ref3} className="title-canvas" style={{ width: "100%", height: "100%" }} />
    </>
  );
}

/** The five levels as the title screen's floor directory: what lives there, and how you get its ticket. */
const FLOORS = [
  { who: "THE BACTERIA", how: "It only sees you move. Follow the hum to the ticket pieces." },
  { who: "THE CRAWLERS", how: "They hang from the ceiling and hear you. Crystals glow with your light OFF." },
  { who: "THE SMILERS", how: "If you can see the smile, it can see you. Feed coins to the pay machines." },
  { who: "THE PARTY GUESTS", how: "Smiley masks, clowns and ghosts. Golden tickets in the blackouts." },
  { who: "THE RUNNER", how: "It weeps until it sees you. One ticket at a time, on a timer." },
];

/** The Lift's call panel on the title screen: the five floors, the one you start on lit up. */
function FloorDirectory({ level, setLevel }: { level: number; setLevel: (n: number) => void }) {
  const L = LEVELS[level] ?? LEVELS[0];
  const F = FLOORS[L.n];
  return (
    <div className="floors" style={{ ["--g" as string]: L.theme.glow }}>
      <div className="fl-head">
        <span>THE LIFT · START ON</span>
        <span className="fl-arrow">▲</span>
      </div>
      <div className="fl-btns" role="radiogroup" aria-label="Starting level">
        {LEVELS.map((x) => (
          <button
            key={x.n}
            role="radio"
            aria-checked={x.n === L.n}
            className={x.n === L.n ? "on" : ""}
            style={{ ["--g" as string]: x.theme.glow }}
            onClick={() => setLevel(x.n)}
          >
            {x.n}
          </button>
        ))}
      </div>
      <div key={L.n} className="fl-info">
        <b>LEVEL {L.n} · {L.name}</b>
        <span className="fl-who">{F.who}</span>
        <span className="fl-how">{F.how}</span>
        <span className="fl-then">{L.n < LEVELS.length - 1 ? `then the Lift goes up to ${LEVELS.length - 1}` : "the last floor: get out"}</span>
      </div>
    </div>
  );
}

export default function Title(props: { name: string; setName: (s: string) => void; level: number; setLevel: (n: number) => void; onGo: (m: LobbyMode) => void; onHowTo: () => void; onKey?: () => void }) {
  return (
    <>
      <div className="wallpaper" />
      <PeekingGuest />
      <InstallTag />
      <main className="screen home">
        <div className="kicker">
          <span className="dot">●</span> REC · TAPE 07 · FOUND FOOTAGE
        </div>
        <h1 className="logo" data-text="AFTERHOURS">
          AFTERHOURS
        </h1>
        <p className="level-tag">
          <b>THE LIFT</b>
          <br />
          five floors under your house. one lift. get everyone back in it.
        </p>

        <div className="pa home-pa">
          <span>PA: “Doors closing. Going up. Please remain calm.”</span>
        </div>
        <FloorDirectory level={props.level} setLevel={props.setLevel} />
        <div className="scrawl home-scrawl">don&apos;t leave the lift</div>

        <div className="pager home-pager">
          <div className="pg-body" aria-hidden="true" />
          <svg className="pg-crack" aria-hidden="true" viewBox="0 0 384 60" preserveAspectRatio="none">
            <path d="M272 6 L279 19 L276 31 L284 44 M279 19 L292 24 L301 22 M276 31 L262 38" />
          </svg>
          <i className="pg-screw" aria-hidden="true" />
          <i className="pg-hole" aria-hidden="true" />
          <div className="pg-label" aria-hidden="true">FUNT█ME STAFF PAG</div>
          <div className="pg-name">#7 ({props.name.trim() || "NEW HIRE"})</div>
          <div className="pg-led">
            <span>RX</span>
            <i />
          </div>

          <label className="crt home-crt" htmlFor="nm">
            <span className="hc-k">NEW SHIFT · WRITE YOUR NAME</span>
            <span className="hc-in">
              &gt;
              <input
                id="nm"
                maxLength={12}
                value={props.name}
                placeholder="GUEST"
                autoComplete="off"
                onChange={(e) => {
                  props.onKey?.();
                  props.setName(e.target.value.toUpperCase());
                }}
              />
            </span>
            <span className="hc-sub">PM 11:47 · PARK CLOSED · 2–4 STAFF</span>
            <span className="burn" aria-hidden="true">PAGE 07</span>
            <span className="dead" aria-hidden="true" />
            <span className="roll" aria-hidden="true" />
            <svg className="glass" aria-hidden="true" viewBox="0 0 236 128" preserveAspectRatio="none">
              <path d="M196 22 L183 31 L170 33 L152 46 M196 22 L209 9 L214 -2 M196 22 L215 30 L232 27 M196 22 L201 41 L195 58 L199 76 M183 31 L178 18" />
              <circle cx="196" cy="22" r="5" />
            </svg>
          </label>
          <div className="pg-tape" aria-hidden="true" />

          <div className="home-btns">
            <button className="hb hb-host" onClick={() => props.onGo("host")}>
              <span>HOST A GAME</span>
              <small>2–4 PHONES</small>
            </button>
            <div className="hb-row">
              <button className="hb" onClick={() => props.onGo("join")}>
                <span>JOIN A GAME</span>
                <small>ENTER CODE</small>
              </button>
              <button className="hb" onClick={() => props.onGo("solo")}>
                <span>PLAY ALONE</span>
                <small>PRACTICE</small>
              </button>
            </div>
          </div>
          <button className="sticky home-howto" onClick={props.onHowTo}>
            HOW TO SURVIVE
            <br />
            <small>read this first!!</small>
          </button>
        </div>
      </main>
    </>
  );
}
