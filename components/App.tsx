"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Sound } from "@/lib/audio";
import { initPerf } from "@/lib/perf";
import { initOffline } from "@/lib/offline";
import { Sensors } from "@/lib/sensors";
import type { Session } from "@/lib/session";
import HowTo from "./HowTo";
import Lobby, { type LobbyMode } from "./Lobby";
import Play from "./Play";
import Title from "./Title";

type Screen = "title" | "howto" | "lobby" | "play";

export default function App() {
  const [screen, setScreen] = useState<Screen>("title");
  const [mode, setMode] = useState<LobbyMode>("host");
  const [name, setName] = useState("");
  // the level picked on the title screen's floor directory (the Lobby starts on it)
  const [level, setLevel] = useState(0);
  const [session, setSession] = useState<Session | null>(null);
  const sensors = useMemo(() => new Sensors(), []);
  const sound = useMemo(() => new Sound(), []);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  useEffect(() => {
    initPerf();
    initOffline();
    try {
      setName(localStorage.getItem("ah-name") || "");
      const lv = Number(localStorage.getItem("ah-level"));
      if (lv >= 0 && lv <= 4) setLevel(lv);
    } catch {
      /* private mode */
    }
    return () => sessionRef.current?.destroy();
  }, []);

  const go = (m: LobbyMode) => {
    sound.init();
    sound.click();
    const n = (name.trim() || "GUEST").toUpperCase().slice(0, 12);
    setName(n);
    try {
      localStorage.setItem("ah-name", n);
    } catch {
      /* ignore */
    }
    setMode(m);
    setScreen("lobby");
  };

  // menus have their own ambience; browsers only allow audio after a tap, so it starts on the first one
  useEffect(() => {
    if (screen === "play") return;
    if (sound.ctx) sound.lobby();
    const first = () => {
      const fresh = !sound.ctx;
      sound.init();
      sound.lobby();
      if (fresh) sound.tape();
    };
    window.addEventListener("pointerdown", first, { once: true });
    return () => window.removeEventListener("pointerdown", first);
  }, [screen, sound]);

  const exitToTitle = () => {
    session?.destroy();
    setSession(null);
    sound.setHum(0);
    sound.setStatic(0);
    sensors.setTorch(false);
    sensors.stopCamera(); // don't leave the camera running on the title screen
    setScreen("title");
  };

  return (
    <>
      {screen === "title" && <Title name={name} setName={setName} level={level} setLevel={(n) => { sound.init(); sound.click(); setLevel(n); try { localStorage.setItem("ah-level", String(n)); } catch { /* ignore */ } }} onGo={go} onHowTo={() => { sound.init(); sound.paper(); setScreen("howto"); }} onKey={() => sound.key()} />}
      {screen === "howto" && <HowTo onBack={() => { sound.paper(); setScreen("title"); }} />}
      {screen === "lobby" && (
        <Lobby
          mode={mode}
          name={name}
          level={level}
          sensors={sensors}
          sound={sound}
          onBack={exitToTitle}
          onStart={(s) => {
            setSession(s);
            setScreen("play");
          }}
        />
      )}
      {screen === "play" && session && <Play session={session} sensors={sensors} sound={sound} onExit={exitToTitle} />}
      <div className="vignette" />
      <div className="grain" />
      <div className="scanlines" />
    </>
  );
}
