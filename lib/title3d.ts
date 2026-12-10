// Title screen: the Party Pooper leans into frame from the side, under a dying fluorescent tube,
// looks straight at you, and slips away again.
import * as THREE from "three";
import { Pooper, pooperKit } from "./pooper";

export class TitleScene {
  private r: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private cam = new THREE.PerspectiveCamera(50, 1, 0.1, 20);
  private p: Pooper;
  private tube: THREE.SpotLight;
  private rim: THREE.DirectionalLight;
  private low: boolean;
  private shown = true;

  static create(canvas: HTMLCanvasElement, low: boolean) {
    try {
      return new TitleScene(canvas, low);
    } catch {
      return null;
    }
  }

  private constructor(canvas: HTMLCanvasElement, low: boolean) {
    this.low = low;
    this.r = new THREE.WebGLRenderer({ canvas, alpha: true, antialias: !low, powerPreference: "low-power" });
    this.r.setClearColor(0, 0);
    this.r.toneMapping = THREE.ACESFilmicToneMapping;
    this.cam.position.set(0, 1.55, 0);
    this.cam.lookAt(0, 1.7, -3);
    this.p = new Pooper("#ff4fa3", 1, low);
    this.scene.add(this.p.root);
    this.scene.add(new THREE.HemisphereLight("#6a6040", "#120e08", 0.35));
    this.tube = new THREE.SpotLight("#fff4d6", 30, 8, 0.9, 0.6, 1.3);
    this.tube.position.set(0.4, 3.6, -1.4);
    this.tube.target.position.set(0.8, 1.6, -2.4);
    this.scene.add(this.tube, this.tube.target);
    this.rim = new THREE.DirectionalLight("#ff4fa3", 1.6);
    this.rim.position.set(3, 2, -6);
    this.scene.add(this.rim);
    pooperKit(low).mats.head.emissiveIntensity = 0.6;
  }

  render(t: number, w: number, h: number) {
    const dpr = this.low ? 1 : Math.min(1.5, devicePixelRatio || 1);
    const c = this.r.domElement;
    if (c.width !== Math.round(w * dpr) || c.height !== Math.round(h * dpr)) {
      this.r.setPixelRatio(dpr);
      this.r.setSize(w, h, false);
      this.cam.aspect = w / h;
      this.cam.updateProjectionMatrix();
    }
    const cycle = t % 14;
    // lean in between 5 s and 10 s, otherwise hidden
    const lean = cycle < 5 ? 0 : cycle < 7 ? (cycle - 5) / 2 : cycle < 9.5 ? 1 : cycle < 10 ? 1 - (cycle - 9.5) / 0.5 : 0;
    if (lean <= 0) {
      if (this.shown) this.r.clear();
      this.shown = false;
      return;
    }
    this.shown = true;
    const e = lean * lean * (3 - 2 * lean);
    // the edge of the picture at this depth, so it really comes from just off-screen
    const depth = 3.2;
    const halfW = Math.tan(((this.cam.fov / 2) * Math.PI) / 180) * depth * this.cam.aspect;
    const root = this.p.root;
    root.position.set(halfW + 0.5 - e * 0.3, -0.1, -depth);
    root.rotation.set(0, -0.6, 0.24 * e);
    const hunting = cycle > 8.6;
    this.p.pose({ t, dt: 1 / 60, moving: false, hunting, lit: 0, grab: hunting ? 0.25 : 0, look: 0.6, notice: 1 });
    // the tube buzzes and drops out
    const f = Math.random();
    this.tube.intensity = f < 0.04 ? 2 : f < 0.08 ? 14 : 30;
    this.r.render(this.scene, this.cam);
  }

  dispose() {
    // let the phone have the graphics context back now (otherwise each visit to the title leaks one)
    this.p.dispose();
    this.r.dispose();
    this.r.forceContextLoss();
  }
}
