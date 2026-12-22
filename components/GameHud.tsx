"use client";

// What the player needs to know right now, and nothing else: where to go, how the level's own danger is
// doing, and the one thing to do this second. All of it is worked out in lib/sim.ts and drawn here.
import { useEffect, useRef, useState } from "react";
import { LEVELS, levelOf } from "@/lib/levels";
import type { GameState } from "@/lib/types";

export interface Goal { text: string; dist: number | null; rel: number | null; urgent: boolean }

/** The torn note at the top: the next thing to do, an arrow that points at it, and how far it is. */
export function GoalNote({ goal, warn }: { goal: Goal | null; warn: string | null }) {
  if (warn) return <div className="pa warn"><span>{warn}</span></div>;
  if (!goal) return null;
  return (
    <div className={`pa goal ${goal.urgent ? "warn" : ""}`} key={goal.text.replace(/\d+/g, "")} role="status">
      {goal.rel !== null && <i className="goal-arrow" style={{ transform: `rotate(${Math.round(goal.rel)}deg)` }} aria-hidden="true">▲</i>}
      <span>{goal.text}</span>
      {goal.dist !== null && <b>{goal.dist < 1.5 ? "HERE" : `${Math.round(goal.dist)}m`}</b>}
    </div>
  );
}

export interface GaugeInfo {
  /** name, 0..1, and whether full is good (air) or bad (spotted) */
  label: string;
  k: number;
  good: boolean;
  /** Level 1: how loud you are, 0..1 */
  noise?: number;
  /** a line under it (the barrier, the ticket's timer…) */
  line?: string;
  lineHot?: boolean;
}

export function Gauges({ g, carry }: { g: GaugeInfo | null; carry: string | null }) {
  if (!g && !carry) return null;
  const hot = g ? (g.good ? g.k < 0.3 : g.k > 0.55) : false;
  return (
    <div className="gauges">
      {g && (
        <div className={`gauge ${hot ? "hot" : ""}`}>
          <span>{g.label}</span>
          <div className="g-bar" role="meter" aria-label={g.label} aria-valuenow={Math.round(g.k * 100)}>
            {Array.from({ length: 12 }, (_, i) => <i key={i} className={i < Math.round(g.k * 12) ? "on" : ""} />)}
          </div>
        </div>
      )}
      {g?.noise !== undefined && (
        <div className={`gauge ${g.noise > 0.12 ? "hot" : ""}`}>
          <span>NOISE</span>
          <div className="g-bar">
            {Array.from({ length: 12 }, (_, i) => <i key={i} className={`${i < Math.round(Math.min(1, g.noise! * 1.6) * 12) ? "on" : ""} ${i === 2 ? "mark" : ""}`} />)}
          </div>
        </div>
      )}
      {g?.line && <div className={`g-line ${g.lineHot ? "hot" : ""}`}>{g.line}</div>}
      {carry && <div className="g-carry">{carry}</div>}
    </div>
  );
}

export interface PromptInfo {
  title: string;
  sub?: string;
  tone: "bad" | "warn" | "good";
  /** 0..1: how long is left (the ring) */
  left?: number;
  /** 0..1: how badly you're doing it (moving when you should be still) */
  bad?: number;
}

/** The one thing to do this second, big, in the middle: HOLD STILL, DON'T MOVE, DON'T LOOK. */
export function Prompt({ p }: { p: PromptInfo | null }) {
  if (!p) return null;
  const C = 2 * Math.PI * 54;
  return (
    <div className={`prompt ${p.tone}`} style={{ ["--bad" as string]: (p.bad ?? 0).toFixed(2) }} role="alert">
      {p.left !== undefined && (
        <svg viewBox="0 0 120 120" aria-hidden="true">
          <circle cx="60" cy="60" r="54" className="bk" />
          <circle cx="60" cy="60" r="54" className="fg" strokeDasharray={C} strokeDashoffset={C * (1 - p.left)} />
          <circle cx="60" cy="60" r={6 + 34 * Math.min(1, p.bad ?? 0)} className="mv" />
        </svg>
      )}
      <h2>{p.title}</h2>
      {p.sub && <p>{p.sub}</p>}
    </div>
  );
}

/** The level's gadget (sonar, barricade): a button by your left thumb that fills back up after use. */
export function Gadget({ level, cool, onUse }: { level: number; cool: number; onUse: () => void }) {
  const G = levelOf(level).gadget;
  if (!G) return null;
  const ready = cool <= 0;
  return (
    <button className={`gadget lv${level} ${ready ? "ready" : ""}`} onClick={onUse} disabled={!ready} style={{ ["--k" as string]: String(1 - Math.min(1, cool / G.cool)) }}>
      <b>{G.a === "ping" ? "◎" : "▤"}</b>
      <span>{ready ? G.label : `${Math.ceil(cool)}s`}</span>
    </button>
  );
}

/** As the doors open: the level's name and the three rules that keep you alive. Tap to put it away. */
export function LevelBrief({ level, onDone }: { level: number; onDone: () => void }) {
  const L = levelOf(level);
  return (
    <div className="brief" onClick={onDone} style={{ ["--glow" as string]: L.theme.glow }}>
      <div className="brief-card">
        <div className="brief-top"><b>{L.n}</b><h2>{L.intro.title}</h2></div>
        <p className="brief-sub">{L.intro.sub}</p>
        <ul>
          {L.rules.map(([icon, text], i) => {
            const cut = text.search(/[.:]/);
            return (
              <li key={i} style={{ animationDelay: `${0.35 + i * 0.35}s` }}>
                <i aria-hidden="true">{icon}</i>
                <span><b>{text.slice(0, cut + 1)}</b>{text.slice(cut + 1)}</span>
              </li>
            );
          })}
        </ul>
        <button className="btn" onClick={onDone}>GOT IT</button>
      </div>
    </div>
  );
}

const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.floor(s % 60)).padStart(2, "0")}`;

/** The end of the tape: how far you got, floor by floor, and who did what. */
export function EndCard({ s, won, clock, onExit }: { s: GameState; won: boolean; clock: string; onExit: () => void }) {
  const first = s.level - (s.splits?.length ?? 0) + (won ? 1 : 0);
  const L = levelOf(s.level);
  const ps = Object.values(s.players).sort((a, b) => b.score - a.score);
  return (
    <div className={`end ${won ? "won" : "lost"}`}>
      <div className="kicker">END OF TAPE · {clock}</div>
      <h1>{won ? "YOU GOT OUT" : "THE LIFT LEFT WITHOUT YOU"}</h1>
      <p className="sub">{won ? "The doors open on your own hallway. It looks the same. It hums a little." : `Level ${L.n}, ${L.name}. Somebody will find this phone.`}</p>
      <div className="stats">
        {LEVELS.filter((x) => x.n >= first).map((x) => {
          const t = s.splits?.[x.n - first];
          return (
            <div className="row" key={x.n}>
              <span>{x.n} · {x.name}</span>
              <b>{t !== undefined ? mmss(t) : x.n === s.level ? "✕ LOST" : "—"}</b>
            </div>
          );
        })}
        {ps.map((p, i) => (
          <div className="row" key={p.id}>
            <span style={{ color: p.color }}>{i === 0 && ps.length > 1 ? "★ " : ""}{p.name}</span>
            <span>◎{p.coinsFound} · <b>{p.score}</b></span>
          </div>
        ))}
      </div>
      <button className="btn primary" style={{ maxWidth: 380 }} onClick={onExit}>{won ? "BACK TO THE LOBBY" : "TRY AGAIN"} <small>↩</small></button>
    </div>
  );
}

// ------------------------------------------------------------------ the booth games

interface Bal { id: number; x: number; hue: string; bad: boolean; popped: boolean; dur: number }

const GAME_TIME = 13;

/**
 * The prize booths (Level 3). Two games: POP (tap the balloons, never the smiling ones) and STRIKER (tap when
 * the light is on the star). The rest of the level carries on behind it, so somebody should be watching.
 */
export function BoothGame({ which, target, dark, onHit, onEnd }: { which: "pop" | "striker"; target: number; dark: boolean; onHit: (good: boolean) => void; onEnd: (hits: number) => void }) {
  const [hits, setHits] = useState(0);
  const [left, setLeft] = useState(GAME_TIME);
  const [bals, setBals] = useState<Bal[]>([]);
  const [flash, setFlash] = useState<"good" | "bad" | null>(null);
  const needle = useRef<HTMLElement>(null);
  const pos = useRef(0);
  const score = useRef(0);
  const done = useRef(false);
  const end = useRef(onEnd);
  end.current = onEnd;

  const finish = () => {
    if (done.current) return;
    done.current = true;
    end.current(score.current);
  };
  const add = (n: number) => {
    if (done.current) return;
    score.current = Math.max(0, score.current + n);
    setHits(score.current);
    setFlash(n > 0 ? "good" : "bad");
    setTimeout(() => setFlash(null), 140);
    onHit(n > 0);
    if (score.current >= target) setTimeout(finish, 350);
  };

  useEffect(() => {
    const t0 = performance.now();
    let id = 0, next = 0, raf = 0;
    const tick = (now: number) => {
      const t = (now - t0) / 1000;
      if (t >= GAME_TIME) return finish();
      setLeft((o) => (Math.ceil(GAME_TIME - t) !== Math.ceil(o) ? GAME_TIME - t : o));
      if (which === "pop" && t > next) {
        next = t + 0.52 - t * 0.012;
        const k = id++;
        // never two smiles in a row, never one first
        const bad = k > 0 && k % 4 === 2;
        setBals((b) => [...b.filter((x) => x.id > k - 9), { id: k, x: 6 + ((k * 37 + Math.random() * 14) % 78), hue: ["#ff4fa3", "#3fd0ff", "#ffd23f", "#7dffa8"][k % 4], bad, popped: false, dur: 3.1 - t * 0.07 }]);
      }
      if (which === "striker") {
        // back and forth, quicker with every hit
        pos.current = 50 + 48 * Math.sin(t * (2.6 + score.current * 0.28));
        if (needle.current) needle.current.style.left = `${pos.current}%`;
      }
      raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className={`booth ${flash ?? ""} ${dark ? "dark" : ""}`}>
      <div className="booth-top">
        <b>{which === "pop" ? "POP THE BALLOONS" : "STRIKE THE STAR"}</b>
        <span>{Math.ceil(left)}s</span>
      </div>
      <p>{which === "pop" ? "Tap them. NOT the ones that smile back." : "Tap when the light is on the star."}</p>
      <div className="booth-hits">{Array.from({ length: target }, (_, i) => <i key={i} className={i < hits ? "on" : ""}>★</i>)}</div>
      {which === "pop" ? (
        <div className="booth-field">
          {bals.map((b) => (
            <button
              key={b.id}
              className={`bal ${b.popped ? "popped" : ""} ${b.bad ? "bad" : ""}`}
              style={{ left: `${b.x}%`, ["--h" as string]: b.hue, animationDuration: `${b.dur}s` }}
              aria-label={b.bad ? "smiling balloon" : "balloon"}
              onPointerDown={(e) => {
                e.stopPropagation();
                if (b.popped) return;
                setBals((all) => all.map((x) => (x.id === b.id ? { ...x, popped: true } : x)));
                add(b.bad ? -2 : 1);
              }}
            >
              {b.bad ? "=)" : ""}
            </button>
          ))}
        </div>
      ) : (
        <div className="booth-field strike" onPointerDown={() => add(Math.abs(pos.current - 50) < 11 ? 1 : -1)}>
          <div className="track"><em>★</em><i ref={needle} /></div>
          <strong>TAP!</strong>
        </div>
      )}
      <button className="booth-quit" onClick={finish}>WALK AWAY</button>
    </div>
  );
}

export interface LiftInfo {
  dist: number;
  rel: number;
  /** standing in it, and it's keeping you safe: seconds left (null = not safe right now) */
  inside: boolean;
  safe: number | null;
  /** it can take you up; or (Level 2) the barrier is shut in your face */
  go: boolean;
  shut: boolean;
}

/** The Lift. It only exists here, on the HUD: a little pair of doors that open as you get close, and which way home is. */
export function LiftTag({ l, level }: { l: LiftInfo; level: number }) {
  const open = !l.shut && (l.inside || l.dist < 3);
  return (
    <div className={`lift-tag ${l.go ? "go" : ""} ${open ? "open" : ""} ${l.shut ? "shut" : ""}`} aria-label={`The Lift, ${Math.round(l.dist)} metres`}>
      <div className="lt-head"><b>{level}</b><i /></div>
      <div className="lt-car"><span>{l.go ? "▲" : "♥"}</span><i /><i /></div>
      <div className="lt-foot">
        {l.inside ? (l.shut ? "SHUT" : l.safe !== null ? `SAFE ${Math.ceil(l.safe)}s` : l.go ? "GOING UP" : "IN LIFT") : (
          <><em style={{ transform: `rotate(${Math.round(l.rel)}deg)` }}>▲</em>{Math.round(l.dist)}m</>
        )}
      </div>
    </div>
  );
}
