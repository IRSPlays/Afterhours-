// Walked maps saved on the host's phone, so the same playground doesn't have to be walked every game.
// Positions are relative to the calibration spot and landmark, so a map only fits when everyone
// calibrates on the same spot, aiming at the same landmark, as when it was walked.
import type { Crumb, Wall } from "./types";

export interface SavedMap {
  id: string;
  name: string;
  /** where to stand and what to aim at when calibrating ("blue mat, facing the slide") */
  spot: string;
  crumbs: Crumb[];
  /** walls marked while walking it */
  walls?: Wall[];
  created: number;
  updated: number;
  plays: number;
}

const KEY = "ah-maps";

function read(): SavedMap[] {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) || "[]");
    return Array.isArray(v) ? v.filter((m) => m && typeof m.id === "string" && Array.isArray(m.crumbs)) : [];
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
  const n = read().length + 1;
  return `MAP ${n}`;
}

/** Save a newly walked map (or re-walk an old one when `id` is given). Returns the map, or null if storage failed. */
export function saveMap(name: string, spot: string, crumbs: Crumb[], walls: Wall[], id?: string): SavedMap | null {
  const maps = read();
  const now = Date.now();
  const old = id ? maps.find((m) => m.id === id) : undefined;
  const m: SavedMap = {
    id: old?.id ?? Math.random().toString(36).slice(2, 10),
    name: cleanName(name) || defaultMapName(),
    spot: spot.trim().slice(0, 60),
    crumbs: crumbs.map((c) => [c[0], c[1], c[2]] as Crumb),
    walls: walls.map((w) => [w[0], w[1], w[2], w[3]] as Wall),
    created: old?.created ?? now,
    updated: now,
    plays: (old?.plays ?? 0) + 1,
  };
  return write([m, ...maps.filter((x) => x.id !== m.id)]) ? m : null;
}

export function renameMap(id: string, name: string, spot?: string) {
  const maps = read();
  const m = maps.find((x) => x.id === id);
  if (!m) return;
  m.name = cleanName(name) || m.name;
  if (spot !== undefined) m.spot = spot.trim().slice(0, 60);
  write(maps);
}

export function markPlayed(id: string) {
  const maps = read();
  const m = maps.find((x) => x.id === id);
  if (!m) return;
  m.plays += 1;
  m.updated = Date.now();
  write(maps);
}

export function deleteMap(id: string) {
  write(read().filter((m) => m.id !== id));
}
