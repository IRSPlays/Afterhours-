// The five levels. Every level re-skins the same mapped house (or park): its own look, sound, monster,
// story and way of earning the golden tickets that open the Lift. Everything level-specific that the
// simulation, the HUD and the renderers need is here, so a level is one entry in LEVELS.
import type { MonsterKind } from "./types";

export type TicketRule =
  /** Level 0: ticket pieces hidden around the map, found by the hum (louder and flickery near one) */
  | "pieces"
  /** Level 1: crystals that only glow (and can only be picked up) with your flashlight OFF */
  | "crystals"
  /** Level 2: pay machines: feed one coins and it prints a ticket */
  | "machines"
  /** Level 3: the party: tickets appear during blackouts, prize booths, lights/dark cycle */
  | "party"
  /** Level 4: one ticket at a time, far ahead, on a timer */
  | "relay";

export interface LevelDef {
  n: number;
  name: string;
  /** shown on the Lift's floor counter */
  floor: string;
  /** what a ticket is called on this level */
  ticket: string;
  rule: TicketRule;
  /** the lights/flicker/blackout cycle (Level 3 only); every other level goes dark for good after the intro */
  cycle: boolean;
  monsters: MonsterKind[];
  /** the popper's name on this level */
  lure: string;
  intro: { tag: string; title: string; sub: string };
  /** the three things to know, shown while the lights are still on: a sign and a short line */
  rules: [string, string][];
  /** what a monster here is called in the hints */
  foe: string;
  /** hiding rooms you unlock with coins (Level 0 has none: you hold still instead) */
  hides: boolean;
  /** this level's own gauge on the HUD */
  gauge: string;
  /** the level's gadget button, if it has one */
  gadget?: { a: "ping" | "barricade"; label: string; cool: number };
  /** said while the level plays */
  pa: string;
  /** the scrawl on the wall in the dark */
  scrawl: string;
  /** the look: a tint over the camera picture, the 3D sky light in the dark, fog */
  theme: { tint: string; tintA: number; sky: string; ground: string; fog: string; glow: string; css: string };
  /** the device in your hands on this level (the HUD): its name, its labels, its screen colour, its notes */
  gui: LevelGui;
}

export interface LevelGui {
  /** printed on the case */
  device: string;
  /** what the owner wrote on it */
  owner: string;
  /** the four counters: coins, tickets, lives, light */
  rows: [string, string, string, string];
  /** the big button */
  light: string;
  lightOn: string;
  /** the screen's colour, "r,g,b" */
  screen: string;
  /** the screen's burnt-in text */
  burn: string;
  /** the sticky note, before and after it goes dark */
  note: string;
  noteDark: string;
}

export const LEVELS: LevelDef[] = [
  {
    n: 0,
    name: "THE YELLOW ROOMS",
    floor: "0",
    ticket: "PIECE",
    rule: "pieces",
    cycle: false,
    monsters: ["bacteria", "bacteria", "bacteria"],
    lure: "LIGHTER",
    intro: {
      tag: "LEVEL 0",
      title: "THE YELLOW ROOMS",
      sub: "You slipped through the wall. The lights hum. Somewhere a golden ticket was torn into pieces.",
    },
    rules: [["◉", "FOLLOW THE HUM. It gets louder near a ticket piece. Nothing shows on the tracker."], ["✋", "FREEZE when it's close. It only feels movement: hold the phone dead still and it walks away."], ["◍", "ALMOND WATER keeps you sane. Lose your mind and the device starts lying to you."]],
    foe: "BACTERIA",
    hides: false,
    gauge: "SANITY",
    pa: "…bzzzzzzzzzzzzzzzzzz…",
    scrawl: "dont move",
    theme: { tint: "#c9b14a", tintA: 0.32, sky: "#b8a24a", ground: "#5b4b1c", fog: "#8a7a30", glow: "#ffe27a", css: "lvl0" },
    gui: { device: "M.E.G. FIELD UNIT", owner: "AGENT", rows: ["CASH", "PIECES", "LIVES", "TORCH"], light: "TORCH", lightOn: "TORCH ON", screen: "214,232,92", burn: "LVL 0", note: "follow the\nHUM", noteDark: "FREEZE\nif it's close" },
  },
  {
    n: 1,
    name: "THE CAVES",
    floor: "1",
    ticket: "CRYSTAL",
    rule: "crystals",
    cycle: false,
    monsters: ["crawler", "crawler", "crawler"],
    lure: "FLARE",
    intro: {
      tag: "LEVEL 1",
      title: "THE CAVES",
      sub: "Water drips somewhere above you. Something up there is listening.",
    },
    rules: [["◌", "LAMP OFF to see crystals glow. Carry them to the Lift one at a time."], ["🤫", "THEY ARE BLIND. They hear your voice and your feet. Step slowly. Move when the cave roars."], ["≋", "WATCH YOUR AIR. The Lift and the blue air pockets fill it up. Sonar shows everything, and everything hears it."]],
    foe: "CRAWLER",
    hides: false,
    gauge: "AIR",
    gadget: { a: "ping", label: "SONAR", cool: 9 },
    pa: "…drip… …drip…",
    scrawl: "they hear you",
    theme: { tint: "#1b4a52", tintA: 0.45, sky: "#2a5560", ground: "#0b1a1c", fog: "#0c2226", glow: "#6affe0", css: "lvl1" },
    gui: { device: "DEEPCAVE SONAR", owner: "DIVER", rows: ["COINS", "CRYSTAL", "LIVES", "LAMP"], light: "LAMP", lightOn: "LAMP ON", screen: "80,255,220", burn: "SONAR", note: "lamp OFF\n= crystals", noteDark: "SHHH.\nit's above you" },
  },
  {
    n: 2,
    name: "THE CAR PARK",
    floor: "2",
    ticket: "TICKET",
    rule: "machines",
    cycle: false,
    monsters: ["smiler", "smiler", "smiler"],
    lure: "CAR ALARM",
    intro: {
      tag: "LEVEL 2",
      title: "THE CAR PARK",
      sub: "Concrete and orange light. Something down here is always smiling.",
    },
    rules: [["◎", "5 COINS buy a ticket at a pay machine. Then walk it back to the Lift."], ["=)", "IF YOU CAN SEE THE SMILE, IT CAN SEE YOU. Get out of sight. They drift round the same loops: learn them."], ["▮", "TORCH OFF. Smilers love light. And with a ticket in your hand, the Lift's BARRIER opens and shuts."]],
    foe: "SMILERS",
    hides: true,
    gauge: "SPOTTED",
    pa: "PLEASE PAY BEFORE RETURNING TO YOUR VEHICLE",
    scrawl: "lights off",
    theme: { tint: "#c26a1c", tintA: 0.3, sky: "#a0571a", ground: "#2a1a0a", fog: "#3a2410", glow: "#ffb347", css: "lvl2" },
    gui: { device: "PARK·N·PAY ATTENDANT", owner: "BAY", rows: ["COINS", "PAID", "LIVES", "TORCH"], light: "TORCH", lightOn: "TORCH ON", screen: "255,150,40", burn: "P2", note: "feed the\nmachines", noteDark: "torch OFF.\nthey love\nthe light" },
  },
  {
    n: 3,
    name: "PLAY FUN",
    floor: "3",
    ticket: "TICKET",
    rule: "party",
    cycle: true,
    monsters: ["guest", "ghost", "clown", "guest", "ghost"],
    lure: "PARTY POPPER",
    intro: {
      tag: "LEVEL 3",
      title: "PLAY FUN =)",
      sub: "Balloons. Music. Nobody here is a guest any more.",
    },
    rules: [["👁", "KEEP THEM ON CAMERA. Guests only move when nobody is looking. You can't watch them all."], ["★", "TICKETS: win them at the booths while the lights are on, or find them in the dark."], ["♪", "WHEN THE MUSIC STOPS, DON'T MOVE."]],
    foe: "GUEST",
    hides: true,
    gauge: "WATCHED",
    pa: "ATTENTION GUESTS. THE PARTY IS STARTING =)",
    scrawl: "don't blink",
    theme: { tint: "#3a1450", tintA: 0.2, sky: "#4a5a80", ground: "#2a1a30", fog: "#1a0a24", glow: "#ff4fa3", css: "lvl3" },
    gui: { device: "FUNT█ME STAFF PAG", owner: "#7", rows: ["TOKENS", "TICKETS", "LIVES", "LIGHT"], light: "LIGHT", lightOn: "LIGHT ON", screen: "255,181,71", burn: "PAGE 07", note: "it only moves\nin the dark", noteDark: "KEEP LOOKING\nAT THEM" },
  },
  {
    n: 4,
    name: "RUN FOR YOUR LIFE",
    floor: "4",
    ticket: "TICKET",
    rule: "relay",
    cycle: false,
    monsters: ["runner", "runner"],
    lure: "FLASHBANG",
    intro: {
      tag: "LEVEL 4",
      title: "RUN FOR YOUR LIFE",
      sub: "Something is already coming. Walk fast. Don't actually run.",
    },
    rules: [["➤", "FOLLOW THE ARROW to each ticket before it runs out."], ["⊘", "DON'T LOOK AT IT. More than a second on your camera and it goes mad."], ["▤", "BARRICADE behind you. Your light slows it down, but then you're looking."]],
    foe: "RUNNER",
    hides: false,
    gauge: "DON'T LOOK",
    gadget: { a: "barricade", label: "BARRICADE", cool: 22 },
    pa: "!!!!!!!!!!!!!!!!!!!!!!!!!",
    scrawl: "RUN",
    theme: { tint: "#7a0a0a", tintA: 0.35, sky: "#802020", ground: "#200606", fog: "#300808", glow: "#ff3a3a", css: "lvl4" },
    gui: { device: "EMERGENCY BEACON", owner: "SURVIVOR", rows: ["COINS", "TICKET", "LIVES", "LIGHT"], light: "SLOW IT", lightOn: "LIGHT ON", screen: "255,60,50", burn: "SOS", note: "GO GO GO", noteDark: "DON'T LOOK\nAT IT" },
  },
];

export const LAST_LEVEL = LEVELS.length - 1;
export const levelOf = (n: number | undefined) => LEVELS[Math.max(0, Math.min(LAST_LEVEL, n ?? 3))];

/** How each kind of monster behaves (the AI in lib/sim.ts reads this). */
export interface MonsterProps {
  /** shining the flashlight on it for this long pops it (0 = it can't be popped) */
  popTime: number;
  /** the flashlight slows it to this fraction of its speed instead (runner) */
  lightSlow: number;
  /** speeds, m/s at full size (scaled for small maps) */
  hunt: number;
  roam: number;
  /** goes straight through walls (ghost) */
  phase: boolean;
  /** how well it hears (voices through the microphones, footsteps) */
  ears: number;
  /** it can't see at all: it only finds you by sound (crawler) */
  blind: boolean;
  /** it only moves while nobody has it on camera (party guests) */
  shy: boolean;
  /** it never stops hunting (runner) */
  relentless: boolean;
}

const base: MonsterProps = { popTime: 3, lightSlow: 1, hunt: 0.8, roam: 0.5, phase: false, ears: 1, blind: false, shy: false, relentless: false };

export const MONSTER_PROPS: Record<MonsterKind, MonsterProps> = {
  guest: { ...base, hunt: 1.4, roam: 0.7, shy: true },
  clown: { ...base, hunt: 1.6, roam: 0.8, shy: true },
  // the ghost doesn't care if you're looking, but it's slow and the light finishes it quickly
  ghost: { ...base, popTime: 1.6, hunt: 0.7, phase: true },
  bacteria: { ...base, popTime: 0, hunt: 1.25, roam: 0.6, ears: 0.6 },
  crawler: { ...base, popTime: 2.6, hunt: 1.65, roam: 0.4, ears: 2.2, blind: true },
  smiler: { ...base, popTime: 0, hunt: 1.95, roam: 1.2, ears: 0.8 },
  runner: { ...base, popTime: 0, lightSlow: 0.35, hunt: 0.95, roam: 0.95, relentless: true },
};

/** Display names per kind (the game finds a monster by its name). */
export const KIND_NAMES: Record<MonsterKind, string[]> = {
  guest: ["THE HOST", "THE PARTY POOPER", "THE TWINS", "THE BIRTHDAY BOY", "PLUS-ONE"],
  clown: ["THE CLOWN", "THE SAD CLOWN", "THE JOKER", "THE TUMBLER", "THE RINGMASTER"],
  ghost: ["THE GHOST", "THE WHITE SHEET", "THE GREY LADY", "THE LITTLE GHOST", "THE SHADE"],
  bacteria: ["THE BACTERIA", "THE TALL ONE", "THE TWITCH", "THE STAIN", "THE STRETCH"],
  crawler: ["THE CRAWLER", "THE HANGER", "THE DRIP", "THE PALE ONE", "THE CEILING"],
  smiler: ["THE SMILER", "THE WIDE ONE", "TOO MANY TEETH", "THE GRIN", "OLD PEARLY"],
  runner: ["THE RUNNER", "THE OTHER RUNNER", "THE SMILE", "THE CHASER", "THE LONG LEGS"],
};
