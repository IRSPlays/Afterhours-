"use client";

import { LEVELS } from "@/lib/levels";

const memos: { h: string; body: React.ReactNode }[] = [
  {
    h: "WHAT THIS IS",
    body: (
      <p>
        Your phone is a camera into something that&apos;s in your house. Walk through your own rooms: the game counts your steps, feels
        which way you turn, and puts things in front of you. Five levels, one Lift. Each level has its own rules, and its own way to get you.
      </p>
    ),
  },
  {
    h: "BEFORE THE FIRST GAME",
    body: (
      <ul>
        <li>Map the house once: walk every room you want to play in. The phone keeps the map.</li>
        <li>Everyone starts on the same spot, aiming at the same thing. That spot is the Lift.</li>
        <li>Lost your place? Stand on the Lift spot and tap RE-AIM.</li>
      </ul>
    ),
  },
  {
    h: "EVERY LEVEL",
    body: (
      <ul>
        <li>The note at the top says what to do next. The arrow points at it.</li>
        <li>The lights go out. Get what the level asks for, then everyone back to the Lift.</li>
        <li>In the dark the Lift is safe, but only for a short while. Go out and it recovers.</li>
        <li>Three lives. If you go down, stay there and shout: a teammate can get you up for 8 coins.</li>
      </ul>
    ),
  },
  ...LEVELS.map((L) => ({
    h: `LEVEL ${L.n} · ${L.name}`,
    body: (
      <ul>
        {L.rules.map(([, text]) => {
          const cut = text.search(/[.:]/);
          return <li key={text}><b>{text.slice(0, cut + 1)}</b>{text.slice(cut + 1)}</li>;
        })}
      </ul>
    ),
  })),
  {
    h: "STAY SAFE (REALLY)",
    body: (
      <ul>
        <li>Walk. Never run. Nothing in the game needs it.</li>
        <li>Keep the real lights on. The darkness is only on the screen.</li>
        <li>No stairs, no balcony, no kitchen while someone&apos;s cooking. Pick things up off the floor first.</li>
        <li>Look past the phone. Furniture doesn&apos;t show up on the tracker.</li>
      </ul>
    ),
  },
];

const TILT = ["-0.8deg", "0.6deg", "-0.4deg", "0.9deg", "-0.7deg", "0.4deg"];

export default function HowTo({ onBack }: { onBack: () => void }) {
  return (
    <>
      <div className="wallpaper" />
      <main className="screen">
        <button className="back" onClick={onBack}>
          ← BACK
        </button>
        <div className="howto">
          <div className="kicker" style={{ textAlign: "center" }}>
            MEMOS FOUND IN THE LIFT
          </div>
          {memos.map((m, i) => (
            <div className="memo" key={m.h} style={{ ["--r" as string]: TILT[i % TILT.length], animationDelay: `${i * 0.08}s` }}>
              <h4>{m.h}</h4>
              {m.body}
            </div>
          ))}
          <button className="btn primary" onClick={onBack} style={{ marginTop: 8 }}>
            UNDERSTOOD <small>=)</small>
          </button>
        </div>
      </main>
    </>
  );
}
