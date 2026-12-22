// Tunable game constants. Distances are metres, times are seconds.

export const PICK_R = 5.5; // GPS is ±5 m, so pickups are generous
export const ROOM_R = 6.5;
export const BOOTH_R = 6.5;
export const EXIT_R = 8;
export const REVIVE_R = 8;
export const ACTION_R = 7;

export const CATCH_R = 3.4;
export const GRAB_TIME = 1.2; // a monster must stay this close this long to catch you
export const LIGHT_R = 15;
export const LIGHT_CONE = 18; // half-angle, degrees
export const POP_TIME = 2.4; // keep the beam on a guest this long and it pops
export const POP_RESPAWN = 22;

export const BATTERY_MAX = 180; // 3 minutes of light
export const BATTERY_PICK = 60;
export const ROOM_MAX = 30; // seconds a room (or the Lift) will hide you before it wants you out; it recovers while you're away
export const REVIVE_COST = 8;
export const BOOTH_COST = 3;
export const LIVES = 3;
export const ESCAPE_TIME = 5;

export const VIEW_DIST = 45;
export const HFOV = 58; // approx horizontal FOV of a phone camera in portrait

export type PaceKey = "quick" | "normal" | "long";
export const PACES: Record<
  PaceKey,
  { label: string; firstLight: [number, number]; light: [number, number]; dark: [number, number]; flicker: number }
> = {
  quick: { label: "Quick", firstLight: [25, 32], light: [20, 26], dark: [60, 75], flicker: 6 },
  normal: { label: "Normal", firstLight: [45, 60], light: [35, 45], dark: [80, 100], flicker: 8 },
  long: { label: "Long", firstLight: [80, 100], light: [55, 70], dark: [110, 140], flicker: 10 },
};

export type MoveMode = "ar" | "steps" | "gps" | "joystick";

/** Everything distance-based shrinks for small play areas (a playground vs. a park). 40 m+ = full size. */
export const scaleOf = (radius: number) => Math.max(0.3, Math.min(1, radius / 40));

export type Layout = "map" | "circle";

export interface Settings {
  layout: Layout;
  radius: number;
  monsters: number;
  tickets: number;
  pace: PaceKey;
  /** the saved map being played or walked (shown to everyone; the crumbs stay on the host) */
  mapName?: string;
  /** where to stand and what to aim at when calibrating on that map */
  mapSpot?: string;
  /** "house": indoor distances (pickups and catches at arm's length, slower monsters). "park": outdoors. */
  space: Space;
  /** the level the game starts on (lib/levels.ts); the Lift then goes up through the rest */
  level: number;
  /** use the players' microphones: monsters that can hear react to real voices */
  mic: boolean;
}

export type Space = "house" | "park";

/** Distances for the play space. In a house GPS-sized radii would reach through walls into the next room. */
export function tune(st: Pick<Settings, "space" | "radius">) {
  const k = scaleOf(st.radius);
  if (st.space === "house")
    return { k, pick: 1.3, room: 1.8, exit: 1.8, action: 1.8, revive: 2, catchR: 1.5, light: 8, speed: 0.62, sense: 0.55, lure: 9 };
  return {
    k, pick: PICK_R * Math.max(k, 0.4), room: ROOM_R * k, exit: EXIT_R * k, action: ACTION_R * k, revive: REVIVE_R * k,
    catchR: CATCH_R * Math.max(k, 0.45), light: LIGHT_R * Math.max(k, 0.5), speed: Math.sqrt(k), sense: k, lure: 50 * k,
  };
}
export type Tune = ReturnType<typeof tune>;

export const DEFAULT_SETTINGS: Settings = { layout: "map", radius: 15, monsters: 2, tickets: 3, pace: "normal", space: "house", level: 0, mic: true };

export const PLAYER_COLORS = ["#7fd8ff", "#ffb347", "#c39bff", "#7dffa8"];
export const GUEST_TINTS = ["#ff4fa3", "#3fd0ff", "#ffd23f", "#9b6bff", "#ff7a3f"];

