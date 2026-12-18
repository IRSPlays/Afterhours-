"use client";

import { mic, startMic } from "@/lib/mic";
import { LEVELS, levelOf } from "@/lib/levels";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Sound } from "@/lib/audio";
import { PACES, type MoveMode, type PaceKey } from "@/lib/config";
import { useWakeLock } from "@/lib/wakelock";
import { perf, setLow, setRes, type Res } from "@/lib/perf";
import { iceServers } from "@/lib/net";
import type { BackCamera, CamMode, Lens, Sensors } from "@/lib/sensors";
import { Session } from "@/lib/session";
import { cleanName, defaultMapName, deleteMap, listMaps, renameMap, type SavedMap } from "@/lib/maps";

export type LobbyMode = "host" | "join" | "solo";

export async function enableSensors(sensors: Sensors, sound: Sound, video: HTMLVideoElement | null) {
  sound.init();
  // iOS only allows these permission prompts directly from a tap, so ask for motion first
  await Promise.all([sensors.startCompass(), sensors.startMotion()]);
  if (video) await sensors.startCamera(video);
  // the microphone, for monsters that hear (asked once, from the same tap; only loudness is ever used)
  await startMic();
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
      <div className={`check ${mic.on ? "ok" : mic.err ? "bad" : "wait"}`}>
        <b>{mic.on ? "✓" : mic.err ? "✕" : "…"}</b> MICROPHONE <em>{mic.on ? "MONSTERS CAN HEAR YOU" : mic.err ? "BLOCKED · THEY'LL ONLY HEAR FOOTSTEPS" : "WAITING"}</em>
      </div>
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

const LENS_NAME: Record<Lens, string> = { wide: "WIDE", normal: "NORMAL", tele: "TELEPHOTO" };

/**
 * Which back camera to film with, and what kind of lens it is. Phones with several back cameras
 * sometimes open the ultra-wide by default; the lens type also sets the field of view the 3D models
 * are drawn with, so they line up with the picture.
 */
function CameraPicker({ sensors, sound }: { sensors: Sensors; sound: Sound }) {
  const [cams, setCams] = useState<BackCamera[]>([]);
  const [sel, setSel] = useState<string | null>(sensors.camId);
  const [lens, setLensState] = useState<Lens>("normal");
  const [live, setLive] = useState(false);
  const [mode, setMode] = useState<CamMode>(sensors.camMode);
  const pv = useRef<HTMLVideoElement>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const show = useCallback(
    async (c: BackCamera) => {
      if (!pv.current) return;
      if (timer.current) clearTimeout(timer.current);
      setLive(await sensors.preview(c.id, pv.current));
      // only a short look: a running camera makes slow phones lag in the lobby
      timer.current = setTimeout(() => {
        if (pv.current) sensors.stopPreview(pv.current);
        setLive(false);
      }, 6000);
    },
    [sensors],
  );

  useEffect(() => {
    (async () => {
      await sensors.pickDefaultCamera();
      const list = await sensors.backCameras();
      setCams(list);
      const cur = list.find((c) => c.id === sensors.camId) ?? list[0];
      if (cur) {
        setSel(cur.id);
        setLensState(sensors.lensFor(cur.id, cur.label));
      }
    })();
    const v = pv.current;
    return () => {
      if (timer.current) clearTimeout(timer.current);
      if (v) sensors.stopPreview(v);
    };
  }, [sensors]);

  const pick = (c: BackCamera) => {
    sound.click();
    sensors.setCamera(c.id, c.label);
    setSel(c.id);
    setLensState(sensors.lensFor(c.id, c.label));
    show(c);
  };
  const cur = cams.find((c) => c.id === sel);

  return (
    <div className="field cam-pick">
      <label>CAMERA · PICK THE ONE THAT LOOKS LIKE YOUR EYES SEE</label>
      <div className="cam-row">
        <div className={`cam-pv ${live ? "on" : ""}`}>
          <video ref={pv} playsInline muted />
          {!live && <span>TAP A CAMERA TO PREVIEW</span>}
        </div>
        <div className="cam-list">
          {cams.length === 0 && <p className="tiny">ALLOW THE CAMERA FIRST</p>}
          {cams.map((c, i) => (
            <button key={c.id} className={c.id === sel ? "on" : ""} onClick={() => pick(c)}>
              CAM {i + 1}
              <small>{LENS_NAME[sensors.lensFor(c.id, c.label)]}</small>
            </button>
          ))}
        </div>
      </div>
      {cur && (
        <>
          <label>THIS CAMERA IS</label>
          <Seg
            value={lens}
            options={[["wide", "WIDE"], ["normal", "NORMAL"], ["tele", "TELEPHOTO"]]}
            onChange={(v) => {
              sound.click();
              sensors.setLens(cur.id, v);
              setLensState(v);
            }}
          />
          <p className="tiny">
            WIDE fits more in but bends the edges · NORMAL is the main camera (best) · TELEPHOTO is zoomed in. This also makes the
            monsters the right size on screen.
          </p>
        </>
      )}
      <label>CAMERA MODE</label>
      <Seg
        value={mode}
        options={[["video", "VIDEO"], ["photo", "PHOTO"]]}
        onChange={(v) => {
          sound.click();
          sensors.setCamMode(v);
          setMode(v);
        }}
      />
      <p className="tiny">
        VIDEO keeps the camera smooth (steady 24–30 fps, widescreen) · PHOTO shows the taller full picture and is brighter in the
        dark, but can get choppy in dim rooms.
      </p>
    </div>
  );
}

const ago = (t: number) => {
  const d = Math.floor((Date.now() - t) / 86400000);
  return d <= 0 ? "TODAY" : d === 1 ? "YESTERDAY" : `${d} DAYS AGO`;
};

/** Saved walked maps on this phone: pick one, walk a new one, rename or bin them. */
function MapPicker({ session, onPick }: { session: Session; onPick: () => void }) {
  const [maps, setMaps] = useState<SavedMap[]>([]);
  const [plan, setPlan] = useState(session.mapPlan);
  useEffect(() => {
    const all = listMaps();
    setMaps(all);
    // last-played map is the default: you usually play the same playground again
    if (all[0] && !session.mapPlan.id && session.mapPlan.mode === "new" && !session.mapPlan.name) apply({ mode: "saved", id: all[0].id, name: all[0].name, spot: all[0].spot });
    else if (!session.mapPlan.name) apply({ mode: "new", id: null, name: defaultMapName(), spot: "" });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function apply(p: Session["mapPlan"]) {
    session.mapPlan = p;
    setPlan(p);
    session.setSettings({ mapName: cleanName(p.name) || undefined, mapSpot: p.spot.trim() || undefined });
    onPick();
  }
  const edit = (patch: Partial<Session["mapPlan"]>) => {
    const p = { ...plan, ...patch };
    if (p.mode === "saved" && p.id) {
      renameMap(p.id, p.name, p.spot);
      setMaps(listMaps());
    }
    apply(p);
  };
  const bin = (m: SavedMap) => {
    if (!confirm(`Throw away "${m.name}"? You'd have to walk it again.`)) return;
    deleteMap(m.id);
    const rest = listMaps();
    setMaps(rest);
    if (plan.id === m.id) apply({ mode: "new", id: null, name: defaultMapName(), spot: "" });
  };

  const sel = plan.mode === "saved" ? maps.find((m) => m.id === plan.id) : null;
  return (
    <div className="field">
      <label>WHICH MAP · SAVED ON THIS PHONE</label>
      <div className="maplist">
        <button className={`maprow new ${plan.mode === "new" && !plan.id ? "on" : ""}`} onClick={() => apply({ mode: "new", id: null, name: defaultMapName(), spot: "" })}>
          <b>+ WALK A NEW MAP</b>
          <small>WALK THE PATHS FIRST · SAVED WHEN YOU TAP DONE</small>
        </button>
        {maps.map((m) => (
          <div className={`maprow ${plan.id === m.id ? "on" : ""}`} key={m.id}>
            <button className="pick" onClick={() => apply({ mode: "saved", id: m.id, name: m.name, spot: m.spot })}>
              <b>{m.name}</b>
              <small>
                {m.crumbs.length} SPOTS · {ago(m.updated)} · PLAYED {m.plays}×
              </small>
            </button>
            <button className="bin" aria-label={`Delete ${m.name}`} onClick={() => bin(m)}>
              ✕
            </button>
          </div>
        ))}
      </div>
      {maps.length === 0 && <p className="tiny">No saved maps yet. The first one you walk is kept on this phone.</p>}
      <div className="mapedit">
        <label>{plan.mode === "new" ? (plan.id ? "WALK AGAIN AS" : "NAME THE NEW MAP") : "MAP NAME"}</label>
        <input value={plan.name} maxLength={24} placeholder="SCHOOL HALL" onChange={(e) => edit({ name: e.target.value.toUpperCase() })} />
        <label>START SPOT · WHERE EVERYONE CALIBRATES</label>
        <input className="spot" value={plan.spot} maxLength={60} placeholder="Blue mat, aiming at the slide" onChange={(e) => edit({ spot: e.target.value })} />
      </div>
      {sel && (
        <>
          <p className="tiny">
            Opens straight away, no walking. Calibrate on the <b>same spot</b>, aiming at the <b>same landmark</b> as when it was walked, or
            things end up in the wrong places.
          </p>
          <button className="btn rewalk" onClick={() => apply({ mode: "new", id: sel.id, name: sel.name, spot: sel.spot })}>
            WALK THIS MAP AGAIN <small>REPLACES IT</small>
          </button>
        </>
      )}
      {plan.mode === "new" && plan.id && <p className="tiny">You&apos;ll walk it again and the new walk replaces the saved one when you tap DONE.</p>}
    </div>
  );
}

export default function Lobby(props: { mode: LobbyMode; name: string; level?: number; sensors: Sensors; sound: Sound; onBack: () => void; onStart: (s: Session) => void }) {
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
      const s = await Session.host(name);
      if (props.level) s.setSettings({ level: props.level });
      watch(s);
    } catch (e) {
      setError((e as Error).message);
    }
    setBusy(false);
  }, [name, watch, props.level]);

  useEffect(() => {
    if (mode === "host") createHost();
    if (mode === "solo") {
      const s = Session.solo(name);
      if (props.level) s.setSettings({ level: props.level });
      watch(s);
    }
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
            {session.role === "client" && s?.layout === "map" && s.mapName && (
              <p className="tiny">
                MAP · <b>{s.mapName}</b>
                {s.mapSpot ? ` · START SPOT: ${s.mapSpot}` : ""}
              </p>
            )}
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
                <CameraPicker sensors={sensors} sound={sound} />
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
            <h3>STEP 2 · THE GAME</h3>
            <div className="field">
              <label>WHERE ARE YOU PLAYING</label>
              <Seg value={s.space ?? "house"} options={[["house", "HOUSE / INDOORS"], ["park", "PARK / OUTDOORS"]]} onChange={(v) => session.setSettings({ space: v })} />
              <p className="tiny">
                {(s.space ?? "house") === "house"
                  ? "Indoor distances: pick things up at arm's length, monsters walk your hallways and can't see through walls. No running indoors."
                  : "Outdoor distances for a playground or a park."}
              </p>
            </div>
            <div className="field">
              <label>START ON</label>
              <Seg value={s.level ?? 0} options={LEVELS.map((L) => [L.n, `${L.n}`] as [number, string])} onChange={(v) => session.setSettings({ level: v })} />
              <p className="tiny">
                LEVEL {s.level ?? 0} · {levelOf(s.level ?? 0).name} · then the Lift goes up through every level to {LEVELS.length - 1}
              </p>
            </div>
            <div className="field">
              <label>MICROPHONES</label>
              <Seg value={s.mic === false ? "off" : "on"} options={[["on", "ON · THEY HEAR VOICES"], ["off", "OFF"]]} onChange={(v) => session.setSettings({ mic: v === "on" })} />
              <p className="tiny">Talking or shouting near a monster draws it in (Crawlers hear best). Only how loud it is gets used, nothing is recorded.</p>
            </div>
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
            {s.layout === "map" && session.isAuthority && <MapPicker session={session} onPick={rerender} />}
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
              <label>MONSTERS</label>
              <Seg value={s.monsters} options={[[1, "1"], [2, "2"], [3, "3"], [4, "4"]]} onChange={(v) => session.setSettings({ monsters: v })} />
            </div>
            <div className="field">
              <label>GOLDEN TICKETS PER LEVEL</label>
              <Seg value={s.tickets} options={[[2, "2 · SHORT"], [3, "3"], [5, "5 · LONG"]]} onChange={(v) => session.setSettings({ tickets: v })} />
            </div>
            <div className="field">
              <label>PLAY FUN (LEVEL 3) LIGHTS STAY ON FOR</label>
              <Seg value={s.pace} options={(Object.keys(PACES) as PaceKey[]).map((k) => [k, PACES[k].label.split(" (")[0].toUpperCase()])} onChange={(v) => session.setSettings({ pace: v })} />
              <p className="tiny">{PACES[s.pace].label} · then a blackout</p>
            </div>
            <button className="btn primary" disabled={!enabled || !gpsReady} onClick={start}>
              {!enabled ? "ENABLE SENSORS FIRST" : !gpsReady ? "WAITING FOR GPS…" : `OPEN LEVEL ${s.level ?? 0}`} <small>{lobby.length} PLAYER{lobby.length > 1 ? "S" : ""}</small>
            </button>
            {move === "gps" && <p className="tiny">Stand in the middle of the area you want to play in, then start.</p>}
          </div>
        )}
      </main>
    </>
  );
}
