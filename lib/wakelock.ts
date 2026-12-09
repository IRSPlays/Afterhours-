"use client";
// Screen Wake Lock: keep the phone from locking while you walk around without touching it.
// The browser drops the lock whenever the tab is hidden, so ask again when we come back.
import { useEffect } from "react";

type WL = { release: () => Promise<void> };

export function useWakeLock() {
  useEffect(() => {
    const nav = navigator as Navigator & { wakeLock?: { request: (t: "screen") => Promise<WL> } };
    let lock: WL | null = null;
    let dead = false;
    const ask = () => {
      if (dead || document.visibilityState !== "visible" || !nav.wakeLock) return;
      nav.wakeLock
        .request("screen")
        .then((l) => {
          if (dead) l.release().catch(() => {});
          else lock = l;
        })
        .catch(() => {});
    };
    ask();
    document.addEventListener("visibilitychange", ask);
    addEventListener("pointerdown", ask); // some browsers only allow it after a tap
    return () => {
      dead = true;
      document.removeEventListener("visibilitychange", ask);
      removeEventListener("pointerdown", ask);
      lock?.release().catch(() => {});
    };
  }, []);
}
