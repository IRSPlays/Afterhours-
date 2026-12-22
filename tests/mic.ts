// The microphone's own echo handling: the game's sounds must not count as the player's voice; talking must.
//   npx tsx tests/mic.ts
import { hear, newEar } from "../lib/mic";

const DT = 1 / 60;
function run(o: { secs: number; leak: number; music?: (t: number) => number; voice?: (t: number) => number; room?: number; delay?: number }) {
  const e = newEar();
  const hist: number[] = [];
  const got: number[] = [];
  for (let t = 0; t < o.secs; t += DT) {
    const out = o.music?.(t) ?? 0;
    hist.push(out);
    const heard = hist[Math.max(0, hist.length - 1 - Math.round((o.delay ?? 0.12) / DT))];
    const v = o.voice?.(t) ?? 0;
    const rms = Math.hypot((o.room ?? 0.004) * (0.9 + Math.random() * 0.2), heard * o.leak * (0.85 + Math.random() * 0.3), v);
    got.push(hear(e, rms, out, DT));
  }
  const max = (a: number, b: number) => Math.max(...got.slice(Math.floor(a / DT), Math.floor(b / DT)));
  return max;
}
let bad = 0;
const check = (name: string, v: number, ok: boolean) => {
  if (!ok) bad++;
  console.log(`${ok ? "ok  " : "FAIL"} ${name}: ${v.toFixed(3)}`);
};
const drone = (t: number) => 0.12 + 0.04 * Math.sin(t * 2);
const stings = (t: number) => drone(t) + (t % 7 > 6.2 ? 0.35 : 0);
const talk = (a: number) => (t: number) => (t > 20 && t < 22 ? 0.05 : 0) * (0.6 + 0.4 * Math.sin(t * 25)) * a;

for (const leak of [0.05, 0.2, 0.5]) {
  let m = run({ secs: 30, leak, music: drone });
  check(`leak ${leak}: ambience alone is silence (Crawlers wake at 0.12)`, m(5, 30), m(5, 30) < 0.12);
  m = run({ secs: 40, leak, music: stings });
  check(`leak ${leak}: sudden stings are silence too`, m(8, 40), m(8, 40) < 0.12);
  // a voice has to beat the speaker: hold the phone closer when it's blasting
  m = run({ secs: 24, leak, music: drone, voice: talk(leak > 0.3 ? 4 : 2) });
  check(`leak ${leak}: talking over the ambience is heard`, m(20, 22.2), m(20, 22.2) > 0.12);
}
let m = run({ secs: 30, leak: 0, voice: talk(1) });
check("headphones: talking", m(20, 22.2), m(20, 22.2) > 0.12);
m = run({ secs: 60, leak: 0, room: 0.03 });
check("a loud fan is silence once it's learned", m(40, 60), m(40, 60) < 0.12);
process.exit(bad ? 1 : 0);
