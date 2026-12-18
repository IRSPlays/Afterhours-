// The monsters of Levels 0, 1, 2 and 4 (Level 3's party guests are lib/pooper.ts).
//
//  Bacteria  (Level 0)  an animated humanoid body, stretched tall and thin, wet black, twitching
//  Runner    (Level 4)  the same body, grey and gaunt, a grin that's too wide, it sprints
//  Crawler   (Level 1)  built here: a pale thing on all fours that waits on the ceiling and drops
//  Headlights(Level 2)  built here: a hunched black body on stilt legs with two lamps for eyes
//
// The humanoid body is a skinned glTF (public/models/stalker.glb, see public/models/CREDITS.md) with idle,
// walk and run clips. It loads in the background; until it has, those monsters are drawn with a simple
// stand-in, so the game never waits for it.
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
}

// ------------------------------------------------------------------ the humanoid model

let gltfP: Promise<GLTF | null> | null = null;
let gltf: GLTF | null = null;
let onLoaded: (() => void)[] = [];

/** Start loading the humanoid body (once). `cb` runs when it's ready (to build its shaders off-screen). */
export function loadBody(cb?: () => void) {
  if (gltf) {
    cb?.();
    return;
  }
  if (cb) onLoaded.push(cb);
  gltfP ??= new GLTFLoader()
    .loadAsync("/models/stalker.glb")
    .then((g) => {
      gltf = g;
      const fns = onLoaded;
      onLoaded = [];
      fns.forEach((f) => f());
      return g;
    })
    .catch(() => null);
}

export const bodyReady = () => !!gltf;

interface Look {
  body: THREE.Material;
  joints: THREE.Material;
  height: number;
  /** extra width (thin < 1) */
  thin: number;
}

const looks = new Map<string, Look>();

function lookOf(kind: "bacteria" | "runner"): Look {
  let L = looks.get(kind);
  if (L) return L;
  L =
    kind === "bacteria"
      ? {
          // wet black, a faint oily sheen in the flashlight
          // wet tar: almost no colour, a dull sheen where the flashlight catches it
          body: new THREE.MeshStandardMaterial({ color: "#030303", roughness: 0.48, metalness: 0, envMapIntensity: 0.25 }),
          joints: new THREE.MeshStandardMaterial({ color: "#000000", roughness: 0.7, metalness: 0, envMapIntensity: 0.1 }),
          height: 2.45,
          thin: 0.6,
        }
      : {
          // grey, dry, dead skin
          body: new THREE.MeshStandardMaterial({ color: "#8e8a80", roughness: 0.9, envMapIntensity: 0.3 }),
          joints: new THREE.MeshStandardMaterial({ color: "#2a2622", roughness: 0.95, envMapIntensity: 0.2 }),
          height: 2.0,
          thin: 0.8,
        };
  looks.set(kind, L);
  return L;
}

let grinTex: THREE.CanvasTexture | null = null;
function grin() {
  if (grinTex) return grinTex;
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 128;
  const x = c.getContext("2d")!;
  x.fillStyle = "#000";
  // two black eyes
  for (const ex of [80, 176]) {
    x.beginPath();
    x.ellipse(ex, 34, 22, 15, 0, 0, Math.PI * 2);
    x.fill();
  }
  // the grin: ear to ear, teeth
  x.beginPath();
  x.moveTo(14, 70);
  x.quadraticCurveTo(128, 140, 242, 70);
  x.quadraticCurveTo(128, 104, 14, 70);
  x.fill();
  x.fillStyle = "#e8e2cc";
  for (let i = 0; i < 18; i++) {
    const t = (i + 0.5) / 18;
    const px = 14 + t * 228;
    const py = 70 + Math.sin(t * Math.PI) * 20;
    x.fillRect(px - 4, py - 2, 8, 9);
  }
  grinTex = new THREE.CanvasTexture(c);
  grinTex.colorSpace = THREE.SRGBColorSpace;
  return grinTex;
}

/** The Bacteria and the Runner: one skinned body, two very different looks and gaits. */
export class Stalker implements Creature {
  root = new THREE.Group();
  private mixer: THREE.AnimationMixer | null = null;
  private acts: Record<string, THREE.AnimationAction> = {};
  private cur = "";
  private bones: Record<string, THREE.Bone> = {};
  private meshes: THREE.Mesh[] = [];
  private stand: THREE.Mesh | null = null;
  private twitchAt = 0;
  private twitch = new THREE.Euler();
  private seed: number;
  private extra: THREE.Material[] = [];

  constructor(private kind: "bacteria" | "runner", seed: number) {
    this.seed = seed;
    const L = lookOf(kind);
    if (!gltf) {
      // stand-in until the body has loaded: a tall dark shape
      this.stand = new THREE.Mesh(new THREE.CapsuleGeometry(0.18 * L.thin, L.height - 0.4, 4, 10), L.body);
      this.stand.position.y = L.height / 2;
      this.root.add(this.stand);
      loadBody(() => this.build());
      return;
    }
    this.build();
  }

  private build() {
    if (!gltf || this.mixer) return;
    const L = lookOf(this.kind);
    if (this.stand) {
      this.stand.removeFromParent();
      this.stand.geometry.dispose();
      this.stand = null;
    }
    const model = SkeletonUtils.clone(gltf.scene) as THREE.Object3D;
    model.traverse((o) => {
      const m = o as THREE.SkinnedMesh;
      if (m.isMesh) {
        m.material = /joint/i.test(m.name) ? L.joints : L.body;
        m.castShadow = false;
        m.frustumCulled = false; // a skinned mesh's bounds don't follow its animation
        this.meshes.push(m);
      }
      const b = o as THREE.Bone;
      if (b.isBone) this.bones[b.name.replace(/^mixamorig:?/, "")] = b;
    });
    // fit to the wanted height, and make it thin. (The plain bounding box of a skinned model ignores its
    // skeleton's scale, so measure the posed, skinned shape in world space.)
    model.updateMatrixWorld(true);
    const box = new THREE.Box3();
    for (const m of this.meshes) {
      const sm = m as THREE.SkinnedMesh;
      if (sm.isSkinnedMesh) sm.computeBoundingBox();
      else m.geometry.computeBoundingBox();
      const bb = (sm.isSkinnedMesh ? sm.boundingBox : m.geometry.boundingBox)!.clone().applyMatrix4(m.matrixWorld);
      box.union(bb);
    }
    const h = Math.max(0.01, box.max.y - box.min.y);
    const k = L.height / h;
    model.scale.multiplyScalar(k);
    model.scale.x *= L.thin;
    model.scale.z *= L.thin;
    this.root.add(model);
    this.mixer = new THREE.AnimationMixer(model);
    for (const clip of gltf.animations) {
      const a = this.mixer.clipAction(clip);
      a.enabled = true;
      this.acts[clip.name] = a;
    }
    this.play("idle", 0);
    // the Runner's face: a grin far too wide
    const head = this.bones.Head;
    if (this.kind === "runner" && head) {
      const mat = new THREE.MeshBasicMaterial({ map: grin(), transparent: true, depthWrite: false });
      this.extra.push(mat);
      const face = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), mat);
      // the head bone is in the model's own units: size the face in metres from its world scale
      this.root.updateMatrixWorld(true);
      const ws = head.getWorldScale(new THREE.Vector3());
      face.scale.set(0.2 / ws.x, 0.1 / ws.y, 1);
      face.position.set(0, 0.07 / ws.y, 0.1 / ws.z);
      head.add(face);
    }
  }

  private play(name: string, fade = 0.3) {
    if (this.cur === name || !this.acts[name]) return;
    const next = this.acts[name];
    next.reset().play();
    if (this.cur && this.acts[this.cur]) next.crossFadeFrom(this.acts[this.cur], fade, false);
    this.cur = name;
  }

  pose(o: CreaturePose) {
    if (!this.mixer) {
      if (this.stand) this.stand.rotation.z = Math.sin(o.t * 13 + this.seed) * (o.lit > 0 ? 0.08 : 0.02);
      return;
    }
    const runner = this.kind === "runner";
    const name = o.moving ? (o.hunting || runner ? "run" : "walk") : "idle";
    this.play(name);
    // the Bacteria moves in fits: fast, stop, fast; the Runner never slows
    const rate = runner ? (o.moving ? 1.35 : 1) : o.moving ? 0.8 + 0.6 * Math.abs(Math.sin(o.t * 1.7 + this.seed)) : 0.6;
    this.mixer.update(o.dt * rate);
    const B = this.bones;
    // ---- on top of the animation
    // twitching (the Bacteria): every so often the head and an arm snap to a new wrong angle
    if (!runner) {
      if (o.t > this.twitchAt) {
        this.twitchAt = o.t + 0.08 + Math.random() * (o.lit > 0 ? 0.15 : 0.9);
        this.twitch.set((Math.random() - 0.5) * 0.9, (Math.random() - 0.5) * 1.2, (Math.random() - 0.5) * 1.1);
      }
      if (B.Head) {
        B.Head.rotation.x += this.twitch.x;
        B.Head.rotation.z += this.twitch.z;
      }
      if (B.Neck) B.Neck.rotation.y += this.twitch.y * 0.5;
      if (B.LeftForeArm) B.LeftForeArm.rotation.z += this.twitch.z * 0.6;
      // the flashlight makes it shudder all over
      if (o.lit > 0 && B.Spine) B.Spine.rotation.z += (Math.random() - 0.5) * 0.25 * o.lit;
    }
    // it turns its head to look at you
    if (B.Head) B.Head.rotation.y += Math.max(-1.1, Math.min(1.1, o.look)) * o.notice * 0.8;
    // reaching for you
    if (o.grab > 0) {
      for (const [side, sign] of [["Left", 1], ["Right", -1]] as const) {
        const arm = B[`${side}Arm`];
        if (arm) {
          arm.rotation.x -= 1.2 * o.grab;
          arm.rotation.z += sign * 0.4 * o.grab;
        }
      }
    }
    // the Runner leans into the run
    if (runner && o.moving && B.Spine) B.Spine.rotation.x += 0.25;
  }

  setShadows(on: boolean) {
    for (const m of this.meshes) m.castShadow = on;
  }

  dispose() {
    this.root.removeFromParent();
    this.mixer?.stopAllAction();
    this.root.traverse((o) => {
      const m = o as THREE.Mesh;
      // the cloned body shares the loaded model's geometry: only free what this one made
      if (m.isMesh && (m.geometry.type === "PlaneGeometry" || m.geometry.type === "CapsuleGeometry")) m.geometry.dispose();
    });
    this.extra.forEach((m) => m.dispose());
  }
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

// ------------------------------------------------------------------ the Crawler (Level 1)

const CEIL = 2.35;

export class Crawler implements Creature {
  root = new THREE.Group();
  private body = new THREE.Group();
  private head = new THREE.Group();
  private jaw: THREE.Mesh;
  private limbs: { hip: THREE.Group; knee: THREE.Group; ph: number; front: boolean }[] = [];
  private meshes: THREE.Mesh[] = [];
  private up = 0; // 0 floor … 1 ceiling
  private walk = 0;
  private seed: number;

  constructor(seed: number) {
    this.seed = seed;
    const skin = M("crawlSkin", () => new THREE.MeshStandardMaterial({ color: "#d2cbbd", roughness: 0.62 }));
    const dark = M("crawlDark", () => new THREE.MeshStandardMaterial({ color: "#3b302c", roughness: 0.8 }));
    const glow = M("crawlGlow", () => new THREE.MeshBasicMaterial({ color: "#ff4030" }));
    this.root.add(this.body);
    this.body.position.y = 0.62;
    // a long, low, bony back
    const torso = new THREE.Mesh(G("crawlTorso", () => new THREE.CapsuleGeometry(0.15, 0.7, 4, 10).rotateX(Math.PI / 2)), skin);
    torso.scale.set(1, 0.8, 1);
    this.body.add(torso);
    // spine ridges
    for (let i = 0; i < 6; i++) {
      const r = new THREE.Mesh(G("ridge", () => new THREE.SphereGeometry(0.035, 6, 4)), skin);
      r.position.set(0, 0.12, -0.35 + i * 0.13);
      this.body.add(r);
    }
    // the head hangs low in front, too far forward
    this.head.position.set(0, -0.12, 0.62);
    this.body.add(this.head);
    const skull = new THREE.Mesh(G("crawlSkull", () => new THREE.SphereGeometry(0.14, 12, 10)), skin);
    skull.scale.set(0.9, 1.05, 1.15);
    this.head.add(skull);
    for (const x of [-0.05, 0.05]) {
      const eye = new THREE.Mesh(G("crawlEye", () => new THREE.SphereGeometry(0.03, 8, 6)), dark);
      eye.position.set(x, 0.03, 0.13);
      this.head.add(eye);
    }
    // the mouth: open, glowing inside
    this.jaw = new THREE.Mesh(G("crawlJaw", () => new THREE.SphereGeometry(0.06, 10, 8)), glow);
    this.jaw.scale.set(1, 1.4, 0.5);
    this.jaw.position.set(0, -0.07, 0.12);
    this.head.add(this.jaw);
    // four long limbs: arms longer than legs
    const L: [number, number, number, boolean][] = [[-0.16, 0.42, 0, true], [0.16, 0.42, Math.PI, true], [-0.14, -0.38, Math.PI, false], [0.14, -0.38, 0, false]];
    for (const [x, z, ph, front] of L) {
      const hip = joint(this.body, x, 0, z);
      const upper = seg(0.045, front ? 0.42 : 0.36, skin);
      hip.add(upper);
      const knee = joint(hip, 0, -(front ? 0.42 : 0.36), 0);
      const lower = seg(0.035, front ? 0.48 : 0.4, skin);
      knee.add(lower);
      const hand = new THREE.Mesh(G("crawlHand", () => new THREE.BoxGeometry(0.1, 0.02, 0.16)), skin);
      hand.position.set(0, -(front ? 0.48 : 0.4), 0.04);
      knee.add(hand);
      // splay the limbs out to the sides like an insect
      hip.rotation.z = x < 0 ? -0.75 : 0.75;
      this.limbs.push({ hip, knee, ph, front });
    }
    this.root.traverse((o) => {
      if ((o as THREE.Mesh).isMesh) this.meshes.push(o as THREE.Mesh);
    });
  }

  pose(o: CreaturePose) {
    const want = o.state === "ceiling" ? 1 : 0;
    // drops fast, climbs slow
    this.up += (want - this.up) * Math.min(1, o.dt * (want ? 0.8 : 4));
    // upside down on the ceiling: flip about the body and lift to the ceiling
    this.root.position.y = this.up * CEIL;
    this.root.rotation.z = this.up * Math.PI;
    const speed = o.moving ? (o.hunting ? 11 : 6) : 0;
    this.walk += o.dt * speed;
    for (const l of this.limbs) {
      const s = Math.sin(this.walk + l.ph);
      l.hip.rotation.x = s * 0.55 + (l.front ? -0.2 : 0.3);
      l.knee.rotation.x = (l.front ? 0.9 : -0.9) + Math.max(0, -s) * 0.6 * (l.front ? 1 : -1);
    }
    this.body.position.y = 0.55 + Math.abs(Math.sin(this.walk)) * 0.04;
    // the head tilts sideways, rolls, and turns to you
    this.head.rotation.z = Math.sin(o.t * 0.7 + this.seed) * 0.5 + (o.notice > 0 ? 0.6 : 0);
    this.head.rotation.y = Math.max(-1, Math.min(1, o.look)) * o.notice;
    // the jaw opens as it closes in; shudders in the light
    const open = 0.9 + o.notice * 0.8 + o.grab * 1.2 + (o.lit > 0 ? Math.random() * 0.6 : 0);
    this.jaw.scale.set(1, open, 0.5);
    this.body.rotation.z = o.lit > 0 ? (Math.random() - 0.5) * 0.2 * o.lit : 0;
    // rising up to grab
    this.body.rotation.x = -o.grab * 0.6;
  }

  setShadows(on: boolean) {
    for (const m of this.meshes) m.castShadow = on;
  }

  dispose() {
    this.root.removeFromParent();
  }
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

/** Make the right creature for a monster kind (Level 3's guests are Poopers / ghosts, made elsewhere). */
export function makeCreature(kind: MonsterKind, seed: number): Creature | null {
  if (kind === "bacteria" || kind === "runner") return new Stalker(kind, seed);
  if (kind === "crawler") return new Crawler(seed);
  if (kind === "headlights") return new Headlights(seed);
  return null;
}
