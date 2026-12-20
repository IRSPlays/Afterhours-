// Walked maps saved on this phone, so the same house doesn't have to be walked every game.
// Positions are relative to the calibration spot and landmark, so a map only fits when everyone
// calibrates on the same spot, aiming at the same landmark, as when it was walked.
//
// Version 2 (lib/house.ts) keeps the walk as trails plus the house's rooms, walls, doors and tags.
// Version-1 maps (dots only) are turned into version 2 when they're read; nothing is lost.
import { cleanCrumbs, cleanHouse, houseFromCrumbs, thinTrail, type House } from "./house";
import type { Crumb } from "./types";

export interface SavedMap {
  id: string;
  name: string;
  /** where to stand and what to aim at when calibrating ("blue mat, facing the slide") */
  spot: string;
  /** the game's dots (made from the trails) */
  crumbs: Crumb[];
  /** where the Lift stands (the calibration spot when missing) */
  lift?: Crumb;
  house: House;
  created: number;
  updated: number;
  plays: number;
  /** came from another phone or a file */
  from?: string;
}

const KEY = "ah-maps";
/** What one map file says it is. */
export const FILE_KIND = "afterhours-map";

function upgrade(m: Record<string, unknown>): SavedMap | null {
  if (!m || typeof m.id !== "string" || !Array.isArray(m.crumbs)) return null;
  const crumbs = cleanCrumbs(m.crumbs);
  const lift = Array.isArray(m.lift) ? (cleanCrumbs([m.lift])[0] as Crumb | undefined) : undefined;
  return {
    id: m.id,
    name: typeof m.name === "string" ? m.name : "MAP",
    spot: typeof m.spot === "string" ? m.spot : "",
    crumbs,
    lift,
    // version 1 had no house: make one from its dots
    house: m.house ? cleanHouse(m.house) : houseFromCrumbs(crumbs),
    created: typeof m.created === "number" ? m.created : Date.now(),
    updated: typeof m.updated === "number" ? m.updated : Date.now(),
    plays: typeof m.plays === "number" ? m.plays : 0,
    from: typeof m.from === "string" ? m.from : undefined,
  };
}

function read(): SavedMap[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.map(upgrade).filter((m): m is SavedMap => m !== null) : [];
  } catch {
    return [];
  }
}

function write(maps: SavedMap[]) {
  try {
    localStorage.setItem(KEY, JSON.stringify(maps));
    return true;
  } catch {
    return false; // storage full or blocked (private mode)
  }
}

/** Newest first. */
export const listMaps = () => read().sort((a, b) => b.updated - a.updated);

export const getMap = (id: string) => read().find((m) => m.id === id) ?? null;

export const cleanName = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 24).toUpperCase();

export function defaultMapName() {
  const names = new Set(read().map((m) => m.name));
  for (let n = 1; ; n++) if (!names.has(`MAP ${n}`)) return `MAP ${n}`;
}

/** Thin the trails so a long walk doesn't fill the phone's storage. */
const packHouse = (h: House): House => ({ ...h, trails: h.trails.map((t) => ({ ...t, pts: thinTrail(t.pts) })).filter((t) => t.pts.length > 1) });

/**
 * Save a newly walked map (or a re-walk of an old one when `id` is given: the walk is replaced, the
 * rooms, doors and tags you added are kept). Returns the map, or null if storage failed.
 */
export function saveMap(name: string, spot: string, crumbs: Crumb[], id?: string, lift?: Crumb, house?: House): SavedMap | null {
  const maps = read();
  const now = Date.now();
  const old = id ? maps.find((m) => m.id === id) : undefined;
  const h = house ?? houseFromCrumbs(crumbs);
  const m: SavedMap = {
    id: old?.id ?? Math.random().toString(36).slice(2, 10),
    name: cleanName(name) || defaultMapName(),
    spot: spot.trim().slice(0, 60),
    crumbs: crumbs.map((c) => [c[0], c[1], c[2]] as Crumb),
    lift: lift ?? old?.lift,
    house: packHouse(old ? { ...old.house, trails: h.trails, stride: h.stride ?? old.house.stride, angle: h.angle ?? old.house.angle } : h),
    created: old?.created ?? now,
    updated: now,
    plays: (old?.plays ?? 0) + 1,
  };
  return write([m, ...maps.filter((x) => x.id !== m.id)]) ? m : null;
}

/** Change a saved map (the editor, renaming). Returns false if storage failed. */
export function updateMap(id: string, patch: Partial<Omit<SavedMap, "id">>): boolean {
  const maps = read();
  const m = maps.find((x) => x.id === id);
  if (!m) return false;
  Object.assign(m, patch);
  if (patch.house) m.house = packHouse(patch.house);
  return write(maps);
}

export function renameMap(id: string, name: string, spot?: string) {
  const m = getMap(id);
  if (!m) return;
  updateMap(id, { name: cleanName(name) || m.name, ...(spot !== undefined ? { spot: spot.trim().slice(0, 60) } : {}) });
}

export function markPlayed(id: string) {
  const m = getMap(id);
  if (m) updateMap(id, { plays: m.plays + 1, updated: Date.now() });
}

/** Bin a map. Returns it, so it can be put back (undo). */
export function deleteMap(id: string): SavedMap | null {
  const maps = read();
  const m = maps.find((x) => x.id === id) ?? null;
  write(maps.filter((x) => x.id !== id));
  return m;
}

/** Put a map back (undo a delete), or store one that came from another phone or a file. */
export function putMap(m: SavedMap): boolean {
  return write([m, ...read().filter((x) => x.id !== m.id)]);
}

/** Roughly how much of the phone's storage the maps use, in KB. */
export function mapsKB() {
  try {
    return Math.round(((localStorage.getItem(KEY) || "").length * 2) / 1024);
  } catch {
    return 0;
  }
}

// ------------------------------------------------------------------ files and other phones

/** A map as it travels: to a file, or from the host to the other phones. */
export interface MapPacket {
  kind: typeof FILE_KIND;
  v: 2;
  id: string;
  name: string;
  spot: string;
  lift?: Crumb;
  crumbs: Crumb[];
  house: House;
  updated: number;
}

export const packetOf = (m: SavedMap): MapPacket => ({ kind: FILE_KIND, v: 2, id: m.id, name: m.name, spot: m.spot, lift: m.lift, crumbs: m.crumbs, house: m.house, updated: m.updated });

/** Read a map packet (a file's text, or a message). Throws with a message a person can read. */
export function readPacket(v: unknown): MapPacket {
  let o = v;
  if (typeof v === "string") {
    try {
      o = JSON.parse(v);
    } catch {
      throw new Error("That file isn't an AFTERHOURS map.");
    }
  }
  const q = o as Record<string, unknown> | null;
  if (!q || q.kind !== FILE_KIND) throw new Error("That file isn't an AFTERHOURS map.");
  const crumbs = cleanCrumbs(q.crumbs);
  const house = cleanHouse(q.house);
  if (crumbs.length < 4 && !house.trails.length) throw new Error("That map is empty.");
  return {
    kind: FILE_KIND,
    v: 2,
    id: typeof q.id === "string" ? q.id.slice(0, 16) : Math.random().toString(36).slice(2, 10),
    name: cleanName(typeof q.name === "string" ? q.name : "") || "MAP",
    spot: typeof q.spot === "string" ? q.spot.slice(0, 60) : "",
    lift: Array.isArray(q.lift) ? cleanCrumbs([q.lift])[0] : undefined,
    crumbs,
    house,
    updated: typeof q.updated === "number" ? q.updated : Date.now(),
  };
}

/** Keep a map packet on this phone. A newer copy of a map already here replaces it (same id). */
export function savePacket(p: MapPacket, from: string): SavedMap | null {
  const old = getMap(p.id);
  const now = Date.now();
  const m: SavedMap = {
    id: p.id, name: p.name, spot: p.spot, crumbs: p.crumbs, lift: p.lift, house: p.house,
    created: old?.created ?? now, updated: now, plays: old?.plays ?? 0, from,
  };
  return putMap(m) ? m : null;
}

/** Hand a map to the person: the share sheet on phones (send it to another phone), a download otherwise. */
export async function exportMap(m: SavedMap): Promise<"shared" | "downloaded" | "cancelled"> {
  const text = JSON.stringify(packetOf(m));
  const name = `${m.name.replace(/[^A-Z0-9]+/gi, "-").toLowerCase() || "map"}.afterhours.json`;
  const file = new File([text], name, { type: "application/json" });
  const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean };
  if (nav.share && nav.canShare?.({ files: [file] })) {
    try {
      await nav.share({ files: [file], title: `AFTERHOURS map: ${m.name}` });
      return "shared";
    } catch (e) {
      if ((e as Error).name === "AbortError") return "cancelled";
    }
  }
  const url = URL.createObjectURL(file);
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 4000);
  return "downloaded";
}
