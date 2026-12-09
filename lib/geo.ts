export interface Vec { x: number; y: number }
export interface LatLon { lat: number; lon: number }

const M_PER_DEG_LAT = 110574;

/** Equirectangular projection: x = metres east, y = metres north of origin. */
export function toLocal(origin: LatLon, lat: number, lon: number): Vec {
  const mPerDegLon = 111320 * Math.cos((origin.lat * Math.PI) / 180);
  return { x: (lon - origin.lon) * mPerDegLon, y: (lat - origin.lat) * M_PER_DEG_LAT };
}

export const dist = (a: Vec, b: Vec) => Math.hypot(a.x - b.x, a.y - b.y);

/** Compass bearing from a to b in degrees, 0 = north, clockwise. */
export function bearing(a: Vec, b: Vec) {
  return ((Math.atan2(b.x - a.x, b.y - a.y) * 180) / Math.PI + 360) % 360;
}

/** Signed difference b - a in [-180, 180). */
export function angleDiff(a: number, b: number) {
  return ((((b - a) % 360) + 540) % 360) - 180;
}

export function lerpAngle(a: number, b: number, t: number) {
  if (!Number.isFinite(a)) return Number.isFinite(b) ? b : 0;
  if (!Number.isFinite(b)) return a;
  return (a + angleDiff(a, b) * t + 360) % 360;
}

export function moveToward(p: Vec, target: Vec, step: number): Vec {
  const d = dist(p, target);
  if (d <= step || d === 0) return { x: target.x, y: target.y };
  return { x: p.x + ((target.x - p.x) / d) * step, y: p.y + ((target.y - p.y) / d) * step };
}

export const clamp = (v: number, a: number, b: number) => Math.max(a, Math.min(b, v));
