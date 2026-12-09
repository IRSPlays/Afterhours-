// One camera model shared by the 2D overlay (labels, radar) and the 3D layer (models),
// so labels sit exactly on top of the 3D things they name.
//
// Game frame: x = east, y = north, z = up (metres). The camera basis `m` holds three rows:
// the camera's right, up and backward axes, written in game-frame coordinates.
// A game-frame offset d = (dx, dy, up) lands in camera space as (m0·d, m1·d, m2·d);
// the camera looks down −z, like a phone's back camera.
import { HFOV } from "./config";
import type { Vec } from "./geo";

export interface CamBasis {
  m: number[]; // 9 numbers, row-major
  eye: number; // camera height above the floor (m)
  f: number; // focal length in CSS pixels
  w: number;
  h: number;
  me: Vec;
}

const R = Math.PI / 180;

/** From the phone's full orientation (W3C alpha/beta/gamma) plus the calibration yaw. */
export function gyroBasis(e: { a: number; b: number; g: number }, yaw: number, me: Vec, w: number, h: number, hfov: number, eye: number): CamBasis {
  const cA = Math.cos(e.a * R), sA = Math.sin(e.a * R);
  const cB = Math.cos(e.b * R), sB = Math.sin(e.b * R);
  const cG = Math.cos(e.g * R), sG = Math.sin(e.g * R);
  // W3C DeviceOrientation: R = Rz(alpha) · Rx(beta) · Ry(gamma); columns = device axes in the earth frame
  const R00 = cA * cG - sA * sB * sG, R01 = -cB * sA, R02 = cG * sA * sB + cA * sG;
  const R10 = cG * sA + cA * sB * sG, R11 = cA * cB, R12 = sA * sG - cA * cG * sB;
  const R20 = -cB * sG, R21 = sB, R22 = cB * cG;
  const cy = Math.cos(yaw * R), sy = Math.sin(yaw * R);
  // game (dx, dy) -> earth (east, north): east = dx·cy + dy·sy, north = −dx·sy + dy·cy
  const row = (a: number, b: number, c: number) => [a * cy - b * sy, a * sy + b * cy, c];
  return {
    m: [...row(R00, R10, R20), ...row(R01, R11, R21), ...row(R02, R12, R22)],
    eye, f: focal(w, hfov), w, h, me,
  };
}

/** From a compass heading and pitch only (no gyro: desktop test or a phone without one). */
export function headingBasis(heading: number, pitch: number, me: Vec, w: number, h: number, hfov: number, eye = 1.45): CamBasis {
  const hh = heading * R, p = pitch * R;
  const rx = Math.cos(hh), ry = -Math.sin(hh), rz = 0; // right
  const fx = Math.sin(hh) * Math.cos(p), fy = Math.cos(hh) * Math.cos(p), fz = Math.sin(p); // forward
  // up = (−forward) × right
  const ux = -fy * rz + fz * ry, uy = -fz * rx + fx * rz, uz = -fx * ry + fy * rx;
  return { m: [rx, ry, rz, ux, uy, uz, -fx, -fy, -fz], eye, f: focal(w, hfov), w, h, me };
}

export function focal(w: number, hfov: number) {
  return w / 2 / Math.tan(((hfov || HFOV) / 2) * R);
}

/** Pinhole projection of a game-frame point `hm` metres above the floor to screen pixels. */
export function basisProjector(b: CamBasis) {
  const { m, eye, f, w, h, me } = b;
  return (gx: number, gy: number, hm: number) => {
    const dx = gx - me.x, dy = gy - me.y, up = hm - eye;
    const x = m[0] * dx + m[1] * dy + m[2] * up;
    const y = m[3] * dx + m[4] * dy + m[5] * up;
    const z = m[6] * dx + m[7] * dy + m[8] * up;
    const depth = -z;
    if (depth < 0.15) return null;
    return { x: w / 2 + (f * x) / depth, y: h / 2 - (f * y) / depth };
  };
}
