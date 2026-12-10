// The Party Pooper: the thing that ruins the party. A 3D model built from code (no downloads),
// rigged with simple joints and animated procedurally.
//
// Design: a far-too-tall, thin figure in a faded pinstriped party suit. Its head is a stretched,
// half-deflated latex balloon with a face drawn on in black marker: hollow eyes that have run,
// tiny white pupils, and a smile that goes almost all the way round. A crushed party hat, a limp
// balloon tied to one wrist, and a paper party blower in its mouth that unrolls when it hunts you.
// It walks smoothly, but its head snaps from angle to angle and turns further than a neck should.
// No gore: just wrong.
import * as THREE from "three";

// ------------------------------------------------------------------ textures (painted once, in code)

function canvasTex(w: number, h: number, paint: (c: CanvasRenderingContext2D) => void, color = true) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  paint(c.getContext("2d")!);
  const t = new THREE.CanvasTexture(c);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

/** Seeded random so every Pooper face is the same between phones. */
function rng(seed: number) {
  let s = seed >>> 0 || 1;
  return () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
}

/** A wobbly marker stroke along a path of points. */
function marker(ctx: CanvasRenderingContext2D, pts: [number, number][], width: number, r: () => number) {
  for (let pass = 0; pass < 3; pass++) {
    ctx.lineWidth = width * (0.7 + r() * 0.5);
    ctx.beginPath();
    pts.forEach(([x, y], i) => {
      const jx = x + (r() - 0.5) * width * 0.35, jy = y + (r() - 0.5) * width * 0.35;
      if (i === 0) ctx.moveTo(jx, jy);
      else ctx.lineTo(jx, jy);
    });
    ctx.stroke();
  }
}

// Lathe UVs: u runs once round the balloon (u = 0.5 faces forward, +z), v runs bottom (knot) to top.
const FW = 1024, FH = 512;
const fu = (u: number) => u * FW;
const fv = (v: number) => (1 - v) * FH;

function faceTextures() {
  const r = rng(67);
  const EYE_V = 0.6, MOUTH_V = 0.43;
  const eyes: [number, number][] = [
    [fu(0.5 - 0.058), fv(EYE_V)],
    [fu(0.5 + 0.058), fv(EYE_V)],
  ];
  const smile = (k: number) => {
    // a crescent from u 0.355 to 0.645 that dips at the middle
    const pts: [number, number][] = [];
    for (let i = 0; i <= 24; i++) {
      const u = i / 24;
      pts.push([fu(0.355 + u * 0.29), fv(MOUTH_V) + Math.sin(u * Math.PI) * k]);
    }
    return pts;
  };
  const map = canvasTex(FW, FH, (c) => {
    // waxy latex: pale, yellowed, darker toward the knot, grubby
    const g = c.createLinearGradient(0, 0, 0, FH);
    g.addColorStop(0, "#efe5bf");
    g.addColorStop(0.55, "#eadcae");
    g.addColorStop(1, "#b8a777");
    c.fillStyle = g;
    c.fillRect(0, 0, FW, FH);
    for (let i = 0; i < 140; i++) {
      c.fillStyle = `rgba(${80 + r() * 40},${60 + r() * 30},${30},${0.03 + r() * 0.06})`;
      c.beginPath();
      c.ellipse(r() * FW, r() * FH, 4 + r() * 30, 3 + r() * 18, r() * 3, 0, Math.PI * 2);
      c.fill();
    }
    // stretch marks round the top where it was blown up too far
    c.strokeStyle = "rgba(255,255,255,0.18)";
    c.lineWidth = 2;
    for (let i = 0; i < 60; i++) {
      const x = r() * FW, y = r() * FH * 0.25;
      c.beginPath();
      c.moveTo(x, y);
      c.lineTo(x + (r() - 0.5) * 10, y + 10 + r() * 30);
      c.stroke();
    }
    c.lineCap = "round";
    c.lineJoin = "round";
    c.strokeStyle = "#0b0907";
    c.fillStyle = "#0b0907";
    // hollow eyes, scribbled in, with ink that has run down
    for (const [x, y] of eyes) {
      c.beginPath();
      c.ellipse(x, y, 25, 44, 0, 0, Math.PI * 2);
      c.fill();
      for (let k = 0; k < 4; k++) {
        c.beginPath();
        c.ellipse(x + (r() - 0.5) * 4, y + (r() - 0.5) * 6, 26 + r() * 3, 45 + r() * 4, (r() - 0.5) * 0.1, 0, Math.PI * 2);
        c.lineWidth = 3;
        c.stroke();
      }
      for (let k = 0; k < 2; k++) {
        const dx = x + (r() - 0.5) * 30;
        c.lineWidth = 3 + r() * 3;
        c.beginPath();
        c.moveTo(dx, y + 30);
        c.lineTo(dx + (r() - 0.5) * 4, y + 60 + r() * 70);
        c.stroke();
        c.beginPath();
        c.arc(dx, y + 64 + r() * 70, 3.5, 0, Math.PI * 2);
        c.fill();
      }
    }
    // the smile: filled crescent, scribbled outline, tiny even teeth
    const top = smile(46), bot = smile(110);
    c.beginPath();
    top.forEach(([x, y], i) => (i ? c.lineTo(x, y) : c.moveTo(x, y)));
    [...bot].reverse().forEach(([x, y]) => c.lineTo(x, y));
    c.closePath();
    c.fill();
    marker(c, top, 6, r);
    marker(c, bot, 6, r);
    c.fillStyle = "#e9e2c9";
    for (let i = 2; i < 23; i++) {
      const [x, y] = top[i];
      const h = (bot[i][1] - y) * 0.42;
      c.fillRect(x - 6, y + 4, 11, h);
    }
    // creases at the corners, pushed up by the grin
    c.strokeStyle = "#0b0907";
    for (const side of [0, 24]) {
      const [x, y] = top[side];
      const dir = side ? 1 : -1;
      marker(c, [[x, y], [x + dir * 16, y - 18], [x + dir * 10, y - 42]], 4, r);
    }
    // pinprick pupils (painted lighter so they read even in the light)
    c.fillStyle = "#fffbe8";
    for (const [x, y] of eyes) {
      c.beginPath();
      c.arc(x + 2, y - 6, 6, 0, Math.PI * 2);
      c.fill();
    }
  });
  // glow map: only the pupils and teeth (these are what you see in the dark)
  const glow = canvasTex(FW, FH, (c) => {
    c.fillStyle = "#000";
    c.fillRect(0, 0, FW, FH);
    c.fillStyle = "#fff";
    for (const [x, y] of eyes) {
      c.beginPath();
      c.arc(x + 2, y - 6, 7, 0, Math.PI * 2);
      c.fill();
    }
    const top = smile(46), bot = smile(110);
    c.fillStyle = "#cfc8b0";
    for (let i = 2; i < 23; i++) {
      const [x, y] = top[i];
      c.fillRect(x - 6, y + 4, 11, (bot[i][1] - y) * 0.42);
    }
  });
  return { map, glow };
}

function stripes(a: string, b: string, n = 8, diagonal = true) {
  return canvasTex(256, 256, (c) => {
    c.fillStyle = a;
    c.fillRect(0, 0, 256, 256);
    c.fillStyle = b;
    c.save();
    if (diagonal) {
      c.translate(128, 128);
      c.rotate(-0.6);
      c.translate(-256, -256);
    }
    for (let i = 0; i < n * 2; i++) if (i % 2) c.fillRect(i * (512 / (n * 2)), 0, 512 / (n * 2), 512);
    c.restore();
    // wear
    for (let i = 0; i < 400; i++) {
      c.fillStyle = `rgba(0,0,0,${Math.random() * 0.08})`;
      c.fillRect(Math.random() * 256, Math.random() * 256, 2, 2);
    }
  });
}

function suitTex() {
  return canvasTex(256, 256, (c) => {
    c.fillStyle = "#2b2236";
    c.fillRect(0, 0, 256, 256);
    // faded pinstripes
    c.fillStyle = "rgba(190,160,210,0.16)";
    for (let x = 0; x < 256; x += 16) c.fillRect(x, 0, 2, 256);
    // fabric noise and stains
    for (let i = 0; i < 3000; i++) {
      c.fillStyle = `rgba(${Math.random() < 0.5 ? "0,0,0" : "255,255,255"},${Math.random() * 0.05})`;
      c.fillRect(Math.random() * 256, Math.random() * 256, 1.5, 1.5);
    }
    for (let i = 0; i < 6; i++) {
      c.fillStyle = `rgba(10,8,6,${0.1 + Math.random() * 0.15})`;
      c.beginPath();
      c.ellipse(Math.random() * 256, Math.random() * 256, 10 + Math.random() * 30, 6 + Math.random() * 20, Math.random() * 3, 0, Math.PI * 2);
      c.fill();
    }
  });
}

// ------------------------------------------------------------------ shared geometry + materials

export interface PooperKit {
  balloon: THREE.BufferGeometry;
  mats: {
    suit: THREE.Material;
    shirt: THREE.Material;
    glove: THREE.Material;
    shoe: THREE.Material;
    head: THREE.MeshStandardMaterial;
    knot: THREE.Material;
    string: THREE.Material;
    blower: THREE.Material;
  };
  hats: Map<string, THREE.Material>;
  ties: Map<string, THREE.Material>;
  limp: Map<string, THREE.Material>;
  /** Shapes shared by every Pooper (they only differ in colour): a new one costs no new geometry. */
  geos: Map<string, THREE.BufferGeometry>;
  low: boolean;
}

let kit: PooperKit | null = null;

/** Throw the shared kit away (graphics quality changed): the next Pooper builds a new one. */
export function resetPooperKit() {
  if (!kit) return;
  for (const g of kit.geos.values()) g.dispose();
  kit.balloon.dispose();
  for (const m of Object.values(kit.mats)) m.dispose();
  for (const map of [kit.hats, kit.ties, kit.limp]) for (const m of map.values()) m.dispose();
  kit = null;
}

function shared(K: PooperKit, key: string, make: () => THREE.BufferGeometry) {
  let g = K.geos.get(key);
  if (!g) K.geos.set(key, (g = make()));
  return g;
}

function balloonGeometry(segments: number) {
  // profile from the knot (y = 0) to the crown (y ≈ 0.56)
  const prof = [
    [0.001, 0], [0.024, 0.008], [0.03, 0.035], [0.017, 0.06], [0.05, 0.085], [0.115, 0.14], [0.168, 0.215],
    [0.196, 0.31], [0.198, 0.39], [0.178, 0.465], [0.13, 0.525], [0.06, 0.556], [0.001, 0.562],
  ].map(([x, y]) => new THREE.Vector2(x, y));
  const curve = new THREE.SplineCurve(prof);
  const geo = new THREE.LatheGeometry(curve.getSpacedPoints(44), segments, Math.PI, Math.PI * 2);
  // half-deflated: the crown sags and puckers, the sides ripple
  const pos = geo.attributes.position as THREE.BufferAttribute;
  const v = new THREE.Vector3();
  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i);
    const ang = Math.atan2(v.x, v.z);
    const up = THREE.MathUtils.smoothstep(v.y, 0.36, 0.56);
    const back = 0.5 - 0.5 * Math.cos(ang); // 0 at the face, 1 at the back
    const k = 1 - up * (0.06 + 0.1 * back) * (0.6 + 0.4 * Math.sin(ang * 5 + v.y * 30)) - 0.012 * Math.sin(ang * 9) * THREE.MathUtils.smoothstep(v.y, 0.1, 0.3);
    v.x *= k;
    v.z *= k * 0.94;
    v.y -= up * back * 0.035;
    pos.setXYZ(i, v.x, v.y, v.z);
  }
  geo.computeVertexNormals();
  return geo;
}

export function pooperKit(low: boolean): PooperKit {
  if (kit && kit.low === low) return kit;
  resetPooperKit();
  const face = faceTextures();
  const head = low
    ? new THREE.MeshStandardMaterial({ map: face.map, roughness: 0.38, emissiveMap: face.glow, emissive: new THREE.Color("#fff6dc"), emissiveIntensity: 0 })
    : new THREE.MeshPhysicalMaterial({
        map: face.map, roughness: 0.34, clearcoat: 0.7, clearcoatRoughness: 0.25, sheen: 0.4, sheenColor: new THREE.Color("#fff0c0"),
        emissiveMap: face.glow, emissive: new THREE.Color("#fff6dc"), emissiveIntensity: 0,
      });
  const suitMap = suitTex();
  suitMap.wrapS = suitMap.wrapT = THREE.RepeatWrapping;
  kit = {
    balloon: balloonGeometry(low ? 28 : 44),
    mats: {
      suit: new THREE.MeshStandardMaterial({ map: suitMap, roughness: 0.92 }),
      shirt: new THREE.MeshStandardMaterial({ color: "#cdc3a5", roughness: 0.85 }),
      glove: new THREE.MeshStandardMaterial({ color: "#e9e2cf", roughness: 0.6 }),
      shoe: new THREE.MeshStandardMaterial({ color: "#0d0b0c", roughness: 0.25, metalness: 0.1 }),
      head,
      knot: new THREE.MeshStandardMaterial({ color: "#b3a376", roughness: 0.5 }),
      string: new THREE.MeshBasicMaterial({ color: "#d8d2c0" }),
      blower: new THREE.MeshStandardMaterial({ map: stripes("#e8e0c8", "#c43a6a", 6, false), roughness: 0.7, side: THREE.DoubleSide }),
    },
    hats: new Map(),
    ties: new Map(),
    limp: new Map(),
    geos: new Map(),
    low,
  };
  return kit;
}

function cached(map: Map<string, THREE.Material>, key: string, make: () => THREE.Material) {
  let m = map.get(key);
  if (!m) map.set(key, (m = make()));
  return m;
}

// ------------------------------------------------------------------ the rig

function capsule(K: PooperKit, r: number, len: number, mat: THREE.Material, seg: number) {
  const g = shared(K, `cap${r},${len},${seg}`, () => new THREE.CapsuleGeometry(r, len, 3, seg).translate(0, -len / 2, 0)); // hangs down from its joint
  const m = new THREE.Mesh(g, mat);
  m.castShadow = true;
  return m;
}

export interface PooperPose {
  t: number;
  dt: number;
  moving: boolean;
  hunting: boolean;
  lit: number; // 0..1, flashlight on it: inflates and shakes
  grab: number; // 0..1, reaching for you
  /** Angle from the body's forward to the viewer (radians, + = to its left). */
  look: number;
  /** 0..1 how much it has noticed the viewer. */
  notice: number;
  /** Keep the party blower rolled up (close-ups: it would poke the lens). */
  noBlow?: boolean;
}

export class Pooper {
  /** Place this in the world. */
  root = new THREE.Group();
  /** Everything else hangs off this (it bobs as it walks). */
  private body = new THREE.Group();
  private torso = new THREE.Group();
  private neck = new THREE.Group();
  private head = new THREE.Group();
  private balloon: THREE.Mesh;
  private blower = new THREE.Group();
  private shoulders: THREE.Group[] = [];
  private elbows: THREE.Group[] = [];
  private hands: THREE.Group[] = [];
  private fingers: THREE.Group[][] = [[], []];
  private hips: THREE.Group[] = [];
  private knees: THREE.Group[] = [];
  private limp = new THREE.Group();
  private walk = 0;
  private snapAt = 0;
  private tilt = 0;
  private headYaw = 0;
  private twitch = 0;
  private seed: number;
  private meshes: THREE.Mesh[] = [];

  constructor(tint: string, seed: number, low: boolean) {
    const K = pooperKit(low);
    const M = K.mats;
    const seg = low ? 6 : 10;
    this.seed = seed;
    this.root.add(this.body);
    const add = (parent: THREE.Object3D, m: THREE.Mesh) => {
      parent.add(m);
      this.meshes.push(m);
      m.castShadow = true;
      return m;
    };

    // legs: very long, thin, slightly knock-kneed
    for (const sgn of [-1, 1]) {
      const hip = new THREE.Group();
      hip.position.set(sgn * 0.085, 1.13, 0);
      add(hip, capsule(K, 0.045, 0.56, M.suit, seg));
      const knee = new THREE.Group();
      knee.position.y = -0.58;
      add(knee, capsule(K, 0.038, 0.5, M.suit, seg));
      const shoe = new THREE.Mesh(shared(K, `shoe${seg}`, () => new THREE.CapsuleGeometry(0.045, 0.13, 3, seg)), M.shoe);
      shoe.rotation.x = Math.PI / 2;
      shoe.position.set(0, -0.52, 0.06);
      shoe.scale.set(1, 1, 0.6);
      add(knee, shoe);
      hip.add(knee);
      this.body.add(hip);
      this.hips.push(hip);
      this.knees.push(knee);
    }

    // torso: narrow, long, sloped shoulders (a squashed lathe)
    this.torso.position.y = 1.12;
    this.body.add(this.torso);
    const tp = [
      [0.12, 0], [0.135, 0.08], [0.13, 0.3], [0.15, 0.52], [0.165, 0.62], [0.12, 0.7], [0.05, 0.74], [0.001, 0.745],
    ].map(([x, y]) => new THREE.Vector2(x, y));
    const torsoGeo = shared(K, "torso", () => new THREE.LatheGeometry(new THREE.SplineCurve(tp).getPoints(20), low ? 12 : 20).scale(1, 1, 0.58));
    add(this.torso, new THREE.Mesh(torsoGeo, M.suit));
    // dingy shirt front + crooked bow tie
    const shirt = new THREE.Mesh(shared(K, "shirt", () => new THREE.ConeGeometry(0.06, 0.32, 3, 1)), M.shirt);
    shirt.rotation.z = Math.PI;
    shirt.scale.set(1, 1, 0.25);
    shirt.position.set(0, 0.55, 0.072);
    add(this.torso, shirt);
    const tieMat = cached(K.ties, tint, () => new THREE.MeshStandardMaterial({ color: tint, roughness: 0.55 }));
    const tie = new THREE.Group();
    for (const sgn of [-1, 1]) {
      const wing = new THREE.Mesh(shared(K, "wing", () => new THREE.ConeGeometry(0.035, 0.07, 4)), tieMat);
      wing.rotation.z = (sgn * Math.PI) / 2;
      wing.position.x = sgn * 0.033;
      add(tie, wing);
    }
    tie.position.set(0, 0.69, 0.07);
    tie.rotation.z = 0.35;
    this.torso.add(tie);
    // limp streamers hanging off the shoulders
    const sm = [K.mats.blower, tieMat];
    for (let i = 0; i < 3; i++) {
      const stG = shared(K, `streamer${i}`, () => {
        const g = new THREE.PlaneGeometry(0.018, 0.3, 1, 6);
        const p = g.attributes.position as THREE.BufferAttribute;
        for (let k = 0; k < p.count; k++) p.setZ(k, Math.sin(p.getY(k) * 18 + i) * 0.015);
        return g.translate(0, -0.15, 0);
      });
      const st = new THREE.Mesh(stG, sm[i % 2]);
      st.position.set((i === 2 ? 1 : -1) * (0.11 + i * 0.01), 0.66, 0.05);
      st.rotation.z = (i - 1) * 0.08;
      add(this.torso, st);
    }

    // arms: hang past the knees
    for (const sgn of [-1, 1]) {
      const sh = new THREE.Group();
      sh.position.set(sgn * 0.16, 0.66, 0);
      add(sh, capsule(K, 0.034, 0.48, M.suit, seg));
      const el = new THREE.Group();
      el.position.y = -0.5;
      add(el, capsule(K, 0.028, 0.46, M.suit, seg));
      const hand = new THREE.Group();
      hand.position.y = -0.49;
      const palm = new THREE.Mesh(shared(K, `palm${seg}`, () => new THREE.SphereGeometry(0.04, seg, seg)), M.glove);
      palm.scale.set(0.85, 1.2, 0.5);
      add(hand, palm);
      for (let f = 0; f < 4; f++) {
        const fg = new THREE.Group();
        fg.position.set((f - 1.5) * 0.017, -0.035, 0);
        fg.rotation.z = (f - 1.5) * 0.09;
        add(fg, capsule(K, 0.0075, f === 1 || f === 2 ? 0.14 : 0.115, M.glove, 5));
        hand.add(fg);
        this.fingers[sgn < 0 ? 0 : 1].push(fg);
      }
      el.add(hand);
      sh.add(el);
      this.torso.add(sh);
      this.shoulders.push(sh);
      this.elbows.push(el);
      this.hands.push(hand);
    }
    // a limp, half-deflated balloon tied to the right wrist
    const limpMat = cached(K.limp, tint, () => new THREE.MeshStandardMaterial({ color: tint, roughness: 0.35, transparent: true, opacity: 0.92 }));
    const str = new THREE.Mesh(shared(K, "string", () => new THREE.CylinderGeometry(0.002, 0.002, 0.55, 3)), M.string);
    str.position.y = 0.275;
    this.limp.add(str);
    const lb = new THREE.Mesh(shared(K, `limp${seg}`, () => new THREE.SphereGeometry(0.08, seg, seg)), limpMat);
    lb.scale.set(0.9, 1.1, 0.55);
    lb.position.y = 0.6;
    add(this.limp, lb);
    this.limp.rotation.z = -2.6;
    this.limp.position.set(0.02, -0.03, 0);
    this.hands[1].add(this.limp);

    // neck + head
    this.neck.position.y = 0.73;
    this.torso.add(this.neck);
    add(this.neck, new THREE.Mesh(shared(K, `neck${seg}`, () => new THREE.CylinderGeometry(0.022, 0.03, 0.14, seg)), M.shirt)).position.y = 0.07;
    this.head.position.y = 0.13;
    this.neck.add(this.head);
    this.balloon = add(this.head, new THREE.Mesh(K.balloon, M.head));
    // crushed party hat, jammed on crooked
    const hatMat = cached(K.hats, tint, () => new THREE.MeshStandardMaterial({ map: stripes("#ddd3b6", tint, 5), roughness: 0.75, side: THREE.DoubleSide }));
    const hatG = shared(K, "hat", () => {
      const g = new THREE.ConeGeometry(0.085, 0.24, low ? 10 : 16, 1, true);
      const hp = g.attributes.position as THREE.BufferAttribute;
      for (let k = 0; k < hp.count; k++) if (hp.getY(k) > 0.05) hp.setX(k, hp.getX(k) + (hp.getY(k) - 0.05) * 0.35); // bent tip
      g.computeVertexNormals();
      return g;
    });
    const hat = new THREE.Mesh(hatG, hatMat);
    hat.position.set(-0.07, 0.6, -0.02);
    hat.rotation.z = 0.5;
    hat.rotation.x = -0.12;
    add(this.head, hat);
    const pom = new THREE.Mesh(shared(K, "pom", () => new THREE.SphereGeometry(0.022, 6, 6)), tieMat);
    pom.position.set(-0.07 + 0.06, 0.6 + 0.12, -0.02);
    add(this.head, pom);
    // party blower in the mouth: a striped paper tube that unrolls toward you
    this.blower.position.set(0, 0.18, 0.15);
    const tube = new THREE.Mesh(shared(K, "tube", () => new THREE.CylinderGeometry(0.014, 0.018, 0.34, 8, 1, true)), M.blower);
    tube.rotation.x = Math.PI / 2;
    tube.position.z = 0.17;
    add(this.blower, tube);
    const tip = new THREE.Mesh(shared(K, "tip", () => new THREE.ConeGeometry(0.03, 0.06, 6)), tieMat);
    tip.rotation.x = Math.PI / 2;
    tip.position.z = 0.36;
    add(this.blower, tip);
    this.head.add(this.blower);
  }

  private shadows = true;
  setShadows(on: boolean) {
    if (on === this.shadows) return;
    this.shadows = on;
    for (const m of this.meshes) m.castShadow = on;
  }

  /** Pose for this frame. */
  pose(o: PooperPose) {
    const { t, dt } = o;
    const hunt = o.hunting ? 1 : 0;
    const speed = o.moving ? (o.hunting ? 7.5 : 3.4) : 0;
    this.walk += dt * speed;
    const w = this.walk + this.seed;
    const stride = o.moving ? (o.hunting ? 0.55 : 0.38) : 0;
    const sway = Math.sin(t * 0.9 + this.seed) * 0.03;

    // legs
    for (let i = 0; i < 2; i++) {
      const ph = w + i * Math.PI;
      this.hips[i].rotation.x = Math.sin(ph) * stride;
      this.hips[i].rotation.z = (i ? -1 : 1) * 0.03;
      this.knees[i].rotation.x = Math.max(0, -Math.cos(ph)) * stride * 1.6;
    }
    this.body.position.y = o.moving ? Math.abs(Math.sin(w)) * 0.03 : 0;

    // torso: slight stoop, leans in to hunt, shudders under the light
    const shiver = o.lit * 0.04;
    this.torso.rotation.x = 0.07 + hunt * 0.26 + o.grab * 0.15 + (Math.random() - 0.5) * shiver;
    this.torso.rotation.z = sway + (Math.random() - 0.5) * shiver;
    this.torso.rotation.y = o.moving ? Math.sin(w) * 0.06 : 0;

    // arms dangle and lag; when hunting they lift; when grabbing they reach straight for you
    for (let i = 0; i < 2; i++) {
      const sgn = i ? 1 : -1;
      const swing = o.moving ? -Math.sin(w + i * Math.PI) * 0.2 : Math.sin(t * 1.1 + i + this.seed) * 0.04;
      const lift = hunt * -0.55;
      this.shoulders[i].rotation.x = THREE.MathUtils.lerp(swing + lift, -1.45, o.grab);
      this.shoulders[i].rotation.z = sgn * (0.07 + hunt * 0.22) * (1 - o.grab * 0.7);
      this.elbows[i].rotation.x = THREE.MathUtils.lerp(-0.12 - hunt * 0.35 + (o.moving ? Math.sin(w + i) * 0.06 : 0), -0.05, o.grab);
      const open = 0.15 + o.grab * 0.5 + hunt * 0.2;
      this.fingers[i].forEach((f, k) => {
        f.rotation.x = -0.25 - Math.sin(t * 3 + k + i) * 0.06 * (0.3 + o.grab);
        f.rotation.z = (k - 1.5) * 0.09 * (1 + open * 2);
      });
    }

    // head: snaps to a new angle and holds it; turns to watch you further than a neck should
    if (t > this.snapAt) {
      this.snapAt = t + (o.hunting ? 0.5 : 1.4) + Math.random() * (o.hunting ? 0.6 : 1.8);
      this.tilt = (Math.random() - 0.5) * (o.hunting ? 1.0 : 0.6) + hunt * 0.2;
      if (Math.random() < 0.35) this.twitch = 0.12;
    }
    const lookTarget = THREE.MathUtils.clamp(o.look, -2.5, 2.5) * o.notice;
    this.headYaw += (lookTarget - this.headYaw) * Math.min(1, dt * (o.notice > 0.5 ? 14 : 3));
    this.twitch = Math.max(0, this.twitch - dt);
    const tw = this.twitch > 0 ? (Math.random() - 0.5) * 0.25 : 0;
    this.neck.rotation.y = this.headYaw * 0.35;
    this.head.rotation.y = this.headYaw * 0.65 + tw;
    this.head.rotation.z = this.tilt + tw;
    this.head.rotation.x = -0.1 - hunt * 0.15 + o.grab * -0.1;

    // the balloon breathes, swells and trembles under the light
    const breathe = 1 + Math.sin(t * 1.3 + this.seed) * 0.02;
    const swell = 1 + o.lit * 0.65;
    this.balloon.scale.set(breathe * swell, breathe * swell * (1 + o.lit * 0.1), breathe * swell);
    this.head.position.x = (Math.random() - 0.5) * o.lit * 0.03;

    // party blower: rolled up, unrolls (with a wobble) when it's coming for you
    const blowing = o.noBlow ? 0.12 : o.hunting || o.grab > 0 ? 0.65 + 0.35 * Math.abs(Math.sin(t * 7)) : Math.max(0.12, Math.sin(t * 0.7 + this.seed) > 0.97 ? 0.8 : 0.12);
    const bz = this.blower.scale.z;
    this.blower.scale.z = bz + (blowing - bz) * Math.min(1, dt * 10);
    this.blower.position.y = 0.18 * swell;
    this.blower.position.z = 0.15 * swell;

    this.limp.rotation.x = Math.sin(t * 0.8 + this.seed) * 0.15;
  }

  /** Take it out of the scene. Its shapes and materials belong to the shared kit, so nothing is freed here. */
  dispose() {
    this.root.removeFromParent();
  }
}
