// Tunable game constants. Distances are metres, times are seconds.

import type { MonsterKind } from "./types";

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
export const ROOM_MAX = 45; // seconds a room will shelter you per blackout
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
  quick: { label: "Quick test (1 min)", firstLight: [55, 75], light: [40, 55], dark: [90, 110], flicker: 10 },
  normal: { label: "Normal (5–7 min)", firstLight: [300, 420], light: [120, 180], dark: [180, 220], flicker: 15 },
  long: { label: "Long (7–9 min)", firstLight: [420, 540], light: [180, 240], dark: [200, 260], flicker: 15 },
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
}

export const DEFAULT_SETTINGS: Settings = { layout: "map", radius: 15, monsters: 2, tickets: 3, pace: "normal" };

export const PLAYER_COLORS = ["#7fd8ff", "#ffb347", "#c39bff", "#7dffa8"];
export const GUEST_TINTS = ["#ff4fa3", "#3fd0ff", "#ffd23f", "#9b6bff", "#ff7a3f"];
export const GUEST_NAMES = ["THE HOST", "THE PARTY POOPER", "THE TWINS", "THE BIRTHDAY BOY", "PLUS-ONE"];
/** The kinds of guest, in the order they appear: with two guests you get a classic one and a ghost. */
export const GUEST_KINDS: MonsterKind[] = ["guest", "ghost", "clown", "guest", "ghost"];
/** Names for the clowns and ghosts, one each (the game finds a guest by its name). */
export const KIND_NAMES: Record<Exclude<MonsterKind, "guest">, string[]> = {
  clown: ["THE CLOWN", "THE SAD CLOWN", "THE JOKER", "THE TUMBLER", "THE RINGMASTER"],
  ghost: ["THE GHOST", "THE WHITE SHEET", "THE GREY LADY", "THE LITTLE GHOST", "THE SHADE"],
};
