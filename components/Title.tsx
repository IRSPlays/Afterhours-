"use client";

import { useEffect, useRef } from "react";
import { drawGuest } from "@/lib/render";
import { perf } from "@/lib/perf";
import type { LobbyMode } from "./Lobby";

/** A guest that slowly leans into frame at the edge of the title screen, then slips away. */
function PeekingGuest() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current!;
    const ctx = c.getContext("2d")!;
    let raf = 0;
    const t0 = performance.now();
    const frame = (now: number) => {
      const dpr = perf.low ? 1 : Math.min(2, window.devicePixelRatio || 1);
      const w = innerWidth, h = innerHeight;
      if (c.width !== w * dpr) {
        c.width = w * dpr;
        c.height = h * dpr;
      }
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
      ctx.clearRect(0, 0, w, h);
      const t = (now - t0) / 1000;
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
    return () => cancelAnimationFrame(raf);
  }, []);
  return <canvas ref={ref} className="title-canvas" style={{ width: "100%", height: "100%" }} />;
}

export default function Title(props: { name: string; setName: (s: string) => void; onGo: (m: LobbyMode) => void; onHowTo: () => void; onKey?: () => void }) {
  return (
    <>
      <div className="wallpaper" />
      <PeekingGuest />
      <main className="screen">
        <div className="kicker">
          <span className="dot">●</span> REC · TAPE 07 · FOUND FOOTAGE
        </div>
        <h1 className="logo" data-text="AFTERHOURS">
          AFTERHOURS
        </h1>
        <p className="level-tag">
          LEVEL <b>FUN =)</b>
          <br />
          the funfair that never closes. the lights don&apos;t stay on forever.
        </p>

        <div className="menu">
          <div className="field">
            <label htmlFor="nm">YOUR NAME</label>
            <input id="nm" maxLength={12} value={props.name} placeholder="GUEST" onChange={(e) => {
                props.onKey?.();
                props.setName(e.target.value.toUpperCase());
              }} />
          </div>
          <button className="btn primary" onClick={() => props.onGo("host")}>
            HOST A GAME <small>2–4 PHONES</small>
          </button>
          <button className="btn" onClick={() => props.onGo("join")}>
            JOIN A GAME <small>ENTER CODE</small>
          </button>
          <button className="btn" onClick={() => props.onGo("solo")}>
            PLAY ALONE <small>SOLO / PRACTICE</small>
          </button>
          <button className="btn slim" onClick={props.onHowTo}>
            HOW TO SURVIVE <small>READ FIRST</small>
          </button>
        </div>
      </main>
    </>
  );
}
