"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Sound } from "@/lib/audio";
import { initPerf } from "@/lib/perf";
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
  const [session, setSession] = useState<Session | null>(null);
  const sensors = useMemo(() => new Sensors(), []);
  const sound = useMemo(() => new Sound(), []);
  const sessionRef = useRef<Session | null>(null);
  sessionRef.current = session;

  useEffect(() => {
    initPerf();
    try {
      setName(localStorage.getItem("ah-name") || "");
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
      {screen === "title" && <Title name={name} setName={setName} onGo={go} onHowTo={() => { sound.init(); sound.click(); setScreen("howto"); }} />}
      {screen === "howto" && <HowTo onBack={() => setScreen("title")} />}
      {screen === "lobby" && (
        <Lobby
          mode={mode}
          name={name}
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
