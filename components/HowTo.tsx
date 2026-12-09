"use client";

const memos: { h: string; body: React.ReactNode; r: string }[] = [
  {
    h: "WHAT THIS IS",
    r: "-0.8deg",
    body: (
      <p>
        Your phone is a camcorder. Walk around a real playground with your team. The game counts your steps and
        watches which way you turn, and puts coins, batteries, doors and <i>other things</i> into the camera view as
        real 3D objects. Everyone starts on the same spot and calibrates together. Turn your body to look around.
      </p>
    ),
  },
  {
    h: "WHILE THE LIGHTS ARE ON",
    r: "0.6deg",
    body: (
      <ul>
        <li>You are safe. Nothing hunts you in the light.</li>
        <li>Collect coins. Coins come in trails: follow them. Grab several quickly for a combo.</li>
        <li>Find batteries: the flashlight only lasts 3 minutes.</li>
        <li>Spend coins to unlock STAFF ONLY rooms before it gets dark.</li>
      </ul>
    ),
  },
  {
    h: "WHEN THE LIGHTS GO OUT",
    r: "-0.4deg",
    body: (
      <ul>
        <li>It happens without warning after 5+ minutes. The lights flicker first.</li>
        <li>The camera goes dark. Only your flashlight shows things.</li>
        <li>The Party Poopers come out. Listen: their music box gets louder and pans left or right toward them. Your heart beats faster when one is close.</li>
        <li>Red blips on the motion radar and arrows at the edge of the screen show where they are.</li>
      </ul>
    ),
  },
  {
    h: "HOW TO SURVIVE A PARTY POOPER",
    r: "0.9deg",
    body: (
      <ul>
        <li><b>Shine your light on it.</b> It freezes. Hold the beam for 2–3 seconds and it pops into confetti.</li>
        <li>But light attracts them from further away. Use it carefully.</li>
        <li>Walk away. They are slow, but they never stop. If it turns its head all the way round to look at you, it has noticed you.</li>
        <li>Hide in an unlocked room. It only protects you for 45 seconds per blackout.</li>
        <li>Throw a Party Popper to lure them away.</li>
      </ul>
    ),
  },
  {
    h: "HOW TO ESCAPE",
    r: "-0.7deg",
    body: (
      <p>
        <b>Golden tickets</b> only appear in the dark. Look for the beam of light in the sky. Collect them all and an EXIT opens
        somewhere in the park. Everyone still standing must reach it together.
        <br />
        <br />
        Caught 3 times and you&apos;re &quot;at the party&quot;. A teammate can bring you back for 8 coins.
      </p>
    ),
  },
  {
    h: "STAY SAFE (REALLY)",
    r: "0.4deg",
    body: (
      <ul>
        <li>Play in daylight or a well-lit park. The darkness is only in the game.</li>
        <li>Walk, don&apos;t run while looking at the screen. Watch for roads, water, steps and people.</li>
        <li>Choose a play area with no roads inside it. Stay inside the red circle on the radar.</li>
      </ul>
    ),
  },
];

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
            MEMOS FOUND IN THE STAFF ROOM
          </div>
          {memos.map((m, i) => (
            <div className="memo" key={m.h} style={{ ["--r" as string]: m.r, animationDelay: `${i * 0.08}s` }}>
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
