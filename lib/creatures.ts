// The monsters of every level but the ghosts.
//
//  Bacteria   (Level 0)  bacteria.glb: a tall, black, stick-thin thing that walks in fits and twitches
//  Crawler    (Level 1)  crawler.glb: a pale clawed thing that hunches, hangs from the ceiling and drops
//  Headlights (Level 2)  built here in code: a hunched black body on stilt legs with two lamps for eyes
//  Guests     (Level 3)  partygoer.glb: yellow party guests with a red balloon (the clown is a red one)
//  Runner     (Level 4)  runner.glb: pale and gaunt; it weeps with its face in its hands, then it sprints
//
// The four models are skinned glTFs with their own animations (see public/models/CREDITS.md). Each loads in
// the background the first time it's needed; until then that monster is a dark stand-in shape, so the game
// never waits for a download.
import * as THREE from "three";
import { GLTFLoader, type GLTF } from "three/addons/loaders/GLTFLoader.js";
import * as SkeletonUtils from "three/addons/utils/SkeletonUtils.js";
import type { PooperPose } from "./pooper";
import type { MonsterKind, MonsterState } from "./types";

export interface CreaturePose extends PooperPose {
  state: MonsterState;
}

export interface Creature {
  root: THREE.Group;
  pose(o: CreaturePose): void;
  setShadows(on: boolean): void;
  dispose(): void;
  /** Where its head is now, relative to its root (for putting its face at the lens). */
  headAt?(out: THREE.Vector3): THREE.Vector3 | null;
}

// ------------------------------------------------------------------ the models

export type ModelKind = "bacteria" | "crawler" | "runner" | "guest" | "clown";

interface Spec {
  file: string;
  /** height in metres, measured in its idle pose */
  height: number;
  /** turn so it faces +z (its walking direction) */
  yaw: number;
  /** clip names: idle, walking, hunting */
  idle: string;
  walk: string;
  run: string;
  walkRate: number;
  runRate: number;
  /** bone-name patterns */
  head: RegExp;
  neck?: RegExp;
  spine?: RegExp;
  arms?: [RegExp, RegExp];
  /** what to change in its materials */
  mats?: (m: THREE.MeshStandardMaterial) => void;
  /** face height above the floor, for the jumpscare */
  face: number;
}

const SPECS: Record<ModelKind, Spec> = {
  bacteria: {
    file: "bacteria",
    height: 2.3,
    yaw: -Math.PI / 2,
    idle: "idle",
    walk: "walk",
    run: "walk",
    walkRate: 1,
    runRate: 1.9,
    head: /^head_014/,
    neck: /^Spine\.008/,
    spine: /^Spine\.004/,
    arms: [/^UpperArmL/, /^UpperArmR/],
    // wet tar: black, a dull oily sheen where the flashlight catches it
    mats: (m) => {
      m.color.set("#080807");
      m.metalness = 0;
      m.roughness = 0.3;
    },
    face: 2.15,
  },
  crawler: {
    file: "crawler",
    height: 1.75,
    yaw: 0,
    idle: "idle",
    walk: "walk",
    run: "run",
    walkRate: 0.9,
    runRate: 1.15,
    head: /^Head_/,
    neck: /^SpineSegNeck/,
    spine: /^SpineSegMid/,
    arms: [/^UpperArm\.L/, /^UpperArm\.R/],
    mats: (m) => {
      m.metalness = 0;
      m.roughness = 0.7;
    },
    face: 1.45,
  },
  runner: {
    file: "runner",
    height: 2.05,
    yaw: 0,
    idle: "idle",
    walk: "run",
    run: "run",
    walkRate: 0.7,
    runRate: 1.25,
    head: /^head_/,
    neck: /^neck_/,
    mats: (m) => {
      m.roughness = 0.75;
    },
    face: 1.85,
  },
  guest: {
    file: "partygoer",
    height: 2.2, // the balloon included
    yaw: -Math.PI / 2,
    idle: "idle",
    walk: "walk",
    run: "run",
    walkRate: 0.9,
    runRate: 1,
    head: /^Head_/,
    neck: /^Neck_/,
    spine: /^Spine_02/,
    arms: [/^Upper_Arm_L/, /^Upper_Arm_R/],
    face: 1.6,
  },
  clown: {
    file: "partygoer",
    height: 2.3,
    yaw: -Math.PI / 2,
    idle: "idle",
    walk: "walk",
    run: "run",
    walkRate: 1.1,
    runRate: 1.2,
    head: /^Head_/,
    neck: /^Neck_/,
    spine: /^Spine_02/,
    arms: [/^Upper_Arm_L/, /^Upper_Arm_R/],
    // a red one, sickly
    mats: (m) => {
      if (!/baloon|balloon/i.test(m.name)) m.color.set("#ff6a5a");
    },
    face: 1.7,
  },
};

const isModelKind = (k: string): k is ModelKind => k in SPECS;

const loaded = new Map<string, GLTF>();
const loading = new Map<string, Promise<GLTF | null>>();
const waiting = new Map<string, (() => void)[]>();

/** Start loading a model file (once). `cb` runs when it's ready. */
export function loadModel(file: string, cb?: () => void) {
  if (loaded.has(file)) {
    cb?.();
    return;
  }
  if (cb) waiting.set(file, [...(waiting.get(file) ?? []), cb]);
  if (loading.has(file)) return;
  loading.set(
    file,
    new GLTFLoader()
      .loadAsync(`/models/${file}.glb`)
      .then((g) => {
        loaded.set(file, g);
        const fns = waiting.get(file) ?? [];
        waiting.delete(file);
        fns.forEach((f) => f());
        return g;
      })
      .catch(() => null),
  );
}

/** The model files the monsters of a level need. */
export function modelFiles(kinds: string[]) {
  return [...new Set(kinds.filter(isModelKind).map((k) => SPECS[k].file))];
}

/** Every model file there is. */
export const ALL_MODEL_FILES = [...new Set(Object.values(SPECS).map((s) => s.file))];

// each kind's materials: cloned once from the model's, then changed
const kindMats = new Map<string, Map<THREE.Material, THREE.Material>>();
function matFor(kind: ModelKind, m: THREE.Material) {
  let map = kindMats.get(kind);
  if (!map) kindMats.set(kind, (map = new Map()));
  let out = map.get(m);
  if (!out) {
    out = m.clone();
    const sm = out as THREE.MeshStandardMaterial;
    if (sm.isMeshStandardMaterial) {
      sm.envMapIntensity = 0.3;
      SPECS[kind].mats?.(sm);
    }
    map.set(m, out);
  }
  return out;
}

const standMat = new Map<string, THREE.Material>();

const CEIL = 2.4;

/** A monster made from one of the models. */
export class ModelCreature implements Creature {
  root = new THREE.Group();
  /** turned upside down for the ceiling (the Crawler) */
  private flip = new THREE.Group();
  private mixer: THREE.AnimationMixer | null = null;
  private acts: Record<string, THREE.AnimationAction> = {};
  private cur = "";
  private meshes: THREE.Mesh[] = [];
  private stand: THREE.Mesh | null = null;
  private bone: { head?: THREE.Bone; neck?: THREE.Bone; spine?: THREE.Bone; armL?: THREE.Bone; armR?: THREE.Bone } = {};
  private twitchAt = 0;
  private twitch = new THREE.Euler();
  private up = 0;
  private spec: Spec;

  constructor(private kind: ModelKind, private seed: number) {
    this.spec = SPECS[kind];
    this.root.add(this.flip);
    if (!loaded.has(this.spec.file)) {
      // stand-in until the model has loaded: a dark shape its size
      const S = this.spec;
      const mat = standMat.get(kind) ?? new THREE.MeshStandardMaterial({ color: kind === "runner" || kind === "crawler" ? "#9a958c" : kind === "bacteria" ? "#050505" : "#8a7420", roughness: 0.8 });
      standMat.set(kind, mat);
      this.stand = new THREE.Mesh(new THREE.CapsuleGeometry(0.17, S.height - 0.34, 4, 10), mat);
      this.stand.position.y = S.height / 2;
      this.flip.add(this.stand);
      loadModel(this.spec.file, () => this.build());
      return;
    }
    this.build();
  }

  private build() {
    const g = loaded.get(this.spec.file);
    if (!g || this.mixer) return;
    const S = this.spec;
    if (this.stand) {
      this.stand.removeFromParent();
      this.stand.geometry.dispose();
      this.stand = null;
    }
    const model = SkeletonUtils.clone(g.scene) as THREE.Object3D;
    const holder = new THREE.Group();
    holder.add(model);
    holder.rotation.y = S.yaw;
    model.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isMesh) {
        m.material = Array.isArray(m.material) ? m.material.map((x) => matFor(this.kind, x)) : matFor(this.kind, m.material);
        m.castShadow = false;
        m.frustumCulled = false; // a skinned mesh's bounds don't follow its animation
        this.meshes.push(m);
      }
      const b = o as THREE.Bone;
      if (b.isBone) {
        if (S.head.test(b.name) && !this.bone.head) this.bone.head = b;
        if (S.neck?.test(b.name) && !this.bone.neck) this.bone.neck = b;
        if (S.spine?.test(b.name) && !this.bone.spine) this.bone.spine = b;
        if (S.arms?.[0].test(b.name) && !this.bone.armL) this.bone.armL = b;
        if (S.arms?.[1].test(b.name) && !this.bone.armR) this.bone.armR = b;
      }
    });
    this.mixer = new THREE.AnimationMixer(model);
    for (const clip of g.animations) this.acts[clip.name] = this.mixer.clipAction(clip);
    this.play(S.idle, 0);
    this.mixer.update(0.05 + (this.seed % 7) * 0.1);
    // stand it on the floor at the wanted height. (The plain bounding box of a skinned model ignores its
    // skeleton, so measure the posed, skinned shape in world space.)
    const fit = () => {
      holder.updateMatrixWorld(true);
      const box = new THREE.Box3();
      for (const m of this.meshes) {
        const sm = m as THREE.SkinnedMesh;
        if (sm.isSkinnedMesh) sm.computeBoundingBox();
        else m.geometry.computeBoundingBox();
        box.union((sm.isSkinnedMesh ? sm.boundingBox : m.geometry.boundingBox)!.clone().applyMatrix4(m.matrixWorld));
      }
      return box;
    };
    const b0 = fit();
    model.scale.multiplyScalar(S.height / Math.max(0.01, b0.max.y - b0.min.y));
    const b1 = fit();
    model.position.y -= b1.min.y;
    // centre it over its feet
    const c = b1.getCenter(new THREE.Vector3());
    holder.position.x -= c.x;
    holder.position.z -= c.z;
    this.flip.add(holder);
  }

  private play(name: string, fade = 0.3) {
    if (this.cur === name || !this.acts[name]) return;
    const next = this.acts[name];
    next.reset().play();
    if (this.cur && this.acts[this.cur]) next.crossFadeFrom(this.acts[this.cur], fade, false);
    this.cur = name;
  }

  pose(o: CreaturePose) {
    // the Crawler hangs from the ceiling: drops fast, climbs slow
    if (this.kind === "crawler") {
      const want = o.state === "ceiling" ? 1 : 0;
      this.up += (want - this.up) * Math.min(1, o.dt * (want ? 0.8 : 4));
      this.flip.position.y = this.up * CEIL;
      this.flip.rotation.z = this.up * Math.PI;
    }
    if (!this.mixer) {
      if (this.stand) this.stand.rotation.z = Math.sin(o.t * 13 + this.seed) * (o.lit > 0 ? 0.08 : 0.02);
      return;
    }
    const S = this.spec;
    const run = o.moving && o.hunting;
    this.play(o.moving ? (run ? S.run : S.walk) : S.idle);
    let rate = o.moving ? (run ? S.runRate : S.walkRate) : 1;
    // the Bacteria moves in fits: fast, stop, fast
    if (this.kind === "bacteria" && o.moving) rate *= 0.55 + 0.9 * Math.abs(Math.sin(o.t * 1.7 + this.seed));
    // in the flashlight, the Crawler and the Bacteria freeze up and shudder
    if (o.lit > 0 && (this.kind === "crawler" || this.kind === "bacteria")) rate *= 0.4;
    this.mixer.update(o.dt * rate);

    const B = this.bone;
    // ---- on top of the animation
    // twitching: every so often the head snaps to a new wrong angle (faster in the light)
    if (this.kind === "bacteria" || this.kind === "crawler" || (this.kind === "runner" && !o.moving)) {
      if (o.t > this.twitchAt) {
        const calm = this.kind === "bacteria" ? 0.9 : 2.2;
        this.twitchAt = o.t + 0.08 + Math.random() * (o.lit > 0 ? 0.15 : calm);
        const k = this.kind === "bacteria" ? 1 : 0.45;
        this.twitch.set((Math.random() - 0.5) * 0.9 * k, (Math.random() - 0.5) * 1.2 * k, (Math.random() - 0.5) * 1.1 * k);
      }
      if (B.head) {
        B.head.rotation.x += this.twitch.x;
        B.head.rotation.z += this.twitch.z;
      }
      if (B.neck) B.neck.rotation.y += this.twitch.y * 0.4;
    }
    // the flashlight makes it shudder all over
    if (o.lit > 0 && B.spine) B.spine.rotation.z += (Math.random() - 0.5) * 0.22 * o.lit;
    // it turns its head to look at you (the Runner's face stays in its hands until it runs)
    const lookAmt = this.kind === "runner" && !o.moving ? 0.15 : 0.8;
    if (B.head) B.head.rotation.y += Math.max(-1.1, Math.min(1.1, o.look)) * o.notice * lookAmt;
    // reaching for you
    if (o.grab > 0) {
      if (B.armL) B.armL.rotation.x -= 1.1 * o.grab;
      if (B.armR) B.armR.rotation.x -= 1.1 * o.grab;
      if (B.spine) B.spine.rotation.x += 0.3 * o.grab;
    }
  }

  setShadows(on: boolean) {
    for (const m of this.meshes) m.castShadow = on;
  }

  headAt(out: THREE.Vector3) {
    const h = this.bone.head;
    if (!h || !this.mixer) return null;
    this.root.updateMatrixWorld(true);
    return this.root.worldToLocal(h.getWorldPosition(out));
  }

  dispose() {
    this.root.removeFromParent();
    this.mixer?.stopAllAction();
    // the clone shares the loaded model's geometry and the kind's materials: only free the stand-in
    this.stand?.geometry.dispose();
  }
}

/** The face height above the floor of a monster kind (to put its face right at the lens in a jumpscare). */
export function faceHeight(kind: string) {
  return isModelKind(kind) ? SPECS[kind].face : kind === "headlights" ? 1.0 : 2.1;
}

// ------------------------------------------------------------------ built-in-code creatures: shared kit

const kitGeo = new Map<string, THREE.BufferGeometry>();
const kitMat = new Map<string, THREE.Material>();
const G = <T extends THREE.BufferGeometry>(k: string, make: () => T) => (kitGeo.get(k) ?? (kitGeo.set(k, make()), kitGeo.get(k)!)) as T;
const M = <T extends THREE.Material>(k: string, make: () => T) => (kitMat.get(k) ?? (kitMat.set(k, make()), kitMat.get(k)!)) as T;

/** Free the shared shapes (graphics quality changed / left the game). */
export function resetCreatureKit() {
  for (const g of kitGeo.values()) g.dispose();
  for (const m of kitMat.values()) m.dispose();
  kitGeo.clear();
  kitMat.clear();
  for (const m of kindMats.values()) for (const x of m.values()) x.dispose();
  kindMats.clear();
  for (const m of standMat.values()) m.dispose();
  standMat.clear();
}

/** A limb segment that hangs down (−y) from its joint. */
function seg(r: number, len: number, mat: THREE.Material) {
  const m = new THREE.Mesh(G(`seg${r},${len}`, () => new THREE.CapsuleGeometry(r, len, 2, 7).translate(0, -len / 2, 0)), mat);
  return m;
}

function joint(parent: THREE.Object3D, x: number, y: number, z: number) {
  const j = new THREE.Group();
  j.position.set(x, y, z);
  parent.add(j);
  return j;
}


// ------------------------------------------------------------------ the Headlights (Level 2)

export class Headlights implements Creature {
  root = new THREE.Group();
  private body = new THREE.Group();
  private head = new THREE.Group();
  private legs: { hip: THREE.Group; knee: THREE.Group; ph: number }[] = [];
  private beams: THREE.Mesh[] = [];
  private glares: THREE.Sprite[] = [];
  private meshes: THREE.Mesh[] = [];
  private walk = 0;
  private seed: number;

  constructor(seed: number) {
    this.seed = seed;
    const hide = M("hlHide", () => new THREE.MeshStandardMaterial({ color: "#0b0a0a", roughness: 0.35, metalness: 0.4 }));
    const leg = M("hlLeg", () => new THREE.MeshStandardMaterial({ color: "#1a1716", roughness: 0.6 }));
    const lamp = M("hlLamp", () => new THREE.MeshBasicMaterial({ color: "#fff3cf" }));
    const chrome = M("hlChrome", () => new THREE.MeshStandardMaterial({ color: "#c9c9c9", metalness: 1, roughness: 0.2 }));
    const beamMat = M("hlBeam", () => new THREE.MeshBasicMaterial({ color: "#ffe7b0", transparent: true, opacity: 0.09, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide }));
    const glareMat = M("hlGlare", () => new THREE.SpriteMaterial({ map: glareTex(), color: "#fff1c8", transparent: true, blending: THREE.AdditiveBlending, depthWrite: false }));
    this.root.add(this.body);
    this.body.position.y = 1.15;
    // a hunched, glossy body like a car's bonnet that grew a spine
    const torso = new THREE.Mesh(G("hlTorso", () => new THREE.SphereGeometry(0.5, 16, 12)), hide);
    torso.scale.set(0.85, 0.6, 1.4);
    this.body.add(torso);
    const hump = new THREE.Mesh(G("hlHump", () => new THREE.SphereGeometry(0.35, 12, 10)), hide);
    hump.position.set(0, 0.28, -0.15);
    hump.scale.set(1, 0.8, 1.3);
    this.body.add(hump);
    // the face: a wide front with a chrome grille and two lamps
    this.head.position.set(0, -0.05, 0.62);
    this.body.add(this.head);
    const face = new THREE.Mesh(G("hlFace", () => new THREE.BoxGeometry(0.75, 0.32, 0.25)), hide);
    this.head.add(face);
    const grille = new THREE.Mesh(G("hlGrille", () => new THREE.BoxGeometry(0.36, 0.1, 0.02)), chrome);
    grille.position.set(0, -0.07, 0.13);
    this.head.add(grille);
    for (const x of [-0.25, 0.25]) {
      const ring = new THREE.Mesh(G("hlRing", () => new THREE.TorusGeometry(0.085, 0.018, 6, 16)), chrome);
      ring.position.set(x, 0.04, 0.13);
      const disc = new THREE.Mesh(G("hlDisc", () => new THREE.CircleGeometry(0.08, 16)), lamp);
      disc.position.set(x, 0.04, 0.131);
      this.head.add(ring, disc);
      // the beam: a long faint cone of light out in front (additive, no real light: the light set never changes)
      const beam = new THREE.Mesh(G("hlBeamCone", () => new THREE.ConeGeometry(0.9, 6, 16, 1, true).translate(0, -3, 0).rotateX(-Math.PI / 2)), beamMat);
      beam.position.set(x, 0.04, 0.13);
      this.head.add(beam);
      this.beams.push(beam);
      const glare = new THREE.Sprite(glareMat);
      glare.position.set(x, 0.04, 0.2);
      glare.scale.setScalar(0.6);
      this.head.add(glare);
      this.glares.push(glare);
    }
    // four long stilt legs, bent like an insect's
    const P: [number, number, number][] = [[-0.35, 0.45, 0], [0.35, 0.45, Math.PI], [-0.35, -0.45, Math.PI], [0.35, -0.45, 0]];
    for (const [x, z, ph] of P) {
      const hip = joint(this.body, x, -0.1, z);
      hip.add(seg(0.04, 0.7, leg));
      const knee = joint(hip, 0, -0.7, 0);
      knee.add(seg(0.03, 0.75, leg));
      hip.rotation.z = x < 0 ? -0.6 : 0.6;
      this.legs.push({ hip, knee, ph });
    }
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh && m.material !== beamMat && m.material !== lamp) this.meshes.push(m);
    });
  }

  pose(o: CreaturePose) {
    const speed = o.moving ? (o.hunting ? 8 : 4.5) : 0;
    this.walk += o.dt * speed;
    for (const l of this.legs) {
      const s = Math.sin(this.walk + l.ph);
      l.hip.rotation.x = s * 0.45;
      l.knee.rotation.z = (l.hip.rotation.z < 0 ? 1 : -1) * (1.2 + Math.max(0, s) * 0.3);
    }
    this.body.position.y = 1.0 + Math.sin(this.walk * 2) * 0.03;
    this.body.rotation.z = Math.sin(this.walk) * 0.04;
    this.head.rotation.y = Math.max(-0.8, Math.min(0.8, o.look)) * o.notice;
    // high beams when it's hunting; the lamps sputter now and then
    const sputter = Math.random() < 0.03 ? 0.2 : 1;
    const hi = (o.hunting ? 1.6 : 1) * sputter;
    for (const b of this.beams) b.scale.set(hi, hi, o.hunting ? 1.4 : 1);
    // the glare blooms when it faces you
    const facing = Math.max(0, Math.cos(o.look));
    for (const g of this.glares) g.scale.setScalar((0.35 + facing * 1.2 * hi) * (1 + o.grab));
  }

  setShadows(on: boolean) {
    for (const m of this.meshes) m.castShadow = on;
  }

  dispose() {
    this.root.removeFromParent();
  }
}

let glare: THREE.CanvasTexture | null = null;
function glareTex() {
  if (glare) return glare;
  const c = document.createElement("canvas");
  c.width = c.height = 128;
  const x = c.getContext("2d")!;
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, "rgba(255,255,255,1)");
  g.addColorStop(0.15, "rgba(255,240,200,0.8)");
  g.addColorStop(0.5, "rgba(255,200,120,0.15)");
  g.addColorStop(1, "rgba(0,0,0,0)");
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  // a horizontal streak, like a lens flare
  x.fillStyle = "rgba(255,240,210,0.5)";
  x.fillRect(0, 62, 128, 4);
  glare = new THREE.CanvasTexture(c);
  return glare;
}

/** Make the right creature for a monster kind (ghosts are made elsewhere). */
export function makeCreature(kind: MonsterKind, seed: number): Creature | null {
  if (isModelKind(kind)) return new ModelCreature(kind, seed);
  if (kind === "headlights") return new Headlights(seed);
  return null;
}
