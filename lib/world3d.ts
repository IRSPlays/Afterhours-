// The 3D layer: real lit models drawn over the camera picture with WebGL (three.js).
// The 2D canvas above it keeps the labels, radar and particles. If WebGL isn't available the
// game falls back to the old 2D drawings, so this file is allowed to fail.
//
// Performance: one renderer, shared geometry/materials, instanced coins, one shadow-casting
// light only on HIGH graphics, pixel ratio capped (1 on LOW), and nothing drawn that is out of range.
// The set of lights never changes during a game (lights are dimmed to 0, never added, removed or hidden),
// because three.js builds a new shader for every material whenever it does: that froze the game for up
// to a second at the jumpscare and when the flashlight came on. Every shader is built while the game
// loads instead (warmUp).
import * as THREE from "three";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { GRAB_TIME, LIGHT_CONE, POP_TIME, scaleOf } from "./config";
import type { CamBasis } from "./camera";
import { poseOf, type DepthFrame } from "./camdepth";
import type { GameState, MonsterKind } from "./types";
import { ALL_MODEL_FILES, faceHeight, loadModel, makeCreature, resetCreatureKit, Headlights, ModelCreature, type Creature, type ModelKind } from "./creatures";
import { levelOf } from "./levels";
import { Pooper, pooperKit } from "./pooper";
import { perf, RES_K } from "./perf";
import { ghostAlpha } from "./ghost";

export interface Frame3D {
  basis: CamBasis;
  s: GameState;
  t: number;
  dt: number;
  dark: boolean;
  flashOn: boolean;
  /** 0..1 flashlight strength (flickers when the battery is low). */
  beam: number;
  jump: { at: number; tint: string; kind?: MonsterKind } | null;
  /** Smoothed positions of moving things (from the 2D layer's glide). */
  shown: (id: string) => { x: number; y: number; z?: number } | undefined;
  /** Real-world depth from the camera picture (lib/camdepth.ts): hides anything behind real things. */
  depth?: DepthFrame | null;
}

// Writes the real world's depth (from the camera depth model) into the depth buffer before anything is
// drawn, without touching the colours. Models behind a real wall then fail the depth test pixel by pixel.
// The depth picture is a few frames old, so each pixel is looked up through the camera pose it was taken
// with: turning your phone doesn't smear the walls across the screen.
const DEPTH_VS = `
out vec2 vUv;
void main() { vUv = uv; gl_Position = vec4(position.xy, 0.0, 1.0); }
`;
const DEPTH_FS = `
precision highp float;
in vec2 vUv;
out highp vec4 depthOut; // never shown: this pass writes depth only (colorWrite is off)
uniform sampler2D tex;
uniform vec3 r, u, f, cr, cu, cf;
uniform vec2 tanNow, tanThen;
uniform float p22, p32;
void main() {
  vec3 dir = f + (vUv.x * 2.0 - 1.0) * tanNow.x * r + (vUv.y * 2.0 - 1.0) * tanNow.y * u;
  float dc = dot(dir, cf);
  if (dc <= 0.05) discard;
  vec2 q = vec2(dot(dir, cr), dot(dir, cu)) / dc / tanThen * 0.5 + 0.5;
  if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) discard;
  float zc = texture(tex, vec2(q.x, 1.0 - q.y)).r;
  if (zc <= 0.0) discard;
  float z = zc / dc;
  z += 0.3 + z * 0.08; // the model's depth is soft: give things standing on the floor some room
  float ndc = (p22 * -z + p32) / z;
  gl_FragDepth = clamp(ndc * 0.5 + 0.5, 0.0, 1.0);
  depthOut = vec4(0.0);
}
`;

// ------------------------------------------------------------------ painted textures

function tex(w: number, h: number, paint: (c: CanvasRenderingContext2D, w: number, h: number) => void, color = true) {
  const c = document.createElement("canvas");
  c.width = w;
  c.height = h;
  paint(c.getContext("2d")!, w, h);
  const t = new THREE.CanvasTexture(c);
  if (color) t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function grime(c: CanvasRenderingContext2D, w: number, h: number, n = 300, a = 0.12) {
  for (let i = 0; i < n; i++) {
    c.fillStyle = `rgba(20,14,8,${Math.random() * a})`;
    c.beginPath();
    c.ellipse(Math.random() * w, Math.random() * h, 1 + Math.random() * w * 0.06, 1 + Math.random() * h * 0.04, Math.random() * 3, 0, Math.PI * 2);
    c.fill();
  }
}

function coinFace() {
  return tex(256, 256, (c) => {
    const g = c.createRadialGradient(110, 100, 10, 128, 128, 128);
    g.addColorStop(0, "#fff2b0");
    g.addColorStop(0.6, "#e8b53a");
    g.addColorStop(1, "#9a6a12");
    c.fillStyle = g;
    c.fillRect(0, 0, 256, 256);
    c.strokeStyle = "rgba(90,55,5,0.8)";
    c.lineWidth = 10;
    c.beginPath();
    c.arc(128, 128, 108, 0, Math.PI * 2);
    c.stroke();
    // embossed =) smiley
    c.fillStyle = "rgba(90,55,5,0.85)";
    c.font = "bold 120px Impact, sans-serif";
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.save();
    c.translate(128, 132);
    c.rotate(Math.PI / 2);
    c.fillText("=)", 0, 0);
    c.restore();
    for (let i = 0; i < 24; i++) {
      c.save();
      c.translate(128, 128);
      c.rotate((i / 24) * Math.PI * 2);
      c.fillRect(-2, -122, 4, 10);
      c.restore();
    }
  });
}

function batteryLabel() {
  return tex(256, 128, (c, w, h) => {
    c.fillStyle = "#111";
    c.fillRect(0, 0, w, h);
    c.fillStyle = "#2fd36b";
    c.fillRect(0, h * 0.62, w, h * 0.38);
    c.fillStyle = "#e8e8e8";
    c.font = "bold 30px Impact, sans-serif";
    c.textAlign = "center";
    for (const x of [w * 0.25, w * 0.75]) {
      c.fillText("FUN CELL", x, h * 0.42);
      c.fillStyle = "#111";
      c.fillText("⚡ 9V", x, h * 0.92);
      c.fillStyle = "#e8e8e8";
    }
    grime(c, w, h, 60, 0.25);
  });
}

function ticketTex() {
  return tex(256, 128, (c, w, h) => {
    c.fillStyle = "#f6cf45";
    c.fillRect(0, 0, w, h);
    c.strokeStyle = "#8a5a00";
    c.lineWidth = 6;
    c.strokeRect(10, 10, w - 20, h - 20);
    c.setLineDash([6, 6]);
    c.beginPath();
    c.moveTo(w * 0.72, 12);
    c.lineTo(w * 0.72, h - 12);
    c.stroke();
    c.fillStyle = "#6b3d00";
    c.font = "bold 34px Impact, sans-serif";
    c.textAlign = "center";
    c.fillText("ADMIT ONE", w * 0.38, h * 0.5);
    c.font = "bold 18px Impact, sans-serif";
    c.fillText("GOLDEN TICKET", w * 0.38, h * 0.78);
    c.font = "bold 40px Impact, sans-serif";
    c.fillText("★", w * 0.86, h * 0.64);
  });
}

function doorTex() {
  return tex(256, 512, (c, w, h) => {
    c.fillStyle = "#6f6a58";
    c.fillRect(0, 0, w, h);
    // panels
    c.strokeStyle = "rgba(0,0,0,0.35)";
    c.lineWidth = 6;
    c.strokeRect(30, 40, w - 60, h * 0.36);
    c.strokeRect(30, h * 0.5, w - 60, h * 0.42);
    // STAFF ONLY sign
    c.fillStyle = "#c9b458";
    c.fillRect(40, h * 0.2, w - 80, 70);
    c.fillStyle = "#3a1010";
    c.font = "bold 40px Impact, sans-serif";
    c.textAlign = "center";
    c.fillText("STAFF ONLY", w / 2, h * 0.2 + 50);
    // scuffs, kick marks, a balloon sticker
    grime(c, w, h, 400, 0.18);
    c.fillStyle = "rgba(20,15,10,0.35)";
    c.fillRect(0, h * 0.88, w, h * 0.12);
    c.fillStyle = "#ff4fa3";
    c.beginPath();
    c.ellipse(w * 0.75, h * 0.62, 14, 18, 0, 0, Math.PI * 2);
    c.fill();
  });
}

function awningTex() {
  return tex(256, 64, (c, w, h) => {
    for (let i = 0; i < 8; i++) {
      c.fillStyle = i % 2 ? "#e9e1c8" : "#c22a3c";
      c.fillRect((i * w) / 8, 0, w / 8, h);
    }
    grime(c, w, h, 120, 0.2);
  });
}

function signTex(text: string, bg: string, fg: string, w = 256, h = 64) {
  return tex(w, h, (c) => {
    c.fillStyle = bg;
    c.fillRect(0, 0, w, h);
    c.fillStyle = fg;
    c.font = `bold ${h * 0.7}px Impact, sans-serif`;
    c.textAlign = "center";
    c.textBaseline = "middle";
    c.fillText(text, w / 2, h * 0.54);
  });
}

function blobTex() {
  return tex(64, 64, (c) => {
    const g = c.createRadialGradient(32, 32, 0, 32, 32, 32);
    g.addColorStop(0, "rgba(0,0,0,0.75)");
    g.addColorStop(0.6, "rgba(0,0,0,0.3)");
    g.addColorStop(1, "rgba(0,0,0,0)");
    c.fillStyle = g;
    c.fillRect(0, 0, 64, 64);
  }, false);
}

function pillarTex() {
  return tex(4, 128, (c) => {
    const g = c.createLinearGradient(0, 0, 0, 128);
    g.addColorStop(0, "rgba(255,215,80,0)");
    g.addColorStop(1, "rgba(255,215,80,1)");
    c.fillStyle = g;
    c.fillRect(0, 0, 4, 128);
  });
}

// ------------------------------------------------------------------ the world

const MAX_COINS = 400;

export class World3D {
  readonly canvas: HTMLCanvasElement;
  private r: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(50, 1, 0.05, 140);
  private low: boolean;
  /** Dynamic resolution (HIGH): 0.65..1, set by the game loop from the measured frame time. */
  scale = 1;
  private hemi: THREE.HemisphereLight;
  private sun: THREE.DirectionalLight;
  private spot: THREE.SpotLight;
  private ground: THREE.Mesh;
  private blobMat: THREE.MeshBasicMaterial;
  private blobGeo = new THREE.PlaneGeometry(1, 1);
  // pools keyed by id
  private objs = new Map<string, { o: THREE.Object3D; used: boolean; kind: string }>();
  private coins: THREE.InstancedMesh;
  private coinShadows: THREE.InstancedMesh;
  private poopers = new Map<string, { p: Creature; seen: number; px: number; py: number }>();
  /** ghosts: a see-through sheet each (their own material, so each can fade by itself) */
  private ghosts = new Map<string, { g: THREE.Group; mat: THREE.MeshBasicMaterial; eyes: THREE.MeshBasicMaterial }>();
  private depthTex: THREE.DataTexture | null = null;
  private depthAt = -1;
  private depthMat = new THREE.ShaderMaterial({
    glslVersion: THREE.GLSL3,
    vertexShader: DEPTH_VS,
    fragmentShader: DEPTH_FS,
    uniforms: {
      tex: { value: null }, r: { value: new THREE.Vector3() }, u: { value: new THREE.Vector3() }, f: { value: new THREE.Vector3() },
      cr: { value: new THREE.Vector3() }, cu: { value: new THREE.Vector3() }, cf: { value: new THREE.Vector3() },
      tanNow: { value: new THREE.Vector2() }, tanThen: { value: new THREE.Vector2() }, p22: { value: 0 }, p32: { value: 0 },
    },
    colorWrite: false,
    depthWrite: true,
    depthTest: true,
    depthFunc: THREE.AlwaysDepth,
  });
  private depthQuad = new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.depthMat);
  private jumpP: Creature | null = null;
  private jumpV = new THREE.Vector3();
  private jumpKind: MonsterKind | null = null;
  private lvlSky = new THREE.Color();
  private blurMat: THREE.MeshBasicMaterial;
  private blurScene = new THREE.Scene();
  private blurCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
  private lastFwd: [number, number, number] | null = null;
  private turn = 0; // smoothed camera turn speed, rad/s
  /** Motion blur on/off (HIGH only; the game turns it off with LOW). */
  blur = true;
  /** follows the real room's brightness (Play.tsx samples the camera) */
  exposure = 1;
  private jumpRig = new THREE.Group();
  private jumpLight: THREE.PointLight;
  private jumpVeil: THREE.Mesh;
  private geo: Record<string, THREE.BufferGeometry> = {};
  private mat: Record<string, THREE.Material> = {};
  private streamerMats: THREE.Material[] = [];
  private flick = 1;
  private size = { w: 0, h: 0, dpr: 0 };
  /** true once every shader the game can need has been built */
  ready = false;
  // scratch objects, reused every frame (no garbage)
  private m4 = new THREE.Matrix4();
  private q = new THREE.Quaternion();
  private qFlat = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(1, 0, 0), -Math.PI / 2);
  private pos = new THREE.Vector3();
  private scl = new THREE.Vector3();
  private up = new THREE.Vector3(0, 1, 0);
  private skyDay = new THREE.Color("#fff3d1");
  private skyDark = new THREE.Color("#4a5a80");
  private ids = new Set<string>();
  private fwdV = new THREE.Vector3();

  static create(canvas: HTMLCanvasElement, low: boolean): World3D | null {
    try {
      return new World3D(canvas, low);
    } catch {
      return null; // no WebGL: the 2D drawings carry on
    }
  }

  private constructor(canvas: HTMLCanvasElement, low: boolean) {
    this.canvas = canvas;
    this.low = low;
    // HIGH keeps last frame's pixels so motion blur can fade them instead of clearing (see render()).
    this.r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: !low, powerPreference: "high-performance", premultipliedAlpha: true, preserveDrawingBuffer: !low });
    this.r.setClearColor(0x000000, 0);
    this.r.autoClear = false;
    // motion blur: one full-screen quad that multiplies what's already there by `keep` (colour and alpha alike,
    // so the premultiplied canvas stays valid). Then the new frame is drawn over the fading old one.
    this.blurMat = new THREE.MeshBasicMaterial({
      color: 0xffffff, transparent: true, opacity: 0, depthTest: false, depthWrite: false, toneMapped: false,
      blending: THREE.CustomBlending, blendEquation: THREE.AddEquation,
      blendSrc: THREE.ZeroFactor, blendDst: THREE.SrcAlphaFactor, blendSrcAlpha: THREE.ZeroFactor, blendDstAlpha: THREE.SrcAlphaFactor,
    });
    this.blurScene.add(new THREE.Mesh(new THREE.PlaneGeometry(2, 2), this.blurMat));
    this.r.toneMapping = THREE.ACESFilmicToneMapping;
    this.r.toneMappingExposure = 1.0;
    this.r.shadowMap.enabled = !low;
    // (PCFSoftShadowMap is gone from three.js: asking for it made three swap in PCF at the first shadow,
    // which rebuilt shaders mid-game. PCF is soft now anyway.)
    this.r.shadowMap.type = THREE.PCFShadowMap;
    this.cam.matrixAutoUpdate = false;
    this.scene.add(this.cam);

    // reflections for the metal and latex (a soft studio room, generated, no download)
    const pm = new THREE.PMREMGenerator(this.r);
    this.scene.environment = pm.fromScene(new RoomEnvironment(), 0.04).texture;
    pm.dispose();

    // fluorescent park lighting (lights on) + the flashlight (dark)
    this.hemi = new THREE.HemisphereLight("#fff3d1", "#4a3b22", 1.6);
    this.scene.add(this.hemi);
    this.sun = new THREE.DirectionalLight("#fff6e0", 1.4);
    this.sun.position.set(2, 10, 3);
    this.scene.add(this.sun);
    this.spot = new THREE.SpotLight("#ffe9bd", 0, 30, (LIGHT_CONE * 1.35 * Math.PI) / 180, 0.55, 1.1);
    this.spot.position.set(0.05, -0.08, 0);
    this.spot.target.position.set(0, -0.02, -1);
    this.spot.castShadow = !low; // fixed for the whole game (see the top of this file)
    this.spot.shadow.mapSize.set(512, 512);
    this.r.shadowMap.autoUpdate = false; // the shadow map is only redrawn while the flashlight is on
    this.spot.shadow.bias = -0.0005;
    this.spot.shadow.camera.near = 0.3;
    this.spot.shadow.camera.far = 30;
    this.cam.add(this.spot, this.spot.target);

    // invisible floor that only shows the shadows the flashlight casts
    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(80, 80), new THREE.ShadowMaterial({ opacity: 0.55 }));
    this.ground.rotation.x = -Math.PI / 2;
    this.ground.receiveShadow = true;
    this.ground.visible = false; // only while the flashlight casts shadows
    this.scene.add(this.ground);
    this.depthQuad.frustumCulled = false;
    this.depthQuad.renderOrder = -100; // before every model
    this.depthQuad.visible = false;
    this.scene.add(this.depthQuad);

    this.blobMat = new THREE.MeshBasicMaterial({ map: blobTex(), transparent: true, depthWrite: false, opacity: 0.8 });

    // shared geometry/materials
    const G = this.geo, M = this.mat;
    G.coin = new THREE.CylinderGeometry(0.1, 0.1, 0.016, low ? 18 : 32);
    G.coin.rotateX(Math.PI / 2); // face toward ±z
    const face = coinFace();
    M.coinEdge = new THREE.MeshStandardMaterial({ color: "#d9a531", metalness: 1, roughness: 0.3 });
    M.coinFace = new THREE.MeshStandardMaterial({ map: face, bumpMap: face, bumpScale: 2, metalness: 1, roughness: 0.28, color: "#ffffff" });
    this.coins = new THREE.InstancedMesh(G.coin, [M.coinEdge, M.coinFace, M.coinFace], MAX_COINS);
    this.coins.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    this.coins.count = 0;
    this.coins.frustumCulled = false;
    this.scene.add(this.coins);
    this.coinShadows = new THREE.InstancedMesh(this.blobGeo, this.blobMat, MAX_COINS);
    this.coinShadows.count = 0;
    this.coinShadows.frustumCulled = false;
    this.scene.add(this.coinShadows);

    G.batt = new THREE.CylinderGeometry(0.045, 0.045, 0.17, low ? 14 : 24);
    G.battCap = new THREE.CylinderGeometry(0.016, 0.016, 0.022, 10);
    M.batt = new THREE.MeshStandardMaterial({ map: batteryLabel(), roughness: 0.45, metalness: 0.2 });
    M.metal = new THREE.MeshStandardMaterial({ color: "#c8c8c8", metalness: 1, roughness: 0.25 });
    M.led = new THREE.MeshBasicMaterial({ color: "#3dff7a" });
    G.led = new THREE.SphereGeometry(0.008, 6, 6);

    G.ticket = new THREE.BoxGeometry(0.42, 0.21, 0.006);
    M.ticket = new THREE.MeshStandardMaterial({ map: ticketTex(), emissive: new THREE.Color("#ffcf40"), emissiveIntensity: 0.35, metalness: 0.3, roughness: 0.4 });
    G.pillar = new THREE.CylinderGeometry(0.09, 0.09, 30, 10, 1, true);
    G.pillar.translate(0, 15, 0);
    M.pillar = new THREE.MeshBasicMaterial({ map: pillarTex(), transparent: true, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide, opacity: 0.22 });

    M.frame = new THREE.MeshStandardMaterial({ color: "#3b352a", roughness: 0.7, metalness: 0.3 });
    M.door = new THREE.MeshStandardMaterial({ map: doorTex(), roughness: 0.8 });
    M.warm = new THREE.MeshBasicMaterial({ color: "#ffc36b" });
    M.lock = new THREE.MeshStandardMaterial({ color: "#c2a14a", metalness: 1, roughness: 0.35 });
    M.wood = new THREE.MeshStandardMaterial({ color: "#5a3a22", roughness: 0.85 });
    M.counter = new THREE.MeshStandardMaterial({ map: awningTex(), roughness: 0.8 });
    M.awning = new THREE.MeshStandardMaterial({ map: awningTex(), roughness: 0.7, side: THREE.DoubleSide });
    M.prizes = new THREE.MeshStandardMaterial({ map: signTex("PRIZES", "#1c1810", "#ffd23f"), emissive: new THREE.Color("#ffd23f"), emissiveIntensity: 0.25, emissiveMap: signTex("PRIZES", "#000", "#fff") });
    M.exitSign = new THREE.MeshBasicMaterial({ map: signTex("EXIT", "#0a2a14", "#7dffa8") });
    M.exitLight = new THREE.MeshBasicMaterial({ color: "#f4fff6" });
    M.coneP = new THREE.MeshStandardMaterial({ map: awningTex(), roughness: 0.6 });
    this.streamerMats = ["#ff4fa3", "#3fd0ff", "#ffd23f"].map((color) => new THREE.MeshStandardMaterial({ color, roughness: 0.6, side: THREE.DoubleSide }));

    // jumpscare rig: a Pooper bolted to the camera, a harsh light under its face, black behind it
    this.jumpLight = new THREE.PointLight("#ffd9c4", 0, 3, 1.4);
    this.jumpLight.position.set(0, -0.35, -0.2);
    this.jumpVeil = new THREE.Mesh(new THREE.PlaneGeometry(20, 20), new THREE.MeshBasicMaterial({ color: "#000", transparent: true, opacity: 0, depthWrite: false }));
    this.jumpVeil.position.z = -6;
    this.jumpVeil.visible = false;
    this.jumpRig.add(this.jumpLight, this.jumpVeil); // the rig (and its light) always stays "visible": see the top
    this.cam.add(this.jumpRig);

    pooperKit(low);
    this.warmUp();
  }

  /**
   * Build every shader the game can need now, while it loads, so nothing new has to be built in the
   * middle of play: one of everything (a Pooper, a battery, a ticket, a door, a booth, the exit, a popper)
   * is compiled out of sight with the lights exactly as they'll be all game, then thrown away.
   * Phones that can build shaders in the background (most) don't even pause the start screen.
   */
  private warmUp() {
    const warm = new THREE.Group();
    const p = new Pooper("#ff4fa3", 1, this.low);
    const lamps = new Headlights(2), stand = new ModelCreature("bacteria", 3);
    warm.add(p.root, this.makeBattery(), this.makeTicket(), this.makeDoor(), this.makeBooth(), this.makeLift(), this.makePopper(), this.makePiece(), this.makeCrystal(), this.makeMachine(), lamps.root, stand.root);
    // the monster models load in the background: build each one's shaders out of sight as soon as it's here
    const kindsOf: Record<string, ModelKind[]> = { bacteria: ["bacteria"], crawler: ["crawler"], runner: ["runner"], partygoer: ["guest", "clown"] };
    for (const file of ALL_MODEL_FILES)
      loadModel(file, () => {
        if (this.disposed) return;
        const made = (kindsOf[file] ?? []).map((k, i) => new ModelCreature(k, i + 1));
        const g = new THREE.Group();
        made.forEach((c) => g.add(c.root));
        g.visible = false;
        this.scene.add(g);
        const clean = () => {
          g.removeFromParent();
          made.forEach((c) => c.dispose());
        };
        try {
          this.r.compileAsync(this.scene, this.cam).then(clean, clean);
        } catch {
          clean();
        }
      });
    // the ghost's see-through materials (their own shader, so they must be built now too)
    warm.add(new THREE.Mesh(this.ghostBody(), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false })));
    warm.add(new THREE.Mesh(this.g("ghostEye", () => new THREE.SphereGeometry(0.06, 8, 6)), new THREE.MeshBasicMaterial({ transparent: true, depthWrite: false })));
    warm.visible = false; // compiled, never drawn
    this.scene.add(warm);
    const blur = this.blurScene;
    const done = () => {
      if (this.disposed) return; // rebuilt or left the game before the shaders were ready
      // the flashlight's shadow pass has shaders of its own, which only a real draw builds: draw the Pooper
      // once in front of the lens (lights at 0) and wipe it in the same moment, before the screen shows it
      if (!this.low) {
        try {
          this.cam.add(p.root); // in front of the lens wherever the camera points by now
          p.root.position.set(0, -1.6, -4);
          this.r.shadowMap.needsUpdate = true;
          this.r.render(this.scene, this.cam);
          this.r.clear();
        } catch {
          /* only a warm-up */
        }
      }
      warm.removeFromParent();
      p.dispose();
      stand.dispose();
      this.ready = true;
    };
    try {
      this.r.compile(blur, this.blurCam);
      this.r.compileAsync(this.scene, this.cam).then(done, done);
    } catch {
      done();
    }
  }

  /** A shape shared by every door / booth / exit / popper (made once, freed with the renderer). */
  private g<T extends THREE.BufferGeometry>(key: string, make: () => T): T {
    return (this.geo[key] ??= make()) as T;
  }

  /** Match the camera picture: same pose and lens as the 2D projection. */
  private syncCamera(b: CamBasis) {
    const { w, h } = b;
    // LOW draws the 3D layer at 0.6× and lets the browser stretch it: far fewer pixels to shade.
    // HIGH starts sharp and gives up resolution (down to 0.65×) whenever frames run long: see `scale`.
    const raw = Math.max(0.3, (this.low ? 1 : Math.min(1.5, devicePixelRatio || 1) * this.scale) * RES_K[perf.res]);
    const dpr = Math.round(raw * 20) / 20; // 0.05 steps, so small changes don't resize every frame
    if (w !== this.size.w || h !== this.size.h || dpr !== this.size.dpr) {
      this.size = { w, h, dpr };
      this.r.setPixelRatio(dpr);
      this.r.setSize(w, h, false);
    }
    this.cam.aspect = w / h;
    this.cam.fov = (2 * Math.atan(h / 2 / b.f) * 180) / Math.PI;
    this.cam.updateProjectionMatrix();
    const m = b.m;
    // basis rows are camera axes in game coords (x east, y north, z up) -> three (x, up, −north)
    this.cam.matrix.set(
      m[0], m[3], m[6], 0,
      m[2], m[5], m[8], b.eye,
      -m[1], -m[4], -m[7], 0,
      0, 0, 0, 1,
    );
    this.cam.matrixWorldNeedsUpdate = true;
  }

  private slot<T extends THREE.Object3D>(id: string, kind: string, make: () => T): T {
    let e = this.objs.get(id);
    if (e && e.kind !== kind) {
      e.o.removeFromParent();
      e = undefined;
    }
    if (!e) {
      e = { o: make(), used: true, kind };
      this.scene.add(e.o);
      this.objs.set(id, e);
    }
    e.used = true;
    e.o.visible = true;
    return e.o as T;
  }

  private blob(size: number, opacity = 1) {
    const b = new THREE.Mesh(this.blobGeo, this.blobMat);
    b.rotation.x = -Math.PI / 2;
    b.position.y = 0.005;
    b.scale.setScalar(size);
    b.renderOrder = -1;
    (b.userData as { op?: number }).op = opacity;
    return b;
  }

  private makeBattery() {
    const g = new THREE.Group();
    const body = new THREE.Mesh(this.geo.batt, this.mat.batt);
    body.position.y = 0.085;
    const cap = new THREE.Mesh(this.geo.battCap, this.mat.metal);
    cap.position.y = 0.18;
    const led = new THREE.Mesh(this.geo.led, this.mat.led);
    led.position.set(0, 0.14, 0.045);
    led.name = "led";
    const spin = new THREE.Group();
    spin.name = "spin";
    spin.add(body, cap, led);
    spin.position.y = 0.4;
    spin.scale.setScalar(1.8); // game-sized: easy to spot across a room
    g.add(spin, this.blob(0.45));
    return g;
  }

  private makeTicket() {
    const g = new THREE.Group();
    const card = new THREE.Mesh(this.geo.ticket, this.mat.ticket);
    card.position.y = 1.0;
    card.name = "spin";
    const pillar = new THREE.Mesh(this.geo.pillar, this.mat.pillar);
    g.add(card, pillar);
    return g;
  }

  private makeDoor() {
    const g = new THREE.Group();
    const F = this.mat.frame;
    const post = this.g("doorPost", () => new THREE.BoxGeometry(0.1, 2.2, 0.14));
    for (const x of [-0.55, 0.55]) {
      const p = new THREE.Mesh(post, F);
      p.position.set(x, 1.1, 0);
      g.add(p);
    }
    const top = new THREE.Mesh(this.g("doorTop", () => new THREE.BoxGeometry(1.2, 0.12, 0.14)), F);
    top.position.y = 2.2;
    g.add(top);
    // the room beyond: warm light when it's open
    const inside = new THREE.Mesh(this.g("doorIn", () => new THREE.PlaneGeometry(1.0, 2.14)), this.mat.warm);
    inside.position.set(0, 1.07, -0.05);
    inside.name = "inside";
    g.add(inside);
    // the door, hinged on the left
    const hinge = new THREE.Group();
    hinge.position.set(-0.5, 0, 0.02);
    hinge.name = "hinge";
    const panel = new THREE.Mesh(this.g("doorPanel", () => new THREE.BoxGeometry(1.0, 2.14, 0.05)), this.mat.door);
    panel.position.set(0.5, 1.07, 0);
    hinge.add(panel);
    const knob = new THREE.Mesh(this.g("knob", () => new THREE.SphereGeometry(0.035, 10, 8)), this.mat.lock);
    knob.position.set(0.88, 1.0, 0.05);
    hinge.add(knob);
    // padlock + hasp
    const lock = new THREE.Group();
    lock.name = "lock";
    const body = new THREE.Mesh(this.g("lockBody", () => new THREE.BoxGeometry(0.09, 0.08, 0.035)), this.mat.lock);
    const shackle = new THREE.Mesh(this.g("shackle", () => new THREE.TorusGeometry(0.03, 0.007, 6, 12, Math.PI)), this.mat.metal);
    shackle.position.y = 0.04;
    lock.add(body, shackle);
    lock.position.set(0.88, 1.15, 0.07);
    hinge.add(lock);
    g.add(hinge, this.blob(1.6, 0.7));
    return g;
  }

  private makeBooth() {
    const g = new THREE.Group();
    const counter = new THREE.Mesh(this.g("counter", () => new THREE.BoxGeometry(1.6, 1.0, 0.6)), this.mat.counter);
    counter.position.y = 0.5;
    g.add(counter);
    const top = new THREE.Mesh(this.g("counterTop", () => new THREE.BoxGeometry(1.7, 0.05, 0.7)), this.mat.wood);
    top.position.y = 1.02;
    g.add(top);
    const postG = this.g("boothPost", () => new THREE.CylinderGeometry(0.03, 0.03, 2.3, 8));
    for (const x of [-0.78, 0.78])
      for (const z of [-0.28, 0.28]) {
        const p = new THREE.Mesh(postG, this.mat.wood);
        p.position.set(x, 1.15, z);
        g.add(p);
      }
    // sloped striped awning with a scalloped edge
    const aw = new THREE.Mesh(this.g("awning", () => new THREE.PlaneGeometry(1.8, 0.95)), this.mat.awning);
    aw.position.set(0, 2.25, 0.12);
    aw.rotation.x = -1.05;
    g.add(aw);
    const scG = this.g("scallop", () => new THREE.CircleGeometry(0.1, 10, Math.PI, Math.PI));
    for (let i = 0; i < 9; i++) {
      const sc = new THREE.Mesh(scG, this.mat.awning);
      sc.position.set(-0.8 + i * 0.2, 2.01, 0.53);
      g.add(sc);
    }
    const sign = new THREE.Mesh(this.g("prizes", () => new THREE.PlaneGeometry(1.0, 0.25)), this.mat.prizes);
    sign.position.set(0, 2.5, 0.02);
    g.add(sign);
    // a few sad prize balloons tied to the counter
    const cols = ["#ff4fa3", "#3fd0ff", "#ffd23f"];
    cols.forEach((c, i) => {
      const b = new THREE.Mesh(this.g("balloon", () => new THREE.SphereGeometry(0.12, 12, 10)), (this.mat[`bal${c}`] ??= new THREE.MeshStandardMaterial({ color: c, roughness: 0.3 })));
      b.scale.y = 1.2;
      b.position.set(-0.6 + i * 0.12, 1.9 + i * 0.12, 0.3);
      b.name = "bal";
      g.add(b);
    });
    g.add(this.blob(2.2, 0.6));
    return g;
  }

  /**
   * The Lift: a steel frame with two sliding doors, a floor indicator above and a call lamp.
   * Inside: a warm, slightly too bright car. It's where every level starts and ends.
   */
  private makeLift() {
    // the Lift spot is the middle of the car; the doors are in front of it (local +z), the back wall behind
    const g = new THREE.Group();
    const steel = (this.mat.liftSteel ??= new THREE.MeshStandardMaterial({ color: "#8d9096", metalness: 1, roughness: 0.32 }));
    const frame = (this.mat.liftFrame ??= new THREE.MeshStandardMaterial({ color: "#2a2b2e", metalness: 0.6, roughness: 0.5 }));
    const wall = (this.mat.liftWall ??= new THREE.MeshStandardMaterial({ color: "#6e5a3c", roughness: 0.7, metalness: 0.2, side: THREE.DoubleSide }));
    const panel = (this.mat.liftPanel ??= new THREE.MeshBasicMaterial({ color: "#fff1cc" }));
    this.mat.liftGo ??= new THREE.MeshBasicMaterial({ color: "#4dff88" });
    this.mat.liftStop ??= new THREE.MeshBasicMaterial({ color: "#ff4030" });
    const F = 0.75; // the doors' distance in front of the spot
    const post = this.g("liftPost", () => new THREE.BoxGeometry(0.16, 2.3, 0.22));
    for (const x of [-0.88, 0.88]) {
      const p = new THREE.Mesh(post, frame);
      p.position.set(x, 1.15, F);
      g.add(p);
    }
    const top = new THREE.Mesh(this.g("liftTop", () => new THREE.BoxGeometry(1.92, 0.4, 0.22)), frame);
    top.position.set(0, 2.5, F);
    g.add(top);
    // the car: back and side walls, a ceiling light; you stand in it at the start of every level
    const sideG = this.g("liftSide", () => new THREE.PlaneGeometry(1.6, 2.3));
    for (const x of [-0.8, 0.8]) {
      const sd = new THREE.Mesh(sideG, wall);
      sd.rotation.y = Math.PI / 2;
      sd.position.set(x, 1.15, F - 0.8);
      g.add(sd);
    }
    const backW = new THREE.Mesh(this.g("liftBack", () => new THREE.PlaneGeometry(1.6, 2.3)), wall);
    backW.position.set(0, 1.15, F - 1.6);
    g.add(backW);
    const light = new THREE.Mesh(this.g("liftLight", () => new THREE.PlaneGeometry(0.8, 0.5).rotateX(Math.PI / 2)), panel);
    light.position.set(0, 2.29, F - 0.8);
    g.add(light);
    // the doors (slide sideways: see render)
    const doorG = this.g("liftDoor", () => new THREE.BoxGeometry(0.8, 2.2, 0.05));
    for (const [name, x] of [["doorL", -0.4], ["doorR", 0.4]] as const) {
      const d = new THREE.Mesh(doorG, steel);
      d.name = name;
      d.position.set(x, 1.1, F + 0.02);
      g.add(d);
    }
    // the floor counter above the doors, and the call lamp beside them (both outside)
    const floor = new THREE.Mesh(this.g("liftFloorSign", () => new THREE.PlaneGeometry(0.34, 0.26)), this.floorMat(0));
    floor.name = "floor";
    floor.position.set(0, 2.5, F + 0.115);
    g.add(floor);
    const plate = new THREE.Mesh(this.g("liftPlate", () => new THREE.BoxGeometry(0.14, 0.3, 0.02)), steel);
    plate.position.set(1.08, 1.2, F);
    const lamp = new THREE.Mesh(this.g("liftLamp", () => new THREE.CircleGeometry(0.05, 16)), this.mat.liftStop);
    lamp.name = "lamp";
    lamp.position.set(0, 0, 0.012);
    plate.add(lamp);
    g.add(plate);
    g.add(this.blob(2.6, 0.5));
    return g;
  }

  /** The Lift's floor counter showing a level number (a texture per level, made once). */
  private floorMat(level: number) {
    return (this.mat[`floor${level}`] ??= new THREE.MeshBasicMaterial({ map: signTex(String(level), "#140604", "#ff5a3a", 128, 96) }));
  }

  /** Level 0: half of a torn golden ticket hanging in the air. */
  private makePiece() {
    const g = new THREE.Group();
    const card = new THREE.Mesh(this.g("piece", () => new THREE.BoxGeometry(0.22, 0.2, 0.006)), this.mat.ticket);
    card.name = "spin";
    card.position.y = 0.9;
    card.rotation.z = 0.3;
    g.add(card, this.blob(0.4, 0.5));
    return g;
  }

  /** Level 1: a glowing crystal growing out of the floor (only seen with the flashlight off). */
  private makeCrystal() {
    const g = new THREE.Group();
    const mat = (this.mat.crystal ??= new THREE.MeshBasicMaterial({ color: "#7affe6" }));
    const halo = (this.mat.crystalHalo ??= new THREE.MeshBasicMaterial({ color: "#2affd0", transparent: true, opacity: 0.18, blending: THREE.AdditiveBlending, depthWrite: false }));
    const spin = new THREE.Group();
    spin.name = "spin";
    const big = new THREE.Mesh(this.g("crystal", () => new THREE.OctahedronGeometry(0.16, 0).scale(0.7, 1.6, 0.7)), mat);
    spin.add(big);
    for (let i = 0; i < 3; i++) {
      const sm = new THREE.Mesh(this.g("crystal", () => new THREE.OctahedronGeometry(0.16, 0).scale(0.7, 1.6, 0.7)), mat);
      sm.scale.setScalar(0.45);
      sm.position.set(Math.sin(i * 2.1) * 0.14, -0.15, Math.cos(i * 2.1) * 0.14);
      sm.rotation.set(Math.sin(i) * 0.6, 0, Math.cos(i) * 0.6);
      spin.add(sm);
    }
    const glow = new THREE.Mesh(this.g("crystalHalo", () => new THREE.SphereGeometry(0.45, 12, 8)), halo);
    spin.add(glow);
    g.add(spin);
    return g;
  }

  /** Level 2: a car park pay machine. */
  private makeMachine() {
    const g = new THREE.Group();
    const body = (this.mat.machine ??= new THREE.MeshStandardMaterial({ color: "#c8a21c", roughness: 0.55, metalness: 0.3 }));
    this.mat.machineOn ??= new THREE.MeshBasicMaterial({ map: signTex("PAY HERE", "#061a08", "#6aff8a", 256, 128) });
    this.mat.machineOff ??= new THREE.MeshBasicMaterial({ color: "#050805" });
    const box = new THREE.Mesh(this.g("machineBox", () => new THREE.BoxGeometry(0.55, 1.55, 0.4)), body);
    box.position.y = 0.775;
    g.add(box);
    const hood = new THREE.Mesh(this.g("machineHood", () => new THREE.BoxGeometry(0.6, 0.08, 0.5)), this.mat.frame);
    hood.position.set(0, 1.58, 0.03);
    g.add(hood);
    const screen = new THREE.Mesh(this.g("machineScreen", () => new THREE.PlaneGeometry(0.36, 0.18)), this.mat.machineOn);
    screen.name = "screen";
    screen.position.set(0, 1.25, 0.201);
    g.add(screen);
    const slot = new THREE.Mesh(this.g("machineSlot", () => new THREE.BoxGeometry(0.2, 0.03, 0.02)), this.mat.frame);
    slot.position.set(0, 0.95, 0.205);
    const tray = new THREE.Mesh(this.g("machineTray", () => new THREE.BoxGeometry(0.26, 0.1, 0.06)), this.mat.metal);
    tray.position.set(0, 0.55, 0.22);
    g.add(slot, tray, this.blob(0.9, 0.6));
    return g;
  }

  private makePopper() {
    const g = new THREE.Group();
    const cone = new THREE.Mesh(this.g("popCone", () => new THREE.ConeGeometry(0.05, 0.2, 14, 1, true)), this.mat.coneP);
    cone.rotation.z = Math.PI / 2 + 0.25;
    cone.position.set(0, 0.05, 0);
    g.add(cone);
    // streamers spilled across the floor
    const S = this.streamerMats;
    for (let i = 0; i < 6; i++) {
      const tubeG = this.g(`streamer${i}`, () => {
        const pts: THREE.Vector3[] = [];
        const a = (i - 2.5) * 0.25;
        for (let k = 0; k < 8; k++) pts.push(new THREE.Vector3(-0.1 - k * 0.06 * Math.cos(a), 0.01 + Math.sin(k * 1.3 + i) * 0.015 + (k === 0 ? 0.04 : 0), k * 0.06 * Math.sin(a) + Math.sin(k + i) * 0.03));
        return new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 16, 0.006, 4);
      });
      const tube = new THREE.Mesh(tubeG, S[i % 3]);
      g.add(tube);
    }
    g.add(this.blob(0.5, 0.6));
    return g;
  }

  /** Yaw so the object's +z faces the point (dx, dz) in three coords. */
  private faceToward(o: THREE.Object3D, fromX: number, fromZ: number, toX: number, toZ: number) {
    o.rotation.y = Math.atan2(toX - fromX, toZ - fromZ);
  }

  render(F: Frame3D) {
    const { basis: b, s, t, dt } = F;
    const me = b.me;
    this.syncCamera(b);
    for (const e of this.objs.values()) e.used = false;
    // game -> three: x = gx - me.x, z = -(gy - me.y)
    const mx = me.x, my = me.y;
    const reach = 24 * Math.max(scaleOf(s.settings.radius), 0.5);

    // ---- lighting for the moment
    this.r.toneMappingExposure += (this.exposure - this.r.toneMappingExposure) * Math.min(1, dt * 2);
    const flicker = s.phase === "flicker";
    if (flicker && Math.random() < 0.12) this.flick = Math.random() < 0.4 ? 0.05 : 0.6 + Math.random() * 0.5;
    if (!flicker) this.flick = 1;
    const LV = levelOf(s.level);
    // some levels are never fully dark: Level 0's dying fluorescents, Level 2's sodium lamps, Level 4's emergency lights
    const glowK = [0.3, 0, 0.14, 0, 0.1][LV.n] ?? 0;
    const dayK = F.dark ? glowK : flicker ? this.flick : s.phase === "won" || s.phase === "lost" ? 0.8 : 1;
    this.hemi.intensity = 0.025 + 0.875 * dayK;
    this.lvlSky.set(LV.theme.sky);
    this.hemi.color.copy(F.dark ? (LV.n === 3 ? this.skyDark : this.lvlSky) : this.skyDay);
    this.sun.intensity = 1.0 * dayK;
    this.scene.environmentIntensity = 0.015 + 0.6 * dayK;
    const flash = F.dark && F.flashOn ? F.beam : 0;
    this.spot.intensity = flash * 9;
    this.spot.distance = reach * 1.25;
    // shadows only while the flashlight shines: redraw the shadow map and show the floor that catches them
    const shadows = !this.low && flash > 0;
    this.r.shadowMap.needsUpdate = shadows;
    this.ground.visible = shadows;
    this.blobMat.opacity = 0.25 + 0.6 * Math.max(dayK, flash * 0.8);
    const ledOn = Math.sin(t * 5) > 0 ? 1 : 0.25;
    (this.mat.led as THREE.MeshBasicMaterial).color.setRGB(0.24 * ledOn, ledOn, 0.48 * ledOn);
    const kit = pooperKit(this.low);
    kit.mats.head.emissiveIntensity = F.dark ? 0.9 : 0;

    // ---- coins (instanced)
    const { m4, q, pos, scl, up } = this;
    let nc = 0;
    for (const it of s.items) {
      const x = it.x - mx, z = my - it.y;
      const d = Math.hypot(x, z);
      if (it.kind === "coin" || it.kind === "bigcoin") {
        if (d > 22 || nc >= MAX_COINS) continue;
        const big = it.kind === "bigcoin";
        const ph = (it.id.charCodeAt(it.id.length - 1) || 0) * 0.7;
        const k = big ? 2.1 : 1.3;
        pos.set(x, (it.z ?? 0) + 0.32 * k + Math.sin(t * 2 + ph) * 0.03, z);
        q.setFromAxisAngle(up, t * 2.2 + ph);
        scl.setScalar(k);
        this.coins.setMatrixAt(nc, m4.compose(pos, q, scl));
        pos.y = (it.z ?? 0) + 0.004;
        scl.setScalar(0.26 * k);
        this.coinShadows.setMatrixAt(nc, m4.compose(pos, this.qFlat, scl));
        nc++;
        continue;
      }
      if (it.kind === "battery") {
        if (d > 32) continue;
        const g = this.slot(it.id, "battery", () => this.makeBattery());
        g.position.set(x, it.z ?? 0, z);
        const spin = g.getObjectByName("spin")!;
        spin.rotation.y = t * 1.5;
        spin.rotation.z = 0.25;
        spin.position.y = 0.4 + Math.sin(t * 2.4) * 0.04;
      } else if (it.kind === "ticket") {
        if (d > 80) continue;
        const g = this.slot(it.id, "ticket", () => this.makeTicket());
        g.position.set(x, it.z ?? 0, z);
        const card = g.getObjectByName("spin")!;
        card.rotation.y = t * 1.2;
        card.position.y = 1.0 + Math.sin(t * 1.7) * 0.06;
      } else if (it.kind === "piece") {
        if (d > 30) continue;
        const g = this.slot(it.id, "piece", () => this.makePiece());
        g.position.set(x, it.z ?? 0, z);
        const card = g.getObjectByName("spin")!;
        // it hangs in the air and shivers with the hum
        card.rotation.y = t * 0.6 + Math.sin(t * 31) * 0.05;
        card.position.y = 0.9 + Math.sin(t * 1.3) * 0.05;
      } else if (it.kind === "crystal") {
        // a crystal only glows while your flashlight is off
        if (d > 30 || F.flashOn) continue;
        const g = this.slot(it.id, "crystal", () => this.makeCrystal());
        g.position.set(x, it.z ?? 0, z);
        const c = g.getObjectByName("spin")!;
        c.rotation.y = t * 0.5;
        c.position.y = 0.35 + Math.sin(t * 1.1) * 0.03;
      }
    }
    this.coins.count = nc;
    this.coinShadows.count = nc;
    this.coins.instanceMatrix.needsUpdate = true;
    this.coinShadows.instanceMatrix.needsUpdate = true;

    // ---- rooms, booths, exit: face back toward the start spot, where everyone came from
    const ox = -mx, oz = my; // the start spot (0, 0)
    for (const r of s.rooms) {
      const x = r.x - mx, z = my - r.y;
      if (Math.hypot(x, z) > 90) continue;
      const g = this.slot(r.id, "door", () => this.makeDoor());
      g.position.set(x, r.z ?? 0, z);
      this.faceToward(g, x, z, ox, oz);
      const hinge = g.getObjectByName("hinge")!;
      const open = r.unlocked ? -1.9 : 0;
      hinge.rotation.y += (open - hinge.rotation.y) * Math.min(1, dt * 2);
      g.getObjectByName("lock")!.visible = !r.unlocked;
      g.getObjectByName("inside")!.visible = r.unlocked;
    }
    for (const bo of s.booths) {
      const x = bo.x - mx, z = my - bo.y;
      if (Math.hypot(x, z) > 90) continue;
      if (bo.kind === "pay") {
        const g = this.slot(bo.id, "machine", () => this.makeMachine());
        g.position.set(x, bo.z ?? 0, z);
        this.faceToward(g, x, z, ox, oz);
        const scr = g.getObjectByName("screen") as THREE.Mesh;
        scr.material = bo.used ? this.mat.machineOff : Math.sin(t * 3) > -0.6 ? this.mat.machineOn : this.mat.machineOff;
        continue;
      }
      const g = this.slot(bo.id, "booth", () => this.makeBooth());
      g.position.set(x, bo.z ?? 0, z);
      this.faceToward(g, x, z, ox, oz);
      g.children.forEach((c, i) => {
        if (c.name === "bal") c.position.x += Math.sin(t * 0.8 + i) * 0.0008;
      });
    }
    // the Lift: always there, the middle of the map (home). Its doors always stand open: you can get back
    // in any time to hide (it's a safe room); the lamp goes green once it can take you up.
    if (s.lift && s.phase !== "mapping") {
      const L = s.lift;
      const x = L.x - mx, z = my - L.y;
      const g = this.slot("lift", "lift", () => this.makeLift());
      g.position.set(x, L.z ?? 0, z);
      // the doors face the landmark everyone aims at (north) on the start spot; a Lift moved while mapping
      // faces back toward the start spot
      const far = Math.hypot(L.x, L.y) > 1;
      g.rotation.y = far ? Math.atan2(-L.x, L.y) : Math.PI;
      const open = s.phase === "lift" ? 0 : 1;
      for (const side of ["doorL", "doorR"]) {
        const d = g.getObjectByName(side)!;
        const want = (side === "doorL" ? -1 : 1) * (0.28 + 0.52 * open);
        d.position.x += (want - d.position.x) * Math.min(1, dt * 1.5);
      }
      const lamp = g.getObjectByName("lamp") as THREE.Mesh;
      lamp.material = s.exit ? this.mat.liftGo : this.mat.liftStop;
      const fl = g.getObjectByName("floor") as THREE.Mesh;
      fl.material = this.floorMat(s.level);
    }
    s.decoys.forEach((dc, i) => {
      const x = dc.x - mx, z = my - dc.y;
      const g = this.slot(`decoy${i}`, "popper", () => this.makePopper());
      g.position.set(x, 0, z);
      g.rotation.y = i * 1.7;
    });

    // ---- Party Poopers: only in the dark
    const seen = this.ids;
    seen.clear();
    let nearest: Creature | null = null;
    let nearD = 1e9;
    if (s.phase === "dark") {
      const fwd = this.cam.getWorldDirection(this.fwdV);
      for (const mo of s.monsters) {
        if (mo.state === "popped" || mo.state === "away") continue;
        const at = F.shown(mo.id) ?? mo;
        const x = at.x - mx, z = my - at.y;
        const d = Math.hypot(x, z);
        if (d > 40) continue;
        seen.add(mo.id);
        if (mo.kind === "ghost") {
          this.placeGhost(mo.id, mo.tint, x, z, at.z ?? 0, d, t, F, fwd);
          continue;
        }
        let e = this.poopers.get(mo.id);
        if (!e) {
          const seed = mo.id.charCodeAt(mo.id.length - 1) || 1;
          const p = makeCreature(mo.kind, seed) ?? new Pooper(mo.tint, seed, this.low);
          this.scene.add(p.root);
          e = { p, seen: t, px: x, py: z };
          this.poopers.set(mo.id, e);
        }
        if (d < nearD) {
          nearD = d;
          nearest = e.p;
        }
        const moved = Math.hypot(x - e.px, z - e.py);
        e.px = x;
        e.py = z;
        const root = e.p.root;
        root.visible = true;
        root.position.set(x, at.z ?? 0, z);
        const toCam = Math.atan2(-x, -z);
        const hunting = mo.state === "hunt";
        const faceMe = hunting || mo.state === "lit" || mo.grab > 0;
        const walkYaw = Math.PI - (mo.facing * Math.PI) / 180;
        const want = faceMe ? toCam : walkYaw;
        let dy = want - root.rotation.y;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        root.rotation.y += dy * Math.min(1, dt * (faceMe ? 6 : 2.5));
        let look = toCam - root.rotation.y;
        look = Math.atan2(Math.sin(look), Math.cos(look));
        e.p.pose({
          t, dt,
          moving: mo.state !== "lit" && moved > 0.002,
          hunting,
          lit: Math.min(1, mo.lit / POP_TIME),
          grab: Math.min(1, mo.grab / GRAB_TIME),
          look,
          notice: hunting || d < 9 ? 1 : d < 16 ? 0.5 : 0,
          state: mo.state,
        });
      }
    }
    // only the nearest one casts a real shadow from the flashlight (one extra pass, not one per monster)
    for (const e of this.poopers.values()) e.p.setShadows(!this.low && e.p === nearest);
    for (const [id, e] of this.poopers) {
      if (!seen.has(id)) {
        e.p.root.visible = false;
        if (s.phase !== "dark") {
          e.p.dispose();
          this.poopers.delete(id);
        }
      }
    }

    for (const [id, gh] of this.ghosts) {
      if (!seen.has(id)) {
        gh.g.removeFromParent();
        gh.mat.dispose();
        gh.eyes.dispose();
        this.ghosts.delete(id);
      }
    }

    // ---- the jumpscare: it's right in front of the lens
    const jump = F.jump;
    const je = jump ? t - jump.at : 99;
    if (jump && je < 1.6) {
      const kind = jump.kind ?? "guest";
      if (this.jumpP && this.jumpKind !== kind) {
        this.jumpP.dispose();
        this.jumpP = null;
      }
      if (!this.jumpP) {
        this.jumpP = kind === "ghost" ? new Pooper(jump.tint, 3, this.low) : makeCreature(kind, 3) ?? new Pooper(jump.tint, 3, this.low);
        this.jumpKind = kind;
        this.jumpRig.add(this.jumpP.root);
      }
      const grow = Math.min(1, je / 0.3);
      const fade = je < 0.9 ? 1 : Math.max(0, 1 - (je - 0.9) / 0.7);
      // each one's face height above the floor: its face ends up ~0.5 m in front of the lens
      const faceY = faceHeight(kind);
      const back = kind === "headlights" ? 1.3 : kind === "crawler" ? 1.05 : 0.95;
      const distM = back + 2.4 * Math.pow(1 - grow, 3);
      const shake = (1 - grow * 0.4) * 0.03;
      this.jumpP.root.rotation.set(0, 0, 0);
      this.jumpP.root.scale.setScalar(1);
      // it lunges at you (the models run at you; the Crawler is scariest just as it is)
      this.jumpP.pose({ t, dt, moving: kind !== "crawler", hunting: true, lit: 0, grab: 0.9, look: 0, notice: 1, noBlow: true, state: "hunt" });
      // put its face right in front of the lens: where its head really is in this frame of its animation
      // (the Bacteria's head juts a long way forward), or else its usual face height
      const head = this.jumpP.headAt?.(this.jumpV);
      const hx = head ? head.x : 0, hy = head ? head.y : faceY, hz = head ? head.z : 0;
      const sx = (Math.random() - 0.5) * shake, sy = (Math.random() - 0.5) * shake;
      this.jumpP.root.position.set(sx - hx, sy - hy, -(head ? distM - back + 0.55 : distM) - hz);
      this.jumpVeil.visible = fade > 0.02;
      this.jumpLight.intensity = (2.2 + Math.random() * 1.6) * fade;
      const veil = this.jumpVeil.material as THREE.MeshBasicMaterial;
      veil.opacity = 0.85 * fade;
      // a black thing needs a bright wash behind it: the Bacteria lunges out of a flash of sick yellow light
      veil.color.set(kind === "bacteria" ? (je < 0.12 || Math.random() < 0.15 ? "#fff3b0" : "#c9b45a") : "#000");
      this.jumpP.root.visible = fade > 0.15;
      kit.mats.head.emissiveIntensity = Math.max(kit.mats.head.emissiveIntensity, 0.4);
    } else {
      this.jumpVeil.visible = false;
      this.jumpLight.intensity = 0; // dimmed, never removed (see the top of this file)
      if (this.jumpP) this.jumpP.root.visible = false;
      if (this.jumpP && je > 2) {
        this.jumpP.dispose();
        this.jumpP = null;
      }
    }

    // ---- recycle what isn't in range any more
    let live: Set<string> | null = null;
    for (const [id, e] of this.objs) {
      if (!e.used) {
        e.o.visible = false;
        if (!live) {
          live = this.ids;
          live.clear();
          for (const i of s.items) live.add(i.id);
          for (const r of s.rooms) live.add(r.id);
          for (const x of s.booths) live.add(x.id);
        }
        // gone from the game: take it out (its shapes and materials are shared, so nothing to free)
        if (!live.has(id) && id !== "lift" && !id.startsWith("decoy")) {
          e.o.removeFromParent();
          this.objs.delete(id);
        }
      }
    }

    // ---- motion blur (HIGH): the faster the camera turns, the longer the trail. Strong during the jumpscare rush.
    const fwd: [number, number, number] = [b.m[6], b.m[7], b.m[8]];
    if (this.lastFwd && dt > 0) {
      const d = fwd[0] * this.lastFwd[0] + fwd[1] * this.lastFwd[1] + fwd[2] * this.lastFwd[2];
      const w = Math.acos(Math.min(1, Math.max(-1, d))) / Math.max(dt, 1 / 120);
      this.turn += (w - this.turn) * Math.min(1, dt * 12);
    }
    this.lastFwd = fwd;
    const jb = F.jump ? t - F.jump.at : 9;
    // starts at a slow look-around (~30°/s), full trail at a quick head turn (~170°/s)
    let keep = Math.min(0.6, Math.max(0, (this.turn - 0.5) / 2.5) * 0.6);
    if (jb < 0.5) keep = Math.max(keep, 0.55 * (1 - jb / 0.5));
    if (this.low || !this.blur || keep < 0.03) {
      this.r.clear();
    } else {
      this.blurMat.opacity = keep;
      this.r.render(this.blurScene, this.blurCam);
      this.r.clearDepth();
      this.r.clearStencil();
    }
    this.updateDepth(F);
    this.r.render(this.scene, this.cam);
  }

  /**
   * A ghost: a pale see-through sheet with two eye holes, floating a little. Visible exactly where the 2D
   * drawing shows it (lib/ghost.ts): in the flashlight beam, or a faint shiver up close.
   */
  /** the ghost's sheet: a bell shape, turned on a lathe (shared by every ghost) */
  private ghostBody() {
    return this.g("ghostBody", () => new THREE.LatheGeometry(new THREE.SplineCurve([
      new THREE.Vector2(0.001, 0), new THREE.Vector2(0.3, 0.02), new THREE.Vector2(0.33, 0.35),
      new THREE.Vector2(0.3, 0.7), new THREE.Vector2(0.2, 0.92), new THREE.Vector2(0.001, 1.02),
    ]).getPoints(16), this.low ? 12 : 20));
  }

  private placeGhost(id: string, tint: string, x: number, z: number, y: number, d: number, t: number, F: Frame3D, fwd: THREE.Vector3) {
    let e = this.ghosts.get(id);
    if (!e) {
      const g = new THREE.Group();
      const mat = new THREE.MeshBasicMaterial({ color: "#e8f0ff", transparent: true, opacity: 0, depthWrite: false });
      const eyeMat = new THREE.MeshBasicMaterial({ color: "#141828", transparent: true, opacity: 0, depthWrite: false });
      const body = new THREE.Mesh(this.ghostBody(), mat);
      body.scale.set(1, 1, 0.8);
      g.add(body);
      for (const ex of [-0.12, 0.12]) {
        const eye = new THREE.Mesh(this.g("ghostEye", () => new THREE.SphereGeometry(0.06, 8, 6)), eyeMat);
        eye.position.set(ex, 0.74, 0.22);
        eye.scale.set(1, 1.4, 0.5);
        g.add(eye);
      }
      this.scene.add(g);
      e = { g, mat, eyes: eyeMat };
      this.ghosts.set(id, e);
    }
    const { g, mat, eyes } = e;
    g.visible = true;
    g.position.set(x, y + 0.2 + Math.sin(t * 1.6 + id.length) * 0.08, z);
    // face the camera, a little sway
    g.rotation.y = Math.atan2(-x, -z) + Math.sin(t * 0.9 + id.length) * 0.15;
    const rel = (Math.acos(Math.max(-1, Math.min(1, (x * fwd.x + z * fwd.z) / Math.max(1e-6, Math.hypot(x, z) * Math.hypot(fwd.x, fwd.z))))) * 180) / Math.PI;
    const reach = 24 * Math.max(scaleOf(F.s.settings.radius), 0.5);
    const a = ghostAlpha(true, F.flashOn, rel, d, reach) * (0.85 + 0.15 * Math.sin(t * 7 + id.length));
    mat.opacity = a * 0.85;
    eyes.opacity = a;
    g.visible = a > 0.01;
    // tint: a faint colour of the guest's own, so you can still tell them apart
    mat.color.set("#e8f0ff").lerp(new THREE.Color(tint), 0.12);
  }

  private updateDepth(F: Frame3D) {
    const d = F.depth;
    // nothing fresh, or the jumpscare (it's right in your face: never cut it)
    const use = !!d && performance.now() - d.at < 1500 && !(F.jump && F.t - F.jump.at < 2);
    this.depthQuad.visible = use;
    if (!use || !d) return;
    if (d.at !== this.depthAt) {
      this.depthAt = d.at;
      const tx = this.depthTex;
      if (tx && tx.image.width === d.w && tx.image.height === d.h) {
        (tx.image.data as Float32Array).set(d.z);
        tx.needsUpdate = true;
      } else {
        tx?.dispose();
        const t = new THREE.DataTexture(new Float32Array(d.z), d.w, d.h, THREE.RedFormat, THREE.FloatType);
        t.minFilter = t.magFilter = THREE.NearestFilter; // float textures can't always be filtered on phones
        t.needsUpdate = true;
        this.depthTex = t;
        this.depthMat.uniforms.tex.value = t;
      }
      const U = this.depthMat.uniforms;
      U.cr.value.fromArray(d.cam.r);
      U.cu.value.fromArray(d.cam.u);
      U.cf.value.fromArray(d.cam.f);
      U.tanThen.value.set(d.cam.tanX, d.cam.tanY);
    }
    const now = poseOf(F.basis);
    const U = this.depthMat.uniforms;
    U.r.value.fromArray(now.r);
    U.u.value.fromArray(now.u);
    U.f.value.fromArray(now.f);
    U.tanNow.value.set(now.tanX, now.tanY);
    const e = this.cam.projectionMatrix.elements;
    U.p22.value = e[10];
    U.p32.value = e[14];
  }

  /** Draw calls / triangles last frame (debug). */
  stats() {
    const i = this.r.info.render;
    return { calls: i.calls, tris: i.triangles, geos: this.r.info.memory.geometries, tex: this.r.info.memory.textures, progs: this.r.info.programs?.length ?? 0 };
  }

  clear() {
    this.r.clear();
  }

  private disposed = false;
  dispose() {
    this.disposed = true;
    for (const e of this.poopers.values()) e.p.dispose();
    this.jumpP?.dispose();
    this.scene.traverse((o) => {
      const m = o as THREE.Mesh;
      if (m.isMesh) m.geometry?.dispose(); // (the Poopers' shared shapes are already out of the scene)
    });
    for (const gh of this.ghosts.values()) {
      gh.mat.dispose();
      gh.eyes.dispose();
    }
    for (const g of Object.values(this.geo)) g.dispose();
    for (const m of Object.values(this.mat)) m.dispose();
    this.scene.environment?.dispose();
    this.depthTex?.dispose();
    resetCreatureKit();
    this.r.dispose();
    this.r.forceContextLoss?.();
  }
}
