// Graphics quality. LOW drops the expensive effects (glow, film grain, blend modes, video filters,
// retina-resolution canvas) for slower phones. Gameplay is identical.
export const perf = { low: false, chosen: false };

export function initPerf() {
  if (typeof window === "undefined") return;
  let stored: string | null = null;
  try {
    stored = localStorage.getItem("ah-gfx");
  } catch {
    /* private mode */
  }
  if (stored === "low" || stored === "high") {
    perf.chosen = true;
    apply(stored === "low");
    return;
  }
  const nav = navigator as Navigator & { deviceMemory?: number };
  // 4 GB of RAM or less, or 4 cores or fewer: start on LOW (the in-game watchdog also drops to LOW if it stutters)
  apply((nav.hardwareConcurrency || 8) <= 4 || (nav.deviceMemory ?? 8) <= 4);
}

export function setLow(low: boolean, remember = true) {
  if (remember) {
    perf.chosen = true;
    try {
      localStorage.setItem("ah-gfx", low ? "low" : "high");
    } catch {
      /* ignore */
    }
  }
  apply(low);
}

function apply(low: boolean) {
  perf.low = low;
  document.documentElement.classList.toggle("lowfx", low);
}
