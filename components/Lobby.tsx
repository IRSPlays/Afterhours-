"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import type { Sound } from "@/lib/audio";
import { PACES, type MoveMode, type PaceKey } from "@/lib/config";
import { useWakeLock } from "@/lib/wakelock";
import { perf, setLow, setRes, type Res } from "@/lib/perf";
import { iceServers } from "@/lib/net";
import type { Sensors } from "@/lib/sensors";
import { Session } from "@/lib/session";

export type LobbyMode = "host" | "join" | "solo";

export async function enableSensors(sensors: Sensors, sound: Sound, video: HTMLVideoElement | null) {
  sound.init();
  // iOS only allows these permission prompts directly from a tap, so ask for motion first
  await Promise.all([sensors.startCompass(), sensors.startMotion()]);
  if (video) await sensors.startCamera(video);
}

function Checks({ sensors, needGps, needSteps }: { sensors: Sensors; needGps: boolean; needSteps: boolean }) {
  const cam = sensors.stream || sensors.camAllowed ? "ok" : sensors.cameraError ? "bad" : "wait";
  const gps = sensors.gpsFix ? "ok" : sensors.gpsError ? "bad" : "wait";
  const cmp = sensors.compass ? "ok" : "wait";
  const sym = (s: string) => (s === "ok" ? "✓" : s === "bad" ? "✕" : "…");
  return (
    <div className="checks">
      <div className={`check ${cam}`}>
        <b>{sym(cam)}</b> CAMERA <em>{sensors.stream || sensors.camAllowed ? (sensors.torchSupported ? "+ REAL TORCH" : "SCREEN LIGHT") : sensors.cameraError ? "BLOCKED: BACKUP SCENE" : "WAITING"}</em>
      </div>
      {needGps && (
        <div className={`check ${gps}`}>
          <b>{sym(gps)}</b> GPS{" "}
          <em>{sensors.gpsFix ? `±${Math.round(sensors.accuracy)}m${sensors.accuracy > 20 ? " (GO OUTSIDE)" : ""}` : sensors.gpsError ? "BLOCKED" : "SEARCHING"}</em>
        </div>
      )}
      {needSteps && (
        <div className={`check ${sensors.motion ? "ok" : "wait"}`}>
          <b>{sensors.motion ? "✓" : "…"}</b> STEP SENSOR <em>{sensors.motion ? `${sensors.steps} STEPS · WALK A FEW TO TEST` : "WAITING FOR MOTION"}</em>
        </div>
      )}
      <div className={`check ${cmp}`}>
        <b>{sym(cmp)}</b> COMPASS <em>{sensors.compass ? `${Math.round(sensors.rawHeading)}°` : "MOVE YOUR PHONE / DRAG TO LOOK"}</em>
      </div>
    </div>
  );
}

function Seg<T extends string | number>({ value, options, onChange, disabled }: { value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  return (
    <div className="seg">
      {options.map(([v, l]) => (
        <button key={String(v)} className={v === value ? "on" : ""} disabled={disabled} onClick={() => onChange(v)}>
          {l}
        </button>
      ))}
    </div>
  );
}

export default function Lobby(props: { mode: LobbyMode; name: string; sensors: Sensors; sound: Sound; onBack: () => void; onStart: (s: Session) => void }) {
  const { mode, name, sensors, sound } = props;
  const [session, setSession] = useState<Session | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");
  const [enabled, setEnabled] = useState(false);
  useWakeLock(); // the host's phone must not lock while people join with the code
  useEffect(() => {
    if (mode !== "solo") iceServers(); // fetch relay credentials early so joining isn't slowed down
  }, [mode]);
  const [move, setMove] = useState<MoveMode>("steps");
  const [height, setHeight] = useState(() => sensors.height);
  const [sens, setSens] = useState(() => sensors.stepSensitivity);
  useEffect(() => {
    const h = Number(localStorage.getItem("ah-height"));
    if (h >= 1 && h <= 2.2) {
      sensors.height = h;
      setHeight(h);
    }
    if (localStorage.getItem("ah-flip") === "1") sensors.setFlipTurn(true);
    const k = Number(localStorage.getItem("ah-sens"));
    if (k >= 0.5 && k <= 2) {
      sensors.stepSensitivity = k;
      setSens(k);
    }
  }, [sensors]);
  const [, force] = useState(0);
  const rerender = useCallback(() => force((n) => n + 1), []);
  const video = useRef<HTMLVideoElement>(null);
  const started = useRef(false);
  const onStart = props.onStart;

  const watch = useCallback(
    (s: Session) => {
      s.onChange = () => {
        if (s.role === "client" && s.state && !started.current) {
          started.current = true;
          onStart(s);
        }
        rerender();
      };
      setSession(s);
    },
    [onStart, rerender],
  );

  const createHost = useCallback(async () => {
    setError(null);
    setBusy(true);
    try {
      watch(await Session.host(name));
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }, [name, watch]);

  useEffect(() => {
    if (mode === "host") createHost();
    if (mode === "solo") watch(Session.solo(name));
    const iv = setInterval(rerender, 500);
    return () => clearInterval(iv);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const join = async () => {
    if (code.trim().length < 4) return;
    setError(null);
    setBusy(true);
    try {
      watch(await Session.join(code, name));
      sound.click();
    } catch (e) {
      setError((e as Error).message);
      sound.deny();
    }
    setBusy(false);
  };

  const [low, setLowState] = useState(perf.low);
  const [res, setResState] = useState<Res>(perf.res);
  const enable = async () => {
    sound.rec();
    await enableSensors(sensors, sound, video.current);
    sensors.pauseCamera(); // allowed now; it only runs again once the game starts
    setEnabled(true);
  };

  const start = () => {
    if (!session) return;
    sound.rec();
    const origin = move === "gps" ? { lat: sensors.lat, lon: sensors.lon } : null;
    started.current = true;
    session.start(origin, move);
    props.onStart(session);
  };

  const back = () => {
    if (session && !started.current) session.destroy();
    props.onBack();
  };

  const isHostish = mode === "host" || mode === "solo";
  const gpsReady = move !== "gps" || sensors.gpsFix;
  const s = session?.settings;
  const lobby = session?.lobby ?? [];

  return (
    <>
      <div className="wallpaper" />
      <main className="screen" style={{ gap: 14 }}>
        <button className="back" onClick={back}>
          ← LEAVE
        </button>
        <video ref={video} playsInline muted style={{ display: "none" }} />

        {mode === "join" && !session && (
          <div className="panel">
            <h3>JOIN A GAME</h3>
            <h2>ENTER THE CODE ON THE HOST&apos;S PHONE</h2>
            <div className="field">
              <input
                value={code}
                maxLength={4}
                placeholder="ABCD"
                autoCapitalize="characters"
                style={{ textAlign: "center", fontSize: 54, letterSpacing: "0.3em" }}
                onChange={(e) => setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""))}
                onKeyDown={(e) => e.key === "Enter" && join()}
              />
            </div>
            {error && <div className="err">{error}</div>}
            <button className="btn primary" disabled={busy || code.length < 4} onClick={join}>
              {busy ? "CONNECTING…" : "JOIN"} <small>→</small>
            </button>
          </div>
        )}

        {mode === "host" && !session && (
          <div className="panel">
            <h3>OPENING THE PARK</h3>
            <h2>{busy ? "Creating a room…" : "Couldn't open a room"}</h2>
            {error && <div className="err">{error}</div>}
            {!busy && (
              <button className="btn primary" onClick={createHost}>
                TRY AGAIN <small>↻</small>
              </button>
            )}
          </div>
        )}

        {session && mode !== "solo" && (
          <div className="panel">
            <h3>{session.role === "host" ? "ROOM CODE · TELL YOUR TEAM" : "CONNECTED TO ROOM"}</h3>
            <div className="code-big">{session.code}</div>
            {session.role === "host" && session.host && !session.host.online && (
              <div className="err">Room offline for a moment (internet hiccup) · reconnecting… keep this screen open.</div>
            )}
            {!session.connected && (
              <div className="err">
                {session.kickReason ?? (session.reconnecting ? "Lost the host · reconnecting…" : "Lost connection to the host. Go back and join again.")}
              </div>
            )}
            <div className="roster">
              {lobby.map((p) => (
                <div className="roster-row" key={p.id} style={{ color: p.color }}>
                  <i />
                  <span style={{ marginLeft: 0, fontFamily: "var(--display)", fontSize: 24, color: "var(--ink)" }}>{p.name}</span>
                  <span>{p.id === session.myId ? "YOU" : lobby[0]?.id === p.id ? "HOST" : "READY"}</span>
                </div>
              ))}
            </div>
            {session.role === "client" && <p className="tiny">Waiting for the host to start the game…</p>}
          </div>
        )}

        {session && (
          <div className="panel">
            <h3>STEP 1 · SENSORS</h3>
            <p>Allow the camera, location and motion. Hold your phone upright like you&apos;re filming.</p>
            {!enabled ? (
              <button className="btn primary" onClick={enable}>
                START RECORDING <small>ALLOW</small>
              </button>
            ) : (
              <>
                <Checks sensors={sensors} needGps={false} needSteps={move === "steps"} />
                <div className="field">
                  <label>GRAPHICS · PICK LOW IF THIS PHONE LAGS</label>
                  <Seg
                    value={low ? "low" : "high"}
                    options={[["high", "HIGH"], ["low", "LOW · FASTER"]]}
                    onChange={(v) => {
                      setLow(v === "low");
                      setLowState(v === "low");
                      setResState(perf.res); // follows graphics unless picked
                    }}
                  />
                </div>
                <div className="field">
                  <label>RESOLUTION · LOWER = FASTER, LESS SHARP</label>
                  <Seg
                    value={res}
                    options={[["high", "HIGH"], ["medium", "MEDIUM"], ["low", "LOW"], ["xlow", "EXTRA LOW"]]}
                    onChange={(v) => {
                      setRes(v);
                      setResState(v);
                    }}
                  />
                </div>
                <div className="field">
                  <label>YOUR HEIGHT · SETS YOUR STEP LENGTH</label>
                  <Seg
                    value={height}
                    options={[[1.1, "110"], [1.3, "130"], [1.5, "150"], [1.65, "165"], [1.8, "180"], [1.95, "195"]]}
                    onChange={(v) => {
                      sensors.height = v;
                      setHeight(v);
                      localStorage.setItem("ah-height", String(v));
                    }}
                  />
                  <p className="tiny">CM · pick the closest. Kids take much shorter steps, so this matters.</p>
                </div>
                <div className="field">
                  <label>STEP TEST · WALK 10 NORMAL STEPS</label>
                  <Seg
                    value={sens}
                    options={[[1.4, "STRICT"], [1, "NORMAL"], [0.7, "SENSITIVE"]]}
                    onChange={(v) => {
                      sensors.stepSensitivity = v;
                      setSens(v);
                      localStorage.setItem("ah-sens", String(v));
                    }}
                  />
                  <p className="tiny">
                    Holding the phone up like a camera, walk 10 steps. The counter above should go up by about 10. Too few? SENSITIVE.
                    Counting while you stand still? STRICT.
                  </p>
                </div>
              </>
            )}
          </div>
        )}

        {session && isHostish && s && (
          <div className="panel">
            <h3>STEP 2 · THE PARK</h3>
            <div className="field">
              <label>MOVEMENT</label>
              <Seg
                value={move}
                options={[["steps", "STEP TRACKING"], ["joystick", "TEST ON A COMPUTER"]]}
                onChange={(v) => {
                  setMove(v);
                  session.setSettings({ radius: v === "gps" ? 60 : v === "joystick" ? session.settings.radius : 15 });
                }}
              />
              <p className="tiny">
                {move === "steps"
                  ? "Counts your real steps + gyro, corrected by the paths you mapped. Everyone starts on the SAME SPOT, aims at the same landmark and calibrates together."
                  : "TESTING ON A COMPUTER · no walking needed"}
              </p>
            </div>
            <div className="field">
              <label>LAYOUT</label>
              <Seg
                value={s.layout}
                options={[["map", "MAP BY WALKING"], ["circle", "OPEN AREA"]]}
                onChange={(v) => session.setSettings({ layout: v })}
              />
              <p className="tiny">
                {s.layout === "map"
                  ? "INDOORS / TABLES / PLAY STRUCTURES · you walk the paths first, then things only appear where you can reach them"
                  : "EMPTY FIELDS · things are scattered in a circle around the start"}
              </p>
            </div>
            {s.layout === "circle" && (
              <div className="field">
                <label>PLAY AREA RADIUS · CENTRED ON YOU NOW</label>
                <Seg
                  value={s.radius}
                  options={move === "gps" ? [[40, "40m"], [60, "60m"], [90, "90m"]] : [[10, "10m"], [15, "15m"], [25, "25m"], [40, "40m"]]}
                  onChange={(v) => session.setSettings({ radius: v })}
                />
                <p className="tiny">{s.radius * 2}m across · {s.radius <= 12 ? "small playground" : s.radius <= 25 ? "playground / field" : "park"}</p>
              </div>
            )}
            <div className="field">
              <label>PARTY POOPERS</label>
              <Seg value={s.monsters} options={[[1, "1"], [2, "2"], [3, "3"], [4, "4"]]} onChange={(v) => session.setSettings({ monsters: v })} />
            </div>
            <div className="field">
              <label>GOLDEN TICKETS TO ESCAPE</label>
              <Seg value={s.tickets} options={[[2, "2 · SHORT"], [3, "3"], [5, "5 · LONG"]]} onChange={(v) => session.setSettings({ tickets: v })} />
            </div>
            <div className="field">
              <label>LIGHTS STAY ON FOR</label>
              <Seg value={s.pace} options={(Object.keys(PACES) as PaceKey[]).map((k) => [k, PACES[k].label.split(" (")[0].toUpperCase()])} onChange={(v) => session.setSettings({ pace: v })} />
              <p className="tiny">{PACES[s.pace].label} · then a blackout</p>
            </div>
            <button className="btn primary" disabled={!enabled || !gpsReady} onClick={start}>
              {!enabled ? "ENABLE SENSORS FIRST" : !gpsReady ? "WAITING FOR GPS…" : "OPEN THE PARK"} <small>{lobby.length} PLAYER{lobby.length > 1 ? "S" : ""}</small>
            </button>
            {move === "gps" && <p className="tiny">Stand in the middle of the area you want to play in, then start.</p>}
          </div>
        )}
      </main>
    </>
  );
}
