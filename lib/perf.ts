// Graphics quality. LOW drops the expensive effects (glow, film grain, blend modes, video filters,
// motion blur) for slower phones. Gameplay is identical.
// Resolution is a separate choice (HIGH / MEDIUM / LOW / EXTRA LOW): how many pixels the camera feed, the 3D layer
// and the 2D overlay use. If the player hasn't picked one, it follows the graphics setting.
export type Res = "high" | "medium" | "low" | "xlow";
export const RES_K: Record<Res, number> = { high: 1, medium: 0.75, low: 0.55, xlow: 0.4 };
/** Camera feed size for each resolution (the picture is only a backdrop). */
export const RES_CAM: Record<Res, [number, number]> = { high: [1280, 720], medium: [960, 540], low: [640, 360], xlow: [320, 240] };

export const perf = { low: false, chosen: false, res: "high" as Res, resChosen: false };

export function initPerf() {
  if (typeof window === "undefined") return;
  let stored: string | null = null;
  let res: string | null = null;
  try {
    stored = localStorage.getItem("ah-gfx");
    res = localStorage.getItem("ah-res");
  } catch {
    /* private mode */
  }
  if (res === "high" || res === "medium" || res === "low" || res === "xlow") {
    perf.res = res;
    perf.resChosen = true;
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

export function setRes(res: Res) {
  perf.res = res;
  perf.resChosen = true;
  try {
    localStorage.setItem("ah-res", res);
  } catch {
    /* ignore */
  }
}

function apply(low: boolean) {
  perf.low = low;
  if (!perf.resChosen) perf.res = low ? "low" : "high";
  document.documentElement.classList.toggle("lowfx", low);
}
