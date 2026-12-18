// Canvas renderer for the "fake AR" layer: things are placed on top of the live camera
// using GPS distance + compass bearing, like a heads-up display.
import { depthHides, drawOccluded, occlusion, type Box } from "./occlusion";
import type { DepthGrid } from "./xr";
import { HFOV, LIGHT_CONE, POP_TIME, VIEW_DIST, GRAB_TIME, scaleOf } from "./config";
import { angleDiff, bearing, dist, type Vec } from "./geo";
import type { GameState, Monster } from "./types";
import { perf } from "./perf";
import { basisProjector, gyroBasis } from "./camera";
import { ghostAlpha } from "./ghost";

export interface Particle {
  x: number; y: number; vx: number; vy: number; life: number; max: number;
  color: string; size: number; rot: number; vr: number; kind: "confetti" | "spark" | "text"; text?: string;
}

export interface Fonts { hud: string; type: string; display: string; party: string }

export interface View {
  ctx: CanvasRenderingContext2D;
  w: number; h: number;
  t: number;
  heading: number; pitch: number;
  me: Vec; myId: string;
  s: GameState;
  dark: boolean;
  flashOn: boolean;
  fonts: Fonts;
  particles: Particle[];
  jump: { at: number; tint: string } | null;
  radarBoost: boolean;
  bottomInset: number;
  dt: number;
  /** Effective horizontal field of view of the camera picture on screen (non-AR modes). */
  hfov: number;
  /** Real AR: project a world point h metres above ground to the screen. */
  xr?: (gx: number, gy: number, h: number) => { x: number; y: number; z?: number } | null;
  /** Real AR depth from ARCore (fresh), for hiding things behind real surfaces. */
  depth?: DepthGrid | null;
  /** canvas pixel ratio (for the occlusion scratch layer) */
  dpr?: number;
  /** The 3D layer draws the models; this canvas only adds labels, radar and effects. */
  three?: boolean;
  /** The HUD draws the tracker on the staff pager instead. */
  noRadar?: boolean;
}

/**
 * True camera projection for phones without WebXR: uses the full device rotation (turn, tilt and roll)
 * and a pinhole camera model, so objects stay put on the camera picture instead of sliding.
 * yaw = rotation from the game frame to the gyro frame (degrees); eye = phone height above ground.
 */
export function orientationProjector(
  e: { a: number; b: number; g: number }, yaw: number, me: Vec, w: number, h: number, hfov: number, eye = 1.4,
) {
  return basisProjector(gyroBasis(e, yaw, me, w, h, hfov, eye));
}

// Network snapshots arrive ~10x a second; glide other players and guests between them.
const shown = new Map<string, Vec>();
function glide(id: string, target: Vec, dt: number): Vec {
  const cur = shown.get(id) as (Vec & { z?: number }) | undefined;
  if (!cur || dist(cur, target) > 6) {
    const p = { x: target.x, y: target.y, z: (target as { z?: number }).z };
    shown.set(id, p);
    return p;
  }
  cur.z = (target as { z?: number }).z;
  const k = Math.min(1, dt * 10);
  cur.x += (target.x - cur.x) * k;
  cur.y += (target.y - cur.y) * k;
  return cur;
}

/** Where a glided thing is being shown this frame (read-only; drawWorld advances it). */
export function shownPos(id: string): (Vec & { z?: number }) | undefined {
  return shown.get(id);
}

const deg = (r: number) => (r * 180) / Math.PI;
const smooth = (a: number, b: number, x: number) => {
  const t = Math.max(0, Math.min(1, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function project(v: View, p: Vec, heightM: number) {
  const d = Math.max(dist(v.me, p), 1.2);
  const rel = angleDiff(v.heading, bearing(v.me, p));
  if (v.xr) {
    const z = (p as { z?: number }).z ?? 0; // floor height where this thing stands (from mapping)
    const g = v.xr(p.x, p.y, z);
    const top = v.xr(p.x, p.y, z + heightM);
    if (!g || !top) return { d, rel, x: 0, y: 0, size: 0, visible: false };
    return {
      d, rel, x: g.x, y: g.y, z: g.z ?? d,
      size: Math.min(v.h * 1.6, Math.hypot(g.x - top.x, g.y - top.y)),
      visible: g.x > -v.w * 0.6 && g.x < v.w * 1.6 && g.y > -v.h && g.y < v.h * 2.5,
    };
  }
  const pxPerDeg = v.w / (v.hfov || HFOV);
  const horizon = v.h * 0.5 + v.pitch * pxPerDeg;
  return {
    d, rel,
    x: v.w / 2 + rel * pxPerDeg,
    y: horizon + deg(Math.atan(1.45 / d)) * pxPerDeg,
    size: Math.min(v.h * 1.4, deg(Math.atan(heightM / d)) * pxPerDeg),
    visible: Math.abs(rel) < (v.hfov || HFOV) / 2 + 15,
  };
}

/** How lit is something at (rel, d)? 1 = full daylight. */
function lightAt(v: View, rel: number, d: number) {
  if (!v.dark) return 1;
  let l = 0.05;
  const reach = 24 * Math.max(scaleOf(v.s.settings.radius), 0.5);
  if (v.flashOn && d < reach) {
    const a = Math.abs(rel);
    if (a < 26) l = Math.max(l, Math.pow(1 - a / 26, 0.5) * (1 - d / reach));
  }
  return l;
}

// ---------------------------------------------------------------- sprites

function glow(ctx: CanvasRenderingContext2D, color: string, blur: number) {
  if (perf.low) return; // shadowBlur is the single most expensive canvas operation on phones
  ctx.shadowColor = color;
  ctx.shadowBlur = blur;
}

function drawCoin(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, t: number, l: number, big: boolean) {
  const spin = Math.cos(t * 3.2 + x * 0.01);
  const r = s / 2;
  const bob = Math.sin(t * 2.2 + x) * r * 0.25;
  ctx.save();
  ctx.translate(x, y - r * 1.6 + bob);
  ctx.globalAlpha *= Math.max(0.25, l) + (big ? 0.2 : 0);
  glow(ctx, "#ffd94a", big ? 30 : 14 + 10 * (1 - l));
  ctx.scale(Math.max(0.12, Math.abs(spin)), 1);
  const g = ctx.createLinearGradient(-r, -r, r, r);
  g.addColorStop(0, "#fff3a8");
  g.addColorStop(0.5, big ? "#ffb300" : "#f5c518");
  g.addColorStop(1, "#a87400");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.arc(0, 0, r, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "#7a5200";
  ctx.lineWidth = r * 0.12;
  ctx.beginPath();
  ctx.arc(0, 0, r * 0.78, 0, Math.PI * 2);
  ctx.stroke();
  // smiley stamp
  if (spin > 0) {
    ctx.fillStyle = "#7a5200";
    ctx.beginPath();
    ctx.arc(-r * 0.25, -r * 0.18, r * 0.09, 0, Math.PI * 2);
    ctx.arc(r * 0.25, -r * 0.18, r * 0.09, 0, Math.PI * 2);
    ctx.fill();
    ctx.beginPath();
    ctx.arc(0, 0, r * 0.4, 0.15 * Math.PI, 0.85 * Math.PI);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBattery(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, t: number, l: number) {
  const w = s * 0.45, h = s;
  const bob = Math.sin(t * 2 + x) * h * 0.06;
  ctx.save();
  ctx.translate(x, y - h * 0.75 + bob);
  ctx.rotate(Math.sin(t * 1.3) * 0.12);
  ctx.globalAlpha *= Math.max(0.35, l);
  const pulse = 0.5 + 0.5 * Math.sin(t * 5);
  glow(ctx, "#5dff9b", 12 + pulse * 18);
  ctx.fillStyle = "#1d2b22";
  ctx.fillRect(-w / 2, -h / 2, w, h);
  ctx.fillStyle = "#c9d1cc";
  ctx.fillRect(-w * 0.2, -h / 2 - h * 0.08, w * 0.4, h * 0.08);
  ctx.shadowBlur = 0;
  ctx.fillStyle = `rgba(93,255,155,${0.55 + pulse * 0.45})`;
  const fill = (h - h * 0.14) * (0.5 + 0.5 * pulse);
  ctx.fillRect(-w / 2 + w * 0.12, h / 2 - h * 0.07 - fill, w * 0.76, fill);
  ctx.fillStyle = "#0b120d";
  ctx.beginPath();
  ctx.moveTo(w * 0.08, -h * 0.25);
  ctx.lineTo(-w * 0.22, h * 0.04);
  ctx.lineTo(0, h * 0.04);
  ctx.lineTo(-w * 0.08, h * 0.28);
  ctx.lineTo(w * 0.22, -h * 0.04);
  ctx.lineTo(0, -h * 0.04);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
}

function drawTicket(ctx: CanvasRenderingContext2D, x: number, y: number, s: number, t: number) {
  ctx.save();
  ctx.translate(x, y - s * 0.9 + Math.sin(t * 1.7) * s * 0.1);
  // rays
  ctx.save();
  ctx.rotate(t * 0.6);
  ctx.globalAlpha *= 0.35;
  ctx.fillStyle = "#ffe27a";
  for (let i = 0; i < 10; i++) {
    ctx.rotate((Math.PI * 2) / 10);
    ctx.beginPath();
    ctx.moveTo(0, 0);
    ctx.lineTo(-s * 0.08, -s * 1.1);
    ctx.lineTo(s * 0.08, -s * 1.1);
    ctx.fill();
  }
  ctx.restore();
  ctx.scale(Math.cos(t * 2) * 0.35 + 0.75, 1);
  glow(ctx, "#ffd54a", 40);
  const w = s, h = s * 0.5;
  ctx.fillStyle = "#ffcf3a";
  ctx.beginPath();
  ctx.moveTo(-w / 2, -h / 2);
  ctx.lineTo(w / 2, -h / 2);
  ctx.arc(w / 2, 0, h * 0.18, -Math.PI / 2, Math.PI / 2, true);
  ctx.lineTo(w / 2, h / 2);
  ctx.lineTo(-w / 2, h / 2);
  ctx.arc(-w / 2, 0, h * 0.18, Math.PI / 2, -Math.PI / 2, true);
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = "#8a5d00";
  ctx.setLineDash([h * 0.08, h * 0.08]);
  ctx.lineWidth = h * 0.05;
  ctx.strokeRect(-w * 0.38, -h * 0.34, w * 0.76, h * 0.68);
  ctx.setLineDash([]);
  ctx.fillStyle = "#6b4300";
  ctx.font = `bold ${h * 0.32}px sans-serif`;
  ctx.textAlign = "center";
  ctx.textBaseline = "middle";
  ctx.fillText("ADMIT ONE", 0, 0);
  ctx.restore();
}

function label(v: View, x: number, y: number, text: string, color = "#f2e9c9", size = 15, alpha = 1) {
  const ctx = v.ctx;
  ctx.save();
  ctx.globalAlpha *= alpha;
  ctx.font = `${size}px ${v.fonts.hud}`;
  ctx.textAlign = "center";
  ctx.textBaseline = "bottom";
  const w = ctx.measureText(text).width + 10;
  ctx.fillStyle = "rgba(0,0,0,0.55)";
  ctx.fillRect(x - w / 2, y - size - 2, w, size + 4);
  ctx.fillStyle = color;
  ctx.fillText(text, x, y + 1);
  ctx.restore();
}

function drawDoor(v: View, x: number, y: number, s: number, unlocked: boolean, name: string, cost: number, d: number, l: number) {
  const ctx = v.ctx;
  const w = s * 0.5, h = s;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha *= Math.max(0.3, l);
  // frame
  ctx.fillStyle = "#2a261c";
  ctx.fillRect(-w / 2 - w * 0.08, -h - w * 0.08, w * 1.16, h + w * 0.08);
  if (unlocked) {
    const g = ctx.createLinearGradient(0, -h, 0, 0);
    g.addColorStop(0, "#fff4c2");
    g.addColorStop(1, "#ffb347");
    glow(ctx, "#ffcf6e", 35);
    ctx.fillStyle = g;
    ctx.fillRect(-w / 2, -h, w, h);
    ctx.shadowBlur = 0;
    ctx.fillStyle = "#6b5a36";
    ctx.beginPath(); // door swung open
    ctx.moveTo(-w / 2, -h);
    ctx.lineTo(-w / 2 - w * 0.35, -h * 0.92);
    ctx.lineTo(-w / 2 - w * 0.35, -h * 0.05);
    ctx.lineTo(-w / 2, 0);
    ctx.fill();
  } else {
    ctx.fillStyle = "#8c7a4e";
    ctx.fillRect(-w / 2, -h, w, h);
    ctx.fillStyle = "#6e6040";
    ctx.fillRect(-w * 0.38, -h * 0.9, w * 0.76, h * 0.35);
    ctx.fillRect(-w * 0.38, -h * 0.48, w * 0.76, h * 0.4);
    ctx.fillStyle = "#d9c27a";
    ctx.beginPath();
    ctx.arc(w * 0.32, -h * 0.47, w * 0.05, 0, Math.PI * 2);
    ctx.fill();
    // sign
    ctx.fillStyle = "#e8e0c8";
    ctx.fillRect(-w * 0.36, -h * 0.82, w * 0.72, h * 0.16);
    ctx.fillStyle = "#8b0e0e";
    ctx.font = `bold ${h * 0.065}px ${v.fonts.display}`;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText("STAFF ONLY", 0, -h * 0.74);
    // padlock
    ctx.fillStyle = "#c9a227";
    ctx.fillRect(w * 0.18, -h * 0.45, w * 0.18, w * 0.15);
    ctx.strokeStyle = "#c9a227";
    ctx.lineWidth = w * 0.03;
    ctx.beginPath();
    ctx.arc(w * 0.27, -h * 0.45, w * 0.06, Math.PI, 0);
    ctx.stroke();
  }
  ctx.restore();
}

function drawBooth(v: View, x: number, y: number, s: number, t: number, d: number, l: number) {
  const ctx = v.ctx;
  const w = s * 0.9, h = s;
  ctx.save();
  ctx.translate(x, y);
  ctx.globalAlpha *= Math.max(0.35, l);
  ctx.fillStyle = "#3a2a1a";
  ctx.fillRect(-w / 2, -h * 0.45, w, h * 0.45);
  ctx.fillStyle = "#5c1f2e";
  ctx.fillRect(-w / 2, -h * 0.45, w, h * 0.08);
  // striped awning
  const stripes = 6;
  for (let i = 0; i < stripes; i++) {
    ctx.fillStyle = i % 2 ? "#f4ecd8" : "#c0283d";
    ctx.beginPath();
    const x0 = -w / 2 - w * 0.05 + (i * w * 1.1) / stripes;
    const x1 = x0 + (w * 1.1) / stripes;
    ctx.moveTo(x0 + w * 0.04, -h);
    ctx.lineTo(x1 + w * 0.04, -h);
    ctx.lineTo(x1, -h * 0.78);
    ctx.quadraticCurveTo((x0 + x1) / 2, -h * 0.7, x0, -h * 0.78);
    ctx.fill();
  }
  // posts
  ctx.fillStyle = "#2a1f14";
  ctx.fillRect(-w / 2, -h * 0.8, w * 0.04, h * 0.4);
  ctx.fillRect(w / 2 - w * 0.04, -h * 0.8, w * 0.04, h * 0.4);
  // chasing bulbs
  for (let i = 0; i < 8; i++) {
    const on = Math.floor(t * 6 + i) % 3 === 0;
    ctx.fillStyle = on ? "#fff2a8" : "#6b5a2a";
    if (on) glow(ctx, "#ffe680", 10);
    ctx.beginPath();
    ctx.arc(-w / 2 + (i + 0.5) * (w / 8), -h * 0.72, w * 0.025, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
  }
  ctx.fillStyle = "#ffd94a";
  ctx.font = `${h * 0.16}px ${v.fonts.party}`;
  ctx.textAlign = "center";
  ctx.fillText("PRIZES", 0, -h * 0.5);
  ctx.restore();
}

/**
 * The Lift, drawn flat: a steel frame, the floor number and a lamp over the doors (green once it can take
 * you up), and the warm lit car inside when the doors are open. Fills (0,0)-(w,h). Used by the 2D view and,
 * as a texture on a flat card that always faces you, by the 3D view.
 */
export function paintLift(c: CanvasRenderingContext2D, w: number, h: number, o: { level: number; exit: boolean; open: boolean; font?: string }) {
  const font = o.font ?? "Impact, sans-serif";
  c.save();
  c.clearRect(0, 0, w, h);
  // the frame
  const fr = c.createLinearGradient(0, 0, w, 0);
  fr.addColorStop(0, "#1d1e20"); fr.addColorStop(0.5, "#3a3c40"); fr.addColorStop(1, "#1d1e20");
  c.fillStyle = fr;
  c.fillRect(0, 0, w, h);
  const top = h * 0.15, L = w * 0.09, R = w * 0.91, ow = R - L;
  // inside the car: warm, a little too bright
  if (o.open) {
    const g = c.createLinearGradient(0, top, 0, h);
    g.addColorStop(0, "#fff4d6"); g.addColorStop(0.55, "#e2c48a"); g.addColorStop(1, "#7a5f34");
    c.fillStyle = g;
    c.fillRect(L, top, ow, h - top);
    // the back wall's panels and handrail, the floor
    c.strokeStyle = "rgba(90,64,30,0.45)";
    c.lineWidth = w * 0.012;
    for (let i = 1; i < 3; i++) c.strokeRect(L + ow * 0.2 + (i - 1) * ow * 0.32, top + (h - top) * 0.12, ow * 0.28, (h - top) * 0.6);
    c.fillStyle = "#c9a35a";
    c.fillRect(L + ow * 0.16, top + (h - top) * 0.5, ow * 0.68, h * 0.018);
    c.fillStyle = "#4a3a22";
    c.fillRect(L, h - (h - top) * 0.1, ow, (h - top) * 0.1);
    c.fillStyle = "#0d2a16";
    c.fillRect(w * 0.3, top + (h - top) * 0.26, w * 0.4, h * 0.075);
    c.fillStyle = "#4dff88";
    c.font = `${h * 0.05}px ${font}`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText("SAFE INSIDE", w / 2, top + (h - top) * 0.32);
  }
  // the doors: brushed steel, pushed to the sides when open
  const dw = o.open ? ow * 0.13 : ow / 2;
  for (const left of [true, false]) {
    const x = left ? L : R - dw;
    const g = c.createLinearGradient(x, 0, x + dw, 0);
    g.addColorStop(0, "#6b6f74"); g.addColorStop(0.35, "#b5babe"); g.addColorStop(0.7, "#7d8186"); g.addColorStop(1, "#5a5e62");
    c.fillStyle = g;
    c.fillRect(x, top, dw, h - top);
    c.fillStyle = "rgba(0,0,0,0.25)";
    for (let i = 0; i < 6; i++) c.fillRect(x + (dw * i) / 6, top, 1, h - top);
    c.fillStyle = "#16171a";
    c.fillRect(left ? x + dw - w * 0.012 : x, top, w * 0.012, h - top);
    c.fillStyle = "#3a3d40";
    c.fillRect(x, h - (h - top) * 0.1, dw, (h - top) * 0.1);
  }
  // the header: LIFT, the floor number, the lamp
  c.fillStyle = "#0c0c0d";
  c.fillRect(0, 0, w, top);
  c.fillStyle = "#140604";
  c.fillRect(w * 0.38, top * 0.12, w * 0.24, top * 0.76);
  c.fillStyle = "#ff5a3a";
  c.shadowColor = "#ff5a3a";
  c.shadowBlur = w * 0.04;
  c.font = `${top * 0.7}px ${font}`;
  c.textAlign = "center";
  c.textBaseline = "middle";
  c.fillText(String(o.level), w / 2, top * 0.54);
  c.shadowBlur = 0;
  c.fillStyle = "#9a9a9a";
  c.font = `${top * 0.36}px ${font}`;
  c.fillText("LIFT", w * 0.2, top * 0.54);
  const lamp = o.exit ? "#4dff88" : "#ff4030";
  c.fillStyle = lamp;
  c.shadowColor = lamp;
  c.shadowBlur = w * 0.05;
  c.beginPath();
  c.arc(w * 0.8, top * 0.5, top * 0.2, 0, Math.PI * 2);
  c.fill();
  c.shadowBlur = 0;
  // once it can take you up, the whole frame glows green
  if (o.exit) {
    c.strokeStyle = "#4dff88";
    c.lineWidth = w * 0.03;
    c.strokeRect(w * 0.015, w * 0.015, w - w * 0.03, h - w * 0.03);
  }
  c.restore();
}

/** The Lift in the 2D view (no WebGL): the flat drawing, standing on the floor where it is. */
function drawLift2D(v: View, x: number, y: number, size: number, level: number, exit: boolean, open: boolean) {
  const H = size, W = H * 0.72;
  const ctx = v.ctx;
  ctx.save();
  ctx.translate(x - W / 2, y - H);
  ctx.scale(W / 256, H / 356);
  paintLift(ctx, 256, 356, { level, exit, open, font: v.fonts.display });
  ctx.restore();
}

export interface GuestLook {
  t: number; l: number; lit: number; grab: number; hunting: boolean; moving: boolean; tint: string; seed: number;
}

/** A ghost: a white sheet with eye holes, hem that flutters, drawn see-through (alpha set by the caller). */
export function drawGhost(ctx: CanvasRenderingContext2D, x: number, baseY: number, H: number, o: { t: number; hunting: boolean; seed: number; l: number }) {
  const bob = Math.sin(o.t * (o.hunting ? 5 : 2.2) + o.seed) * H * 0.03;
  const top = baseY - H * 0.92 + bob;
  const w = H * 0.3;
  ctx.save();
  ctx.translate(x, top);
  ctx.fillStyle = `rgba(232, 240, 255, ${0.55 + o.l * 0.4})`;
  ctx.shadowColor = "rgba(150, 200, 255, 0.8)";
  ctx.shadowBlur = o.hunting ? 18 : 10;
  ctx.beginPath();
  ctx.arc(0, w * 0.9, w, Math.PI, 0); // the head and shoulders
  const hem = H * 0.92 - w * 0.9;
  ctx.lineTo(w, hem);
  for (let i = 0; i < 5; i++) {
    const fx = w - ((i + 1) * 2 * w) / 5;
    const wave = Math.sin(o.t * 6 + i * 1.7 + o.seed) * H * 0.025;
    ctx.quadraticCurveTo(fx + w / 5, hem + H * 0.09 + wave, fx, hem);
  }
  ctx.closePath();
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.fillStyle = "rgba(20, 24, 40, 0.85)"; // eye holes
  for (const ex of [-w * 0.38, w * 0.38]) {
    ctx.beginPath();
    ctx.ellipse(ex, w * 0.95, w * 0.14, w * 0.2, 0, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * The Party Guest. Far too tall and thin, in a rumpled party suit, with a stretched latex balloon for a
 * head: hollow eyes with pinprick pupils that always look at you, and a smile that's much too wide.
 * It moves like stop-motion: the head snaps to a new angle and holds. No gore, just wrong.
 */
export function drawGuest(ctx: CanvasRenderingContext2D, x: number, baseY: number, H: number, o: GuestLook) {
  const { t, l, lit, grab, tint, seed } = o;
  // stop-motion: limbs update at ~8 fps (12 when hunting), which reads as "not alive"
  const fps = o.hunting ? 12 : 8;
  const tq = Math.floor(t * fps) / fps;
  const sway = Math.sin(tq * 1.3 + seed) * H * 0.01;
  const walk = o.moving ? Math.sin(tq * (o.hunting ? 7 : 3.6) + seed) : 0;
  // the head snaps to a new angle every couple of seconds and holds it
  const snapSlot = Math.floor(t / (o.hunting ? 0.9 : 2.3) + seed * 7);
  const rnd = (k: number) => {
    const v = Math.sin(snapSlot * 12.9898 + k * 78.233 + seed * 3.1) * 43758.5453;
    return v - Math.floor(v);
  };
  const tilt = (rnd(1) - 0.5) * (o.hunting ? 1.1 : 0.55) + (o.hunting ? 0.25 : 0);
  ctx.save();
  ctx.translate(x, baseY);
  if (lit > 0) ctx.translate((Math.random() - 0.5) * H * 0.025 * lit, (Math.random() - 0.5) * H * 0.012 * lit);
  if (grab > 0) ctx.scale(1 + grab * 0.25, 1 + grab * 0.25);
  const bodyA = 0.06 + 0.94 * l;
  const ink = "#0d0b10";
  const cloth = "#1c1822";

  ctx.save();
  ctx.globalAlpha *= bodyA;
  // ground shadow
  ctx.fillStyle = "rgba(0,0,0,0.4)";
  ctx.beginPath();
  ctx.ellipse(0, 0, H * 0.1, H * 0.016, 0, 0, Math.PI * 2);
  ctx.fill();

  // legs: too long, thin, knees slightly wrong
  ctx.strokeStyle = ink;
  ctx.lineCap = "round";
  ctx.lineJoin = "round";
  ctx.lineWidth = H * 0.026;
  const hipY = -H * 0.46;
  for (const sgn of [-1, 1]) {
    const step = walk * sgn;
    ctx.beginPath();
    ctx.moveTo(sgn * H * 0.03, hipY);
    ctx.lineTo(sgn * H * 0.055 - step * H * 0.02, -H * 0.24); // knee bends outward
    ctx.lineTo(sgn * H * 0.035 + step * H * 0.05, -H * 0.012);
    ctx.stroke();
    // shoe
    ctx.fillStyle = ink;
    ctx.beginPath();
    ctx.ellipse(sgn * H * 0.04 + step * H * 0.05, -H * 0.008, H * 0.028, H * 0.011, 0, 0, Math.PI * 2);
    ctx.fill();
  }

  // torso: narrow, long, sloped shoulders
  const shoulderY = -H * 0.76;
  const g = ctx.createLinearGradient(-H * 0.09, 0, H * 0.09, 0);
  g.addColorStop(0, "#0b090e");
  g.addColorStop(0.45, cloth);
  g.addColorStop(0.55, "#2b2533");
  g.addColorStop(1, "#0b090e");
  ctx.fillStyle = g;
  ctx.beginPath();
  ctx.moveTo(-H * 0.035 + sway, shoulderY - H * 0.02);
  ctx.quadraticCurveTo(-H * 0.09 + sway, shoulderY - H * 0.005, -H * 0.085 + sway, shoulderY + H * 0.05);
  ctx.lineTo(-H * 0.06, hipY + H * 0.02);
  ctx.lineTo(H * 0.06, hipY + H * 0.02);
  ctx.lineTo(H * 0.085 + sway, shoulderY + H * 0.05);
  ctx.quadraticCurveTo(H * 0.09 + sway, shoulderY - H * 0.005, H * 0.035 + sway, shoulderY - H * 0.02);
  ctx.closePath();
  ctx.fill();
  // grubby shirt + crooked bow tie
  ctx.fillStyle = "#cfc6ad";
  ctx.beginPath();
  ctx.moveTo(-H * 0.022 + sway, shoulderY - H * 0.018);
  ctx.lineTo(H * 0.022 + sway, shoulderY - H * 0.018);
  ctx.lineTo(sway * 0.6, -H * 0.6);
  ctx.closePath();
  ctx.fill();
  ctx.save();
  ctx.translate(sway, shoulderY - H * 0.006);
  ctx.rotate(0.35);
  ctx.fillStyle = tint;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-H * 0.03, -H * 0.014);
  ctx.lineTo(-H * 0.028, H * 0.016);
  ctx.closePath();
  ctx.moveTo(0, 0);
  ctx.lineTo(H * 0.03, -H * 0.016);
  ctx.lineTo(H * 0.03, H * 0.012);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  // limp party streamers hanging off the shoulders
  ctx.lineWidth = Math.max(1, H * 0.004);
  for (let i = 0; i < 3; i++) {
    const sx = (i === 2 ? 1 : -1) * H * (0.06 + (i % 2) * 0.012) + sway;
    ctx.strokeStyle = ["#8a3a4c", "#3c5f86", "#8a7a3a"][(i + Math.floor(seed)) % 3];
    ctx.beginPath();
    ctx.moveTo(sx, shoulderY + H * 0.01);
    for (let k = 1; k <= 5; k++) ctx.lineTo(sx + Math.sin(k * 1.7 + i + tq * 2) * H * 0.008, shoulderY + H * 0.01 + k * H * 0.028);
    ctx.stroke();
  }

  // arms: hang past the knees; long thin fingers. When it grabs, they come for you.
  ctx.strokeStyle = cloth;
  ctx.lineWidth = H * 0.022;
  const hands: { x: number; y: number; a: number }[] = [];
  for (const sgn of [-1, 1]) {
    const reach = Math.max(grab, o.hunting ? 0.25 : 0);
    const hx = sgn * (H * 0.1 + reach * H * 0.2) + sway - walk * sgn * H * 0.015;
    const hy = -H * 0.17 - reach * H * 0.42 + Math.sin(tq * 1.5 + sgn + seed) * H * 0.008;
    const ex = sgn * H * (0.13 + reach * 0.06) + sway;
    const ey = -H * 0.5 - reach * H * 0.18;
    ctx.beginPath();
    ctx.moveTo(sgn * H * 0.075 + sway, shoulderY + H * 0.035);
    ctx.lineTo(ex, ey); // elbow
    ctx.lineTo(hx, hy);
    ctx.stroke();
    hands.push({ x: hx, y: hy, a: Math.atan2(hy - ey, hx - ex) });
  }
  // gloved hands with four long fingers
  ctx.strokeStyle = "#e9e3d2";
  ctx.lineWidth = Math.max(1, H * 0.009);
  for (const hnd of hands) {
    ctx.fillStyle = "#e9e3d2";
    ctx.beginPath();
    ctx.ellipse(hnd.x, hnd.y, H * 0.016, H * 0.022, hnd.a - Math.PI / 2, 0, Math.PI * 2);
    ctx.fill();
    for (let f = -1.5; f <= 1.5; f++) {
      const a = hnd.a + f * 0.18 + Math.sin(tq * 3 + f + seed) * 0.08 * (grab + 0.3);
      const len = H * (0.06 + (f === -0.5 || f === 0.5 ? 0.012 : 0));
      ctx.beginPath();
      ctx.moveTo(hnd.x, hnd.y);
      ctx.quadraticCurveTo(hnd.x + Math.cos(a) * len * 0.6, hnd.y + Math.sin(a) * len * 0.6 + H * 0.004, hnd.x + Math.cos(a + 0.25) * len, hnd.y + Math.sin(a + 0.25) * len);
      ctx.stroke();
    }
  }
  // a half-deflated balloon trailing from one hand
  const bx = hands[1].x + H * 0.08 + Math.sin(t * 0.9 + seed) * H * 0.02;
  const by = hands[1].y - H * 0.42 + Math.sin(t * 1.2 + seed) * H * 0.015;
  ctx.strokeStyle = "rgba(220,220,220,0.55)";
  ctx.lineWidth = Math.max(1, H * 0.003);
  ctx.beginPath();
  ctx.moveTo(hands[1].x, hands[1].y);
  ctx.bezierCurveTo(hands[1].x + H * 0.06, hands[1].y - H * 0.12, bx - H * 0.04, by + H * 0.2, bx, by + H * 0.055);
  ctx.stroke();
  ctx.fillStyle = tint;
  ctx.globalAlpha *= 0.9;
  ctx.beginPath();
  ctx.moveTo(bx, by + H * 0.055);
  ctx.bezierCurveTo(bx - H * 0.06, by + H * 0.02, bx - H * 0.045, by - H * 0.06, bx + H * 0.005, by - H * 0.05);
  ctx.bezierCurveTo(bx + H * 0.05, by - H * 0.045, bx + H * 0.04, by + H * 0.03, bx, by + H * 0.055);
  ctx.fill();
  ctx.restore();

  // ---- head: stretched latex balloon, pinched at the neck
  const breathe = 1 + Math.sin(t * 1.1 + seed) * 0.025;
  const r = H * 0.1 * (1 + lit * 0.6) * breathe;
  const hx = sway * 1.4;
  const hy = shoulderY - H * 0.05 - r * 1.15;
  ctx.save();
  ctx.translate(hx, hy + r * 1.15);
  ctx.rotate(tilt);
  ctx.translate(0, -r * 1.15);
  ctx.save();
  ctx.globalAlpha *= bodyA;
  // neck: the balloon's knot and a twist of rubber
  ctx.fillStyle = "#a39a78";
  ctx.beginPath();
  ctx.moveTo(-r * 0.12, r * 1.15);
  ctx.quadraticCurveTo(0, r * 1.0, r * 0.12, r * 1.15);
  ctx.lineTo(r * 0.07, r * 1.45);
  ctx.lineTo(-r * 0.07, r * 1.45);
  ctx.closePath();
  ctx.fill();
  // the balloon: taller than wide, narrowing to the knot, waxy pale yellow
  const hg = ctx.createRadialGradient(-r * 0.35, -r * 0.45, r * 0.05, 0, 0, r * 1.25);
  const red = Math.floor(lit * 70);
  hg.addColorStop(0, "#fffbea");
  hg.addColorStop(0.45, `rgb(236,${222 - red},${170 - red})`);
  hg.addColorStop(0.85, "#a99d6d");
  hg.addColorStop(1, "#6f6648");
  ctx.fillStyle = hg;
  ctx.beginPath();
  ctx.moveTo(0, -r * 1.1);
  ctx.bezierCurveTo(r * 0.98, -r * 1.12, r * 1.08, r * 0.35, r * 0.12, r * 1.12);
  ctx.lineTo(-r * 0.12, r * 1.12);
  ctx.bezierCurveTo(-r * 1.08, r * 0.35, -r * 0.98, -r * 1.12, 0, -r * 1.1);
  ctx.fill();
  // latex sheen + a few grubby marks
  ctx.fillStyle = "rgba(255,255,255,0.35)";
  ctx.beginPath();
  ctx.ellipse(-r * 0.42, -r * 0.55, r * 0.1, r * 0.24, -0.35, 0, Math.PI * 2);
  ctx.fill();
  ctx.fillStyle = "rgba(60,50,30,0.18)";
  for (let i = 0; i < 5; i++) {
    const a = seed * 3 + i * 2.1;
    ctx.beginPath();
    ctx.arc(Math.cos(a) * r * 0.55, Math.sin(a * 1.3) * r * 0.6, r * (0.04 + (i % 3) * 0.02), 0, Math.PI * 2);
    ctx.fill();
  }
  // crooked, crushed party hat
  ctx.save();
  ctx.translate(-r * 0.25, -r * 0.95);
  ctx.rotate(-0.55);
  const hatH = r * 0.85;
  ctx.beginPath();
  ctx.moveTo(-r * 0.32, 0);
  ctx.lineTo(r * 0.32, 0);
  ctx.lineTo(r * 0.12, -hatH * 0.75);
  ctx.lineTo(r * 0.24, -hatH);
  ctx.lineTo(-r * 0.02, -hatH * 0.7);
  ctx.closePath();
  ctx.save();
  ctx.clip();
  for (let i = -3; i < 6; i++) {
    ctx.fillStyle = i % 2 ? tint : "#d8d0b8";
    ctx.fillRect(-r, -i * hatH * 0.2 - hatH * 0.2, r * 2, hatH * 0.1);
    ctx.fillStyle = i % 2 ? "#d8d0b8" : tint;
    ctx.fillRect(-r, -i * hatH * 0.2 - hatH * 0.1, r * 2, hatH * 0.1);
  }
  ctx.restore();
  ctx.restore();
  ctx.restore();

  // face: hollow eyes with pinprick pupils, and the smile
  const wide = o.hunting ? 0.82 : 0.68;
  const eyeH = o.hunting ? 0.17 : 0.21;
  const face = (glowing: boolean) => {
    // hollow eye sockets
    for (const sgn of [-1, 1]) {
      ctx.fillStyle = glowing ? "rgba(0,0,0,0)" : "#0a0806";
      ctx.beginPath();
      ctx.ellipse(sgn * r * 0.34, -r * 0.2, r * 0.13, r * eyeH, sgn * 0.12, 0, Math.PI * 2);
      ctx.fill();
      // pinprick pupils: always on you
      ctx.fillStyle = glowing ? "#fffdf0" : "#f3eedc";
      ctx.beginPath();
      ctx.arc(sgn * r * 0.33, -r * 0.18, r * (glowing ? 0.035 : 0.028), 0, Math.PI * 2);
      ctx.fill();
    }
    // the smile: a thin crescent running almost ear to ear, full of small even teeth
    const y0 = r * 0.22;
    ctx.fillStyle = glowing ? "rgba(0,0,0,0)" : "#0a0806";
    ctx.beginPath();
    ctx.moveTo(-r * wide, y0 - r * 0.12);
    ctx.quadraticCurveTo(0, y0 + r * 0.62, r * wide, y0 - r * 0.12);
    ctx.quadraticCurveTo(0, y0 + r * 0.3, -r * wide, y0 - r * 0.12);
    ctx.fill();
    ctx.fillStyle = glowing ? "#fffdf0" : "#ece5cc";
    const n = o.hunting ? 13 : 11;
    for (let i = 1; i < n; i++) {
      const u = i / n;
      const xx = -r * wide + u * 2 * r * wide;
      const top = y0 - r * 0.12 + (1 - (2 * u - 1) ** 2) * r * 0.21;
      const bot = y0 - r * 0.12 + (1 - (2 * u - 1) ** 2) * r * 0.36;
      const tw = r * 0.05;
      ctx.fillRect(xx - tw / 2, top, tw * 0.8, (bot - top) * 0.92);
    }
    // creases at the corners of the smile
    if (!glowing) {
      ctx.strokeStyle = "rgba(40,30,15,0.5)";
      ctx.lineWidth = r * 0.025;
      for (const sgn of [-1, 1]) {
        ctx.beginPath();
        ctx.moveTo(sgn * r * wide, y0 - r * 0.12);
        ctx.quadraticCurveTo(sgn * r * (wide + 0.08), y0 - r * 0.22, sgn * r * (wide + 0.02), y0 - r * 0.34);
        ctx.stroke();
      }
    }
  };
  ctx.save();
  ctx.globalAlpha *= bodyA;
  face(false);
  ctx.restore();
  if (l < 0.6) {
    // in the dark you only see the pinprick eyes and the teeth
    ctx.save();
    ctx.globalAlpha *= (0.6 - l) * 1.6 * (0.8 + 0.2 * Math.sin(t * 11 + seed));
    glow(ctx, "#ffffff", r * 0.5);
    face(true);
    ctx.restore();
  }
  ctx.restore();
  ctx.restore();
}

/** The party popper art (Twemoji, CC-BY 4.0), loaded once for the canvas. */
let popperImg: HTMLImageElement | null = null;
function drawPopperProp(ctx: CanvasRenderingContext2D, x: number, y: number, S: number, t: number) {
  if (!popperImg && typeof Image !== "undefined") {
    popperImg = new Image();
    popperImg.src = "/art/popper.svg";
  }
  if (!popperImg || !popperImg.complete || !popperImg.naturalWidth) return;
  const sz = S * 1.4;
  ctx.save();
  ctx.translate(x, y - sz * 0.5 + Math.sin(t * 2) * S * 0.05);
  ctx.rotate(Math.sin(t * 1.3) * 0.08);
  ctx.shadowColor = "rgba(255,79,163,0.7)";
  ctx.shadowBlur = S * 0.3;
  ctx.drawImage(popperImg, -sz / 2, -sz / 2, sz, sz);
  ctx.restore();
}

function drawTeammate(v: View, x: number, y: number, s: number, name: string, color: string, d: number, down: boolean, t: number) {
  const ctx = v.ctx;
  ctx.save();
  const top = y - Math.max(s, 40);
  ctx.translate(x, top + Math.sin(t * 3) * 4);
  glow(ctx, color, 16);
  ctx.fillStyle = down ? "#ff4fa3" : color;
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.lineTo(-9, -14);
  ctx.lineTo(0, -28);
  ctx.lineTo(9, -14);
  ctx.closePath();
  ctx.fill();
  ctx.restore();
  label(v, x, top - 34, down ? `${name} · AT THE PARTY · ${Math.round(d)}m` : `${name} · ${Math.round(d)}m`, down ? "#ff9fd0" : color, 16);
}

// ---------------------------------------------------------------- frame

export function drawWorld(v: View) {
  // `ctx` is swapped for a scratch layer while something is drawn with depth occlusion
  let ctx = v.ctx;
  const { s, t } = v;
  ctx.clearRect(0, 0, v.w, v.h);
  type D = { d: number; draw: () => void; box?: Box };
  const list: D[] = [];
  const depth = occlusion.on && v.xr && v.depth && performance.now() - v.depth.at < 400 ? v.depth : null;
  // a screen box around something standing at p (ground point), for the depth test
  const boxOf = (p: { x: number; y: number; size: number; z?: number }, min: number, wide = 0.6): Box | undefined => {
    if (!depth || p.z === undefined) return undefined;
    const S = Math.max(p.size, min);
    return { x0: p.x - S * wide, x1: p.x + S * wide, y0: p.y - S * 1.15, y1: p.y + S * 0.12, z: p.z };
  };

  const fade = (d: number) => 1 - smooth(VIEW_DIST * 0.7, VIEW_DIST, d);

  // (with the 3D layer on, coins, batteries, tickets, doors, booths, the exit, poppers and guests are all drawn
  // there: skip them here entirely, not just their drawing)
  for (const it of v.three ? [] : s.items) {
    // a crystal only shows itself while your flashlight is off
    if (it.kind === "crystal" && v.flashOn) continue;
    const big = it.kind === "bigcoin";
    const h = it.kind === "ticket" ? 0.9 : it.kind === "battery" ? 0.55 : big ? 0.6 : 0.42;
    const p = project(v, it, h);
    const range = it.kind === "ticket" ? 80 : it.kind === "battery" ? 32 : 22;
    if (!p.visible || p.d > range) continue;
    const l = it.kind === "ticket" ? 1 : lightAt(v, p.rel, p.d);
    list.push({
      d: p.d,
      box: it.kind === "ticket" ? undefined : boxOf(p, 24, 0.8),
      draw: () => {
        ctx.save();
        ctx.globalAlpha = it.kind === "ticket" ? 1 : fade(p.d) * smooth(range, range * 0.75, p.d);
        if (v.three) {
          // the 3D layer draws it
        } else if (it.kind === "ticket") {
          // pillar of light so you can find it across the park
          const g = ctx.createLinearGradient(0, 0, 0, p.y);
          g.addColorStop(0, "rgba(255,215,80,0)");
          g.addColorStop(1, "rgba(255,215,80,0.4)");
          ctx.fillStyle = g;
          const bw = Math.max(6, p.size * 0.5);
          ctx.fillRect(p.x - bw / 2, 0, bw, p.y);
          drawTicket(ctx, p.x, p.y, Math.max(p.size, 26), t);
        } else if (it.kind === "piece" || it.kind === "crystal") {
          ctx.globalAlpha *= it.kind === "crystal" ? 0.6 + 0.4 * Math.sin(t * 3) : 1;
          drawTicket(ctx, p.x, p.y, Math.max(p.size * 0.7, 16), t);
        } else if (it.kind === "battery") drawBattery(ctx, p.x, p.y, Math.max(p.size, 12), t, l);
        else drawCoin(ctx, p.x, p.y, Math.max(p.size, 9), t, l, big);
        ctx.restore();
      },
    });
  }

  for (const r of v.three ? [] : s.rooms) {
    const p = project(v, r, 2.2);
    if (!p.visible || p.d > 90) continue;
    list.push({ d: p.d, box: boxOf(p, 34, 0.7), draw: () => drawDoor(v, p.x, p.y, Math.max(p.size, 34), r.unlocked, r.name, r.cost, p.d, r.unlocked ? 1 : lightAt(v, p.rel, p.d) + 0.25) });
  }
  for (const b of v.three ? [] : s.booths) {
    const p = project(v, b, 2.4);
    if (!p.visible || p.d > 90) continue;
    list.push({ d: p.d, box: boxOf(p, 36, 0.8), draw: () => drawBooth(v, p.x, p.y, Math.max(p.size, 36), t, p.d, lightAt(v, p.rel, p.d) + 0.3) });
  }
  // the Lift, always there (home): flat, like everything in this view
  if (s.lift && s.phase !== "mapping" && !v.three) {
    const p = project(v, s.lift, 2.8);
    if (p.visible) list.push({ d: p.d, draw: () => drawLift2D(v, p.x, p.y, Math.max(p.size, 46), s.level, !!s.exit, s.phase !== "lift") });
  }
  for (const dcy of v.three ? [] : s.decoys) {
    const p = project(v, dcy, 0.6);
    if (!p.visible) continue;
    list.push({
      d: p.d,
      draw: () => {
        if (v.three) return;
        ctx.save();
        drawPopperProp(ctx, p.x, p.y, Math.max(p.size, 18), t);
        for (let i = 0; i < 8; i++) {
          const a = t * 3 + i;
          ctx.fillStyle = ["#ff4fa3", "#3fd0ff", "#ffd23f", "#7dffa8"][i % 4];
          ctx.fillRect(p.x + Math.cos(a) * p.size * 0.6, p.y - p.size + Math.sin(a * 1.3) * p.size * 0.6, 5, 5);
        }
        ctx.restore();
      },
    });
  }
  for (const pl of Object.values(s.players)) {
    if (pl.id === v.myId) continue;
    const at = glide(pl.id, pl, v.dt);
    const p = project(v, at, 1.7);
    if (!p.visible) continue;
    list.push({ d: p.d, box: boxOf(p, 30, 0.5), draw: () => drawTeammate(v, p.x, p.y, p.size, pl.name, pl.color, p.d, pl.down, t) });
  }

  // Guests — only exist in the dark.
  if (s.phase === "dark") {
    for (const m of s.monsters) {
      if (m.state === "popped" || m.state === "away") continue;
      const at = glide(m.id, m, v.dt); // (the 3D layer uses these smoothed positions too)
      if (v.three) continue;
      const p = project(v, at, 2.5);
      if (!p.visible || p.d > 40) continue;
      const l = lightAt(v, p.rel, p.d);
      const close = p.d < 3 || m.grab > 0; // never hide what's about to grab you
      list.push({
        d: p.d,
        box: close ? undefined : boxOf(p, 40, 0.45),
        draw: () => {
          if (v.three) return;
          ctx.save();
          if (m.kind === "ghost") {
            // only in the beam (or a faint shiver up close): the rest of the time it's not there
            const ga = ghostAlpha(v.dark, v.flashOn, p.rel, p.d, 24 * Math.max(scaleOf(s.settings.radius), 0.5)) * fade(p.d);
            if (ga > 0.01) {
              ctx.globalAlpha = ga;
              drawGhost(ctx, p.x, p.y, p.size, { t, hunting: m.state === "hunt", seed: m.id.charCodeAt(1), l });
            }
            ctx.restore();
            return;
          }
          ctx.globalAlpha = fade(p.d);
          drawGuest(ctx, p.x, p.y, p.size, {
            t, l: Math.max(l, m.state === "lit" ? 0.9 : 0), lit: m.lit / POP_TIME, grab: m.grab / GRAB_TIME,
            hunting: m.state === "hunt", moving: m.state !== "lit", tint: m.tint, seed: m.id.charCodeAt(1),
          });
          ctx.restore();
        },
      });
    }
  }

  // during the 3D jumpscare nothing else should be on screen
  if (!(v.three && v.jump && t - v.jump.at < 1.5))
    for (const x of list.sort((a, b) => b.d - a.d)) {
      if (depth && x.box && depthHides(depth, x.box, v.w, v.h) > 0) {
        const main = ctx;
        drawOccluded(main, depth, x.box, v.w, v.h, v.dpr ?? 1, (L) => {
          ctx = L;
          v.ctx = L;
          x.draw();
        });
        ctx = main;
        v.ctx = main;
      } else x.draw();
    }

  if (s.phase === "dark") drawThreatEdges(v);
  drawParticles(v);
  if (!v.noRadar) drawRadar(v);
  if (v.jump && !v.three) drawJump(v);
}

function drawThreatEdges(v: View) {
  const { ctx, s, t } = v;
  for (const m of s.monsters) {
    if (m.state === "popped" || m.state === "away") continue;
    const d = dist(v.me, m);
    const warn = 20 * Math.max(scaleOf(s.settings.radius), 0.45);
    if (d > warn) continue;
    const rel = angleDiff(v.heading, bearing(v.me, m));
    if (Math.abs(rel) < (v.hfov || HFOV) / 2 - 4) continue;
    const side = rel > 0 ? 1 : -1;
    const x = side > 0 ? v.w - 26 : 26;
    const y = v.h * 0.45;
    const a = Math.max(0.35, 1 - d / warn) * (0.6 + 0.4 * Math.sin(t * 10));
    ctx.save();
    ctx.globalAlpha = a;
    glow(ctx, "#ff2f8a", 20);
    ctx.fillStyle = "#ff3d8f";
    ctx.beginPath();
    ctx.moveTo(x + side * 14, y);
    ctx.lineTo(x - side * 6, y - 22);
    ctx.lineTo(x - side * 6, y + 22);
    ctx.closePath();
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.font = `18px ${v.fonts.hud}`;
    ctx.textAlign = side > 0 ? "right" : "left";
    ctx.fillText(Math.abs(rel) > 110 ? "BEHIND YOU" : side > 0 ? "RIGHT" : "LEFT", x - side * 12, y + 44);
    ctx.fillText(`${Math.round(d)}m`, x - side * 12, y + 62);
    ctx.restore();
  }
}

function drawParticles(v: View) {
  const ctx = v.ctx;
  for (let i = v.particles.length - 1; i >= 0; i--) {
    const p = v.particles[i];
    p.life -= 1 / 60;
    if (p.life <= 0) {
      v.particles.splice(i, 1);
      continue;
    }
    p.x += p.vx;
    p.y += p.vy;
    p.rot += p.vr;
    if (p.kind === "confetti") {
      p.vy += 0.12;
      p.vx *= 0.99;
    } else if (p.kind === "spark") p.vy += 0.05;
    else p.vy *= 0.96;
    ctx.save();
    ctx.globalAlpha = Math.min(1, p.life / (p.max * 0.4));
    ctx.translate(p.x, p.y);
    if (p.kind === "text") {
      ctx.font = `${p.size}px ${v.fonts.hud}`;
      ctx.textAlign = "center";
      glow(ctx, p.color, 10);
      ctx.fillStyle = p.color;
      ctx.fillText(p.text ?? "", 0, 0);
    } else {
      ctx.rotate(p.rot);
      ctx.fillStyle = p.color;
      ctx.fillRect(-p.size / 2, -p.size / 4, p.size, p.size / 2);
    }
    ctx.restore();
  }
}

export function burstConfetti(particles: Particle[], x: number, y: number, n = 80, spread = 9) {
  const colors = ["#ff4fa3", "#3fd0ff", "#ffd23f", "#7dffa8", "#c39bff", "#ffffff"];
  if (perf.low) n = Math.ceil(n / 3);
  for (let i = 0; i < n; i++) {
    const a = Math.random() * Math.PI * 2;
    const sp = Math.random() * spread;
    particles.push({
      x, y, vx: Math.cos(a) * sp, vy: Math.sin(a) * sp - spread * 0.4, life: 1.6 + Math.random(), max: 2.6,
      color: colors[i % colors.length], size: 6 + Math.random() * 7, rot: Math.random() * 6, vr: (Math.random() - 0.5) * 0.4, kind: "confetti",
    });
  }
}

export function floatText(particles: Particle[], x: number, y: number, text: string, color: string, size = 26) {
  x = Math.max(70, Math.min(x, (typeof innerWidth === "number" ? innerWidth : 400) - 70));
  particles.push({ x, y, vx: 0, vy: -2.2, life: 1.3, max: 1.3, color, size, rot: 0, vr: 0, kind: "text", text });
}

// ---------------------------------------------------------------- radar

/** Motion tracker. With `o`, it draws into the staff pager's amber screen instead of the camera view. */
export function drawRadar(v: View, o?: { ctx: CanvasRenderingContext2D; cx: number; cy: number; R: number; alarm: boolean; scr?: string }) {
  const { s, t } = v;
  const ctx = o?.ctx ?? v.ctx;
  const R = o?.R ?? 64;
  const cx = o ? o.cx : 16 + R;
  const cy = o ? o.cy : v.h - v.bottomInset - 20 - R;
  const P = o
    ? {
        // in the screen colour of this level's device; red when something is close
        bg: o.alarm ? "rgba(90,14,4,0.35)" : `rgba(${o.scr ?? "255,181,71"},0.07)`, ring: o.alarm ? "rgba(255,90,42,0.6)" : `rgba(${o.scr ?? "255,181,71"},0.55)`,
        grid: o.alarm ? "rgba(255,90,42,0.22)" : `rgba(${o.scr ?? "255,181,71"},0.2)`, sweep: o.alarm ? "255,90,42" : o.scr ?? "255,181,71",
        crumb: s.phase === "mapping" ? "rgba(255,236,190,0.6)" : `rgba(${o.scr ?? "255,181,71"},0.18)`, me: "#fff0d0", guest: "#ff3a1a",
      }
    : {
        bg: "rgba(10,14,8,0.72)", ring: "rgba(190,220,150,0.5)", grid: "rgba(190,220,150,0.18)", sweep: "160,255,120",
        crumb: s.phase === "mapping" ? "rgba(127,216,255,0.55)" : "rgba(190,220,150,0.16)", me: "#f2e9c9", guest: "#ff3d8f",
      };
  const range = Math.round((v.radarBoost ? 60 : 30) * Math.max(scaleOf(s.settings.radius), 0.4));
  const sweep = (t * 180) % 360; // degrees, screen-relative (0 = up)
  ctx.save();
  ctx.translate(cx, cy);
  ctx.fillStyle = P.bg;
  ctx.strokeStyle = P.ring;
  ctx.lineWidth = 1.5;
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.fill();
  ctx.stroke();
  ctx.strokeStyle = P.grid;
  for (const k of [0.33, 0.66]) {
    ctx.beginPath();
    ctx.arc(0, 0, R * k, 0, Math.PI * 2);
    ctx.stroke();
  }
  ctx.beginPath();
  ctx.moveTo(-R, 0); ctx.lineTo(R, 0); ctx.moveTo(0, -R); ctx.lineTo(0, R);
  ctx.stroke();
  // sweep wedge
  ctx.save();
  ctx.beginPath();
  ctx.arc(0, 0, R, 0, Math.PI * 2);
  ctx.clip();
  const sr = ((sweep - 90) * Math.PI) / 180;
  const grad = ctx.createConicGradient ? ctx.createConicGradient(sr - 0.9, 0, 0) : null;
  if (grad) {
    grad.addColorStop(0, `rgba(${P.sweep},0)`);
    grad.addColorStop(0.14, `rgba(${P.sweep},0.3)`);
    grad.addColorStop(0.145, `rgba(${P.sweep},0)`);
    ctx.fillStyle = grad;
    ctx.fillRect(-R, -R, R * 2, R * 2);
  }
  // play-area boundary
  const ox = 0 - v.me.x, oy = 0 - v.me.y;
  const toScreen = (wx: number, wy: number) => {
    const dx = wx - v.me.x, dy = wy - v.me.y;
    // rotate the world by +heading so whatever you face ends up straight up on the radar
    const a = (v.heading * Math.PI) / 180;
    const rx = dx * Math.cos(a) - dy * Math.sin(a);
    const ry = dx * Math.sin(a) + dy * Math.cos(a);
    return { x: (rx / range) * R, y: (-ry / range) * R };
  };
  void ox; void oy;
  if (s.crumbs.length) {
    // the mapped walkable area
    ctx.fillStyle = P.crumb;
    for (const cr of s.crumbs) {
      const q = toScreen(cr[0], cr[1]);
      if (q.x * q.x + q.y * q.y < R * R) ctx.fillRect(q.x - 1.5, q.y - 1.5, 3, 3);
    }
  } else {
    const c = toScreen(0, 0);
    ctx.strokeStyle = "rgba(255,90,90,0.55)";
    ctx.setLineDash([4, 4]);
    ctx.beginPath();
    ctx.arc(c.x, c.y, (s.settings.radius / range) * R, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);
  }

  const dot = (wx: number, wy: number, color: string, size: number, shape: "dot" | "sq" | "tri" = "dot", alpha = 1) => {
    const p = toScreen(wx, wy);
    const len = Math.hypot(p.x, p.y);
    if (len > R - 3) {
      if (shape === "dot" && size < 4) return;
      p.x *= (R - 4) / len;
      p.y *= (R - 4) / len;
    }
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    if (shape === "sq") ctx.rect(p.x - size, p.y - size, size * 2, size * 2);
    else if (shape === "tri") {
      ctx.moveTo(p.x, p.y - size * 1.3);
      ctx.lineTo(p.x - size, p.y + size);
      ctx.lineTo(p.x + size, p.y + size);
    } else ctx.arc(p.x, p.y, size, 0, Math.PI * 2);
    ctx.fill();
    ctx.globalAlpha = 1;
  };

  for (const it of s.items) {
    const d = dist(v.me, it);
    // pieces and crystals aren't on the tracker: you find them by the hum and in the dark
    if (it.kind === "piece" || it.kind === "crystal") continue;
    if (it.kind === "ticket") dot(it.x, it.y, "#ffd54a", 4 + Math.sin(t * 6), "dot");
    else if (it.kind === "battery" && d < range) dot(it.x, it.y, "#5dff9b", 2.5);
    else if (d < range / 2) dot(it.x, it.y, "#f5c518", 2);
  }
  for (const r of s.rooms) dot(r.x, r.y, r.unlocked ? "#ffcf6e" : "#a89a72", 3.5, "sq");
  for (const b of s.booths) if (!b.used) dot(b.x, b.y, b.kind === "pay" ? "#ffb347" : "#ff6b81", 3.5, "sq");
  // the Lift, always: home
  if (s.lift && s.phase !== "mapping") {
    // a little Lift: frame, two doors, an up arrow; pinned to the edge when it's out of range; green and
    // pulsing once it can take you up
    const p = toScreen(s.lift.x, s.lift.y);
    const len = Math.hypot(p.x, p.y);
    if (len > R - 9) { p.x *= (R - 9) / len; p.y *= (R - 9) / len; }
    const col = s.exit ? "#4dff88" : o ? `rgb(${o.scr ?? "255,181,71"})` : "#d8d8d8";
    const k = s.exit ? 1.15 + Math.sin(t * 5) * 0.15 : 1;
    const bw = 6 * k, bh = 8 * k;
    ctx.fillStyle = "rgba(0,0,0,0.75)";
    ctx.fillRect(p.x - bw - 1.5, p.y - bh - 1.5, bw * 2 + 3, bh * 2 + 3);
    ctx.strokeStyle = col;
    ctx.fillStyle = col;
    ctx.lineWidth = 1.4;
    ctx.strokeRect(p.x - bw, p.y - bh, bw * 2, bh * 2);
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - bh * 0.35);
    ctx.lineTo(p.x, p.y + bh);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(p.x, p.y - bh * 0.95);
    ctx.lineTo(p.x - bw * 0.5, p.y - bh * 0.45);
    ctx.lineTo(p.x + bw * 0.5, p.y - bh * 0.45);
    ctx.fill();
  }
  for (const pl of Object.values(s.players)) if (pl.id !== v.myId) dot(pl.x, pl.y, pl.down ? "#ff4fa3" : pl.color, 4, "tri");
  if (s.phase === "dark") {
    for (const m of s.monsters) {
      if (m.state === "popped" || m.state === "away") continue;
      const d = dist(v.me, m);
      if (!v.radarBoost && d > range * 0.87) continue;
      // blips appear as the sweep passes and then fade
      const rel = (angleDiff(v.heading, bearing(v.me, m)) + 360) % 360;
      const since = ((sweep - rel + 360) % 360) / 360;
      dot(m.x, m.y, P.guest, o ? 5 : 4.5, "dot", Math.max(0, 1 - since * 1.3));
    }
  }
  ctx.restore();
  // me
  ctx.fillStyle = P.me;
  ctx.beginPath();
  ctx.moveTo(0, -7);
  ctx.lineTo(-5, 5);
  ctx.lineTo(5, 5);
  ctx.closePath();
  ctx.fill();
  // flashlight cone on radar
  if (v.flashOn) {
    ctx.fillStyle = "rgba(255,240,180,0.12)";
    ctx.beginPath();
    ctx.moveTo(0, 0);
    const half = (LIGHT_CONE * Math.PI) / 180;
    ctx.arc(0, 0, (15 / range) * R, -Math.PI / 2 - half, -Math.PI / 2 + half);
    ctx.fill();
  }
  if (!o) {
    ctx.fillStyle = "rgba(242,233,201,0.7)";
    ctx.font = `13px ${v.fonts.hud}`;
    ctx.textAlign = "center";
    ctx.fillText(v.radarBoost ? `RADAR+ ${range}m` : `MOTION ${range}m`, 0, R + 14);
  }
  ctx.restore();
}

function drawJump(v: View) {
  const { ctx } = v;
  const e = v.t - v.jump!.at;
  if (e > 1.6) return;
  const grow = Math.min(1, e / 0.35);
  const fadeOut = e < 0.9 ? 1 : 1 - (e - 0.9) / 0.7;
  ctx.save();
  ctx.globalAlpha = Math.max(0, fadeOut);
  ctx.fillStyle = `rgba(0,0,0,${0.6 * fadeOut})`;
  ctx.fillRect(0, 0, v.w, v.h);
  // face rushes at the camera, ending with the head filling the screen
  const H = Math.min(v.w, v.h * 0.5) * (0.9 + grow * 2.4);
  const shake = (1 - grow * 0.3) * 18;
  drawGuest(ctx, v.w / 2 + (Math.random() - 0.5) * shake, v.h * 0.46 + H * 0.84, H, {
    t: v.t, l: 1, lit: 0, grab: 0.4, hunting: true, moving: false, tint: v.jump!.tint, seed: 3,
  });
  ctx.restore();
}

// ---------------------------------------------------------------- no-camera backdrop

/** Fallback scene when there's no camera (desktop / practice): a night funfair that turns with you. */
export function drawBackdrop(ctx: CanvasRenderingContext2D, w: number, h: number, heading: number, pitch: number, t: number) {
  const pxPerDeg = w / HFOV;
  const horizon = h * 0.5 + pitch * pxPerDeg;
  const sky = ctx.createLinearGradient(0, 0, 0, horizon);
  sky.addColorStop(0, "#0d0b12");
  sky.addColorStop(1, "#3b2f22");
  ctx.fillStyle = sky;
  ctx.fillRect(0, 0, w, horizon);
  const gr = ctx.createLinearGradient(0, horizon, 0, h);
  gr.addColorStop(0, "#4a3f2a");
  gr.addColorStop(1, "#1a160f");
  ctx.fillStyle = gr;
  ctx.fillRect(0, horizon, w, h - horizon);
  const xAt = (b: number) => w / 2 + angleDiff(heading, b) * pxPerDeg;
  // ferris wheel
  for (const [b, scale] of [[40, 1], [200, 0.7]] as const) {
    const x = xAt(b);
    if (x < -w || x > w * 2) continue;
    const r = h * 0.22 * scale;
    ctx.strokeStyle = "rgba(20,16,12,0.9)";
    ctx.lineWidth = 3;
    ctx.beginPath();
    ctx.arc(x, horizon - r * 1.1, r, 0, Math.PI * 2);
    ctx.stroke();
    for (let i = 0; i < 12; i++) {
      const a = (i / 12) * Math.PI * 2 + t * 0.05;
      ctx.beginPath();
      ctx.moveTo(x, horizon - r * 1.1);
      ctx.lineTo(x + Math.cos(a) * r, horizon - r * 1.1 + Math.sin(a) * r);
      ctx.stroke();
      ctx.fillStyle = i % 3 ? "rgba(255,210,120,0.5)" : "rgba(255,90,140,0.5)";
      ctx.beginPath();
      ctx.arc(x + Math.cos(a) * r, horizon - r * 1.1 + Math.sin(a) * r, 3, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.beginPath();
    ctx.moveTo(x - r * 0.5, horizon);
    ctx.lineTo(x, horizon - r * 1.1);
    ctx.lineTo(x + r * 0.5, horizon);
    ctx.stroke();
  }
  // tents and stalls
  for (let i = 0; i < 10; i++) {
    const b = i * 36 + 10;
    const x = xAt(b);
    if (x < -200 || x > w + 200) continue;
    const s = h * (0.08 + (i % 3) * 0.03);
    ctx.fillStyle = "#16120d";
    ctx.beginPath();
    ctx.moveTo(x - s, horizon);
    ctx.lineTo(x - s, horizon - s * 0.7);
    ctx.lineTo(x, horizon - s * 1.4);
    ctx.lineTo(x + s, horizon - s * 0.7);
    ctx.lineTo(x + s, horizon);
    ctx.fill();
  }
  // floor tiles that slide as you turn
  ctx.strokeStyle = "rgba(0,0,0,0.25)";
  ctx.lineWidth = 1;
  for (let i = -20; i <= 20; i++) {
    const off = ((heading * pxPerDeg) % 60) - 60;
    ctx.beginPath();
    ctx.moveTo(w / 2 + (i * 60 - off) * 0.15, horizon);
    ctx.lineTo(w / 2 + (i * 60 - off) * 3, h);
    ctx.stroke();
  }
  for (let k = 1; k < 8; k++) {
    const y = horizon + (h - horizon) * Math.pow(k / 8, 2);
    ctx.beginPath();
    ctx.moveTo(0, y);
    ctx.lineTo(w, y);
    ctx.stroke();
  }
}
