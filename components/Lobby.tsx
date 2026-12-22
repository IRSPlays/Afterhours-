"use client";

import { mic, askMic } from "@/lib/mic";
import { LEVELS, levelOf } from "@/lib/levels";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Sound } from "@/lib/audio";
import { PACES, type MoveMode, type PaceKey } from "@/lib/config";
import { useWakeLock } from "@/lib/wakelock";
import { perf, setLow, setRes, type Res } from "@/lib/perf";
import { iceServers } from "@/lib/net";
import type { BackCamera, CamMode, Lens, Sensors } from "@/lib/sensors";
import { Session } from "@/lib/session";
import { cleanName, defaultMapName, deleteMap, exportMap, getMap, listMaps, mapsKB, putMap, readPacket, renameMap, savePacket, type SavedMap } from "@/lib/maps";
import { houseStats, type House } from "@/lib/house";
import { drawHouse, fitCanvas, fitView } from "@/lib/mapdraw";
import type { Crumb } from "@/lib/types";

export type LobbyMode = "host" | "join" | "solo";

export async function enableSensors(sensors: Sensors, sound: Sound, video: HTMLVideoElement | null) {
  sound.init();
  // iOS only allows these permission prompts directly from a tap, so ask for motion first
  await Promise.all([sensors.startCompass(), sensors.startMotion()]);
  if (video) await sensors.startCamera(video);
  // the microphone, for monsters that hear (asked once, from the same tap; only loudness is ever used)
  await askMic();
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
      <div className={`check ${mic.allowed ? "ok" : mic.err ? "bad" : "wait"}`}>
        <b>{mic.allowed ? "✓" : mic.err ? "✕" : "…"}</b> MICROPHONE <em>{mic.allowed ? "MONSTERS CAN HEAR YOU" : mic.err ? "BLOCKED · THEY'LL ONLY HEAR FOOTSTEPS" : "WAITING"}</em>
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
  const m = Math.floor((Date.now() - t) / 60000);
  if (m < 2) return "JUST NOW";
  if (m < 60) return `${m} MIN AGO`;
  const d = Math.floor((Date.now() - t) / 86400000);
  const today = new Date().toDateString() === new Date(t).toDateString();
  return today ? "TODAY" : d <= 1 ? "YESTERDAY" : `${d} DAYS AGO`;
};

/** A drawing of a saved map: trails, rooms, walls, doors, tags, the start spot and the Lift. */
function MapView({ house, crumbs, lift, className, byWalker }: { house: House; crumbs: Crumb[]; lift?: Crumb; className: string; byWalker?: boolean }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    if (!c) return;
    const draw = () => {
      const { ctx, w, h } = fitCanvas(c);
      if (!w || !h) return;
      drawHouse(ctx, w, h, house, crumbs, lift, fitView(house, crumbs, w, h, lift, w < 90 ? 11 : 22), { byWalker, grid: w >= 90 });
    };
    draw();
    const ro = new ResizeObserver(draw);
    ro.observe(c);
    return () => ro.disconnect();
  }, [house, crumbs, lift, byWalker]);
  return <canvas ref={ref} className={className} />;
}

function statLine(m: { house: House; crumbs: Crumb[] }) {
  const st = houseStats(m.house, m.crumbs);
  const bits = [`${st.walked} M WALKED`, `~${st.area} M²`, `${st.size[0]}×${st.size[1]} M`];
  if (st.rooms) bits.push(`${st.rooms} ROOM${st.rooms > 1 ? "S" : ""}`);
  if (st.doors) bits.push(`${st.doors} DOOR${st.doors > 1 ? "S" : ""}`);
  if (st.hides) bits.push(`${st.hides} HIDING`);
  if (st.floors > 1) bits.push(`${st.floors} FLOORS`);
  return bits.join(" · ");
}

/** Saved walked maps on this phone: pick one, walk a new one, rename, share, import or bin them. */
function MapPicker({ session, onPick }: { session: Session; onPick: () => void }) {
  const [maps, setMaps] = useState<SavedMap[]>([]);
  const [plan, setPlan] = useState(session.mapPlan);
  const [note, setNote] = useState<{ text: string; bad?: boolean } | null>(null);
  const [binned, setBinned] = useState<SavedMap | null>(null);
  const [kb, setKb] = useState(0);
  const file = useRef<HTMLInputElement>(null);
  const undoTimer = useRef(0);

  const refresh = () => {
    const all = listMaps();
    setMaps(all);
    setKb(mapsKB());
    return all;
  };
  useEffect(() => {
    const all = refresh();
    // last-played map is the default: you usually play the same house again
    if (all[0] && !session.mapPlan.id && session.mapPlan.mode === "new" && !session.mapPlan.name) apply({ mode: "saved", id: all[0].id, name: all[0].name, spot: all[0].spot });
    else if (!session.mapPlan.name) apply({ mode: "new", id: null, name: defaultMapName(), spot: "" });
    else session.shareMap(session.mapPlan.mode === "saved" ? session.mapPlan.id : null);
    return () => clearTimeout(undoTimer.current);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function apply(p: Session["mapPlan"]) {
    const changed = p.mode !== session.mapPlan.mode || p.id !== session.mapPlan.id;
    session.mapPlan = p;
    setPlan(p);
    session.setSettings({ mapName: cleanName(p.name) || undefined, mapSpot: p.spot.trim() || undefined });
    // the other phones see the picked map (and can keep a copy)
    if (changed || !session.mapPlan.name) session.shareMap(p.mode === "saved" ? p.id : null);
    onPick();
  }
  const edit = (patch: Partial<Session["mapPlan"]>) => {
    const p = { ...plan, ...patch };
    if (p.mode === "saved" && p.id) {
      renameMap(p.id, p.name, p.spot);
      refresh();
      session.shareMap(p.id);
    }
    apply(p);
  };
  const bin = (m: SavedMap) => {
    const gone = deleteMap(m.id);
    const rest = refresh();
    setBinned(gone);
    setNote(null);
    clearTimeout(undoTimer.current);
    undoTimer.current = window.setTimeout(() => setBinned(null), 8000);
    if (plan.id === m.id) {
      if (rest[0]) apply({ mode: "saved", id: rest[0].id, name: rest[0].name, spot: rest[0].spot });
      else apply({ mode: "new", id: null, name: defaultMapName(), spot: "" });
    }
  };
  const undo = () => {
    if (!binned) return;
    if (!putMap(binned)) setNote({ text: "Couldn't put it back: this phone's storage is full.", bad: true });
    refresh();
    apply({ mode: "saved", id: binned.id, name: binned.name, spot: binned.spot });
    setBinned(null);
  };
  const share = async (m: SavedMap) => {
    try {
      const how = await exportMap(m);
      if (how === "downloaded") setNote({ text: `Saved ${m.name} as a file. Send it to another phone and tap IMPORT there.` });
      else if (how === "shared") setNote({ text: `Sent ${m.name}. On the other phone: save the file, then IMPORT it here.` });
    } catch {
      setNote({ text: "Couldn't make the file on this phone.", bad: true });
    }
  };
  const importFile = async (f: File | undefined) => {
    if (!f) return;
    try {
      if (f.size > 3_000_000) throw new Error("That file is far too big to be a map.");
      const p = readPacket(await f.text());
      const had = getMap(p.id);
      const m = savePacket(p, "FILE");
      if (!m) throw new Error("This phone's storage is full. Bin a map you don't play, then try again.");
      refresh();
      setBinned(null);
      apply({ mode: "saved", id: m.id, name: m.name, spot: m.spot });
      setNote({ text: had ? `Updated ${m.name} with the copy from the file.` : `Imported ${m.name}. Calibrate on its start spot to play it.` });
    } catch (e) {
      setNote({ text: (e as Error).message || "Couldn't read that file.", bad: true });
    }
    if (file.current) file.current.value = "";
  };

  const sel = plan.mode === "saved" ? maps.find((m) => m.id === plan.id) : null;
  const rewalk = plan.mode === "new" && plan.id ? getMap(plan.id) : null;
  return (
    <div className="field mappick">
      <div className="mp-head">
        <label>WHICH MAP · SAVED ON THIS PHONE</label>
        <button className="mp-import" onClick={() => file.current?.click()}>
          ⇩ IMPORT
        </button>
        <input ref={file} type="file" accept=".json,application/json,text/plain" hidden onChange={(e) => importFile(e.target.files?.[0])} />
      </div>
      <div className="maplist">
        <button className={`maprow new ${plan.mode === "new" && !plan.id ? "on" : ""}`} onClick={() => apply({ mode: "new", id: null, name: defaultMapName(), spot: "" })}>
          <b>+ WALK A NEW MAP</b>
          <small>EVERYONE WALKS THE HOUSE FIRST · KEPT ON THIS PHONE WHEN YOU TAP DONE</small>
        </button>
        {maps.map((m) => (
          <div className={`maprow ${plan.id === m.id ? "on" : ""}`} key={m.id}>
            <button className="pick" onClick={() => apply({ mode: "saved", id: m.id, name: m.name, spot: m.spot })}>
              <MapView className="mp-thumb" house={m.house} crumbs={m.crumbs} lift={m.lift} />
              <span className="mp-txt">
                <b>{m.name}</b>
                <small>{statLine(m)}</small>
                <small>
                  {ago(m.updated)} · PLAYED {m.plays}×{m.from ? ` · FROM ${m.from}` : ""}
                </small>
              </span>
            </button>
          </div>
        ))}
      </div>
      {binned && (
        <div className="mp-toast">
          <span>
            Binned <b>{binned.name}</b>
          </span>
          <button onClick={undo}>UNDO</button>
        </div>
      )}
      {note && <p className={`mp-note ${note.bad ? "bad" : ""}`}>{note.text}</p>}
      {maps.length === 0 && <p className="tiny">No saved maps yet. The first one you walk is kept on this phone. Got a map file from another phone? Tap IMPORT.</p>}

      {sel && (
        <div className="mp-open">
          <MapView className="mp-big" house={sel.house} crumbs={sel.crumbs} lift={sel.lift} byWalker />
          <div className="mp-legend">
            <span>
              <i className="lg-start" /> START SPOT, ARROW = AIM
            </span>
            <span>
              <i className="lg-lift" /> LIFT
            </span>
            <span>
              <i className="lg-trail" /> WHO WALKED WHERE
            </span>
          </div>
        </div>
      )}
      <div className="mapedit">
        <label>{plan.mode === "new" ? (plan.id ? "WALK AGAIN AS" : "NAME THE NEW MAP") : "MAP NAME"}</label>
        <input value={plan.name} maxLength={24} placeholder="OUR HOUSE" onChange={(e) => edit({ name: e.target.value.toUpperCase() })} />
        <label>START SPOT · WHERE EVERYONE CALIBRATES</label>
        <input className="spot" value={plan.spot} maxLength={60} placeholder="Front door mat, aiming at the stairs" onChange={(e) => edit({ spot: e.target.value })} />
      </div>
      {sel && (
        <>
          <p className="tiny">
            Opens straight away, no walking. Calibrate on the <b>same spot</b>, aiming at the <b>same landmark</b> as when it was walked, or
            things end up in the wrong rooms.
          </p>
          <div className="mp-actions">
            <button className="btn" onClick={() => apply({ mode: "new", id: sel.id, name: sel.name, spot: sel.spot })}>
              WALK AGAIN
            </button>
            <button className="btn" onClick={() => share(sel)}>
              SHARE FILE
            </button>
            <button className="btn danger" onClick={() => bin(sel)}>
              BIN IT
            </button>
          </div>
        </>
      )}
      {rewalk && (
        <div className="mp-rewalk">
          <p className="tiny">
            You&apos;ll walk <b>{rewalk.name}</b> again. When you tap DONE the new walk replaces its paths
            {rewalk.house.rooms.length + rewalk.house.doors.length + rewalk.house.tags.length ? "; its rooms, doors and tags stay" : ""}.
          </p>
          <button className="btn" onClick={() => apply({ mode: "saved", id: rewalk.id, name: rewalk.name, spot: rewalk.spot })}>
            ← KEEP THE OLD ONE
          </button>
        </div>
      )}
      <p className="mp-kb">
        {maps.length} MAP{maps.length === 1 ? "" : "S"} · {kb} KB OF ~5000 KB
      </p>
    </div>
  );
}

/** Clients: the map the host picked, drawn, with a button to keep a copy on this phone. */
function HostMap({ session }: { session: Session }) {
  const p = session.lobbyMap;
  const [, bump] = useState(0);
  if (!p) return null;
  const mine = getMap(p.id);
  const kept = !!mine && mine.updated >= p.updated;
  return (
    <div className="hostmap">
      <MapView className="mp-big" house={p.house} crumbs={p.crumbs} lift={p.lift} byWalker />
      <p className="tiny">
        MAP · <b>{p.name}</b> · {statLine(p)}
        {p.spot ? (
          <>
            <br />
            START SPOT: <b>{p.spot}</b>
          </>
        ) : null}
      </p>
      <button
        className="btn"
        disabled={kept}
        onClick={() => {
          savePacket(p, "HOST");
          bump((n) => n + 1);
        }}
      >
        {kept ? "✓ KEPT ON THIS PHONE" : mine ? "UPDATE MY COPY" : "KEEP A COPY ON THIS PHONE"}
      </button>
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
            {session.role === "client" && s?.layout === "map" && session.lobbyMap && <HostMap session={session} />}
            {session.role === "client" && s?.layout === "map" && s.mapName && !session.lobbyMap && (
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
              <p className="tiny">{PACES[s.pace].label} · how long you get to win tickets at the booths before the guests come out</p>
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
