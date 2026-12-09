// Real AR tracking with WebXR (Chrome on Android with ARCore). The phone's camera tracking gives
// centimetre-level position and exact orientation, so things stay pinned to the real ground.
//
// Shared frame: every player calibrates by standing on the same centre spot and aiming at the same
// landmark. Game world: origin = centre spot, +y = towards the landmark, +x = to its right.

type V3 = [number, number, number];

export interface Calibration {
  c: V3; // XR position of the centre spot (device position at calibration)
  fx: number; // unit forward (towards landmark) on the XR floor plane
  fz: number;
  floorY: number;
}

export interface Projected {
  x: number;
  y: number;
  /** distance in front of the camera (m), comparable with the depth map */
  z: number;
}

/** ARCore depth, resampled onto a small screen-aligned grid (metres, 0 = unknown). */
export interface DepthGrid {
  w: number;
  h: number;
  m: Float32Array;
  at: number;
}

// Portrait-shaped grid: ~14 px cells on a 1080-wide screen, plenty for soft-edged occlusion.
const GW = 40, GH = 72;

function mul(a: Float32Array, b: Float32Array) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++)
    for (let r = 0; r < 4; r++) {
      let s = 0;
      for (let k = 0; k < 4; k++) s += a[k * 4 + r] * b[c * 4 + k];
      o[c * 4 + r] = s;
    }
  return o;
}

export async function xrSupported() {
  try {
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    return !!xr && (await xr.isSessionSupported("immersive-ar"));
  } catch {
    return false;
  }
}

export class XRTracker {
  session: XRSession | null = null;
  private space: XRReferenceSpace | null = null;
  private floorSpace = false;
  private gl: WebGLRenderingContext | null = null;
  private viewProj: Float32Array | null = null;
  pos: V3 = [0, 0, 0];
  fwd: V3 = [0, 0, -1];
  cal: Calibration | null = null;
  tracking = false;
  domOverlay = false;
  // Real ground height, found by hit-testing the camera ray against ARCore's detected surfaces.
  private hitSource: XRHitTestSource | null = null;
  private floorSamples: number[] = [];
  floorFound = false;
  private floorY: number | null = null;
  /** real depth from ARCore (null when this phone/browser has no depth sensing) */
  depth: DepthGrid | null = null;
  depthSupported = false;
  private depthEvery = 1;
  private frameN = 0;

  get active() {
    return !!this.session;
  }

  async start(overlay: HTMLElement, onFrame: (ms: number) => void, onEnd: () => void) {
    const xr = (navigator as Navigator & { xr?: XRSystem }).xr;
    if (!xr) throw new Error("This phone's browser doesn't support AR. Use STEPS mode.");
    const session = await xr.requestSession("immersive-ar", {
      requiredFeatures: ["local"],
      optionalFeatures: ["local-floor", "dom-overlay", "hit-test", "depth-sensing"],
      domOverlay: { root: overlay },
      // ARCore Depth API: per-pixel distance to real surfaces, so walls and pillars can hide monsters.
      // CPU access: we only sample a small grid, and our drawing isn't in the XR layer anyway.
      depthSensing: { usagePreference: ["cpu-optimized"], dataFormatPreference: ["luminance-alpha", "float32"] },
    } as XRSessionInit);
    this.session = session;
    const ds = session as XRSession & { depthUsage?: string; enabledFeatures?: string[] };
    this.depthSupported = ds.depthUsage === "cpu-optimized" && (!ds.enabledFeatures || ds.enabledFeatures.includes("depth-sensing"));
    this.domOverlay = !!(session as XRSession & { domOverlayState?: unknown }).domOverlayState;

    const canvas = document.createElement("canvas");
    const gl = (canvas.getContext("webgl", { xrCompatible: true, alpha: true }) as WebGLRenderingContext | null)!;
    this.gl = gl;
    await (gl as WebGLRenderingContext & { makeXRCompatible?: () => Promise<void> }).makeXRCompatible?.();
    session.updateRenderState({ baseLayer: new XRWebGLLayer(session, gl, { alpha: true }) });
    try {
      this.space = await session.requestReferenceSpace("local-floor");
      this.floorSpace = true;
    } catch {
      this.space = await session.requestReferenceSpace("local");
      this.floorSpace = false;
    }

    try {
      const viewer = await session.requestReferenceSpace("viewer");
      this.hitSource = (await session.requestHitTestSource?.({ space: viewer })) ?? null;
    } catch {
      this.hitSource = null; // older Chrome: fall back to an estimated floor
    }

    session.addEventListener("end", () => {
      this.session = null;
      this.tracking = false;
      onEnd();
    });

    const loop = (ms: number, frame: XRFrame) => {
      session.requestAnimationFrame(loop);
      const layer = session.renderState.baseLayer!;
      gl.bindFramebuffer(gl.FRAMEBUFFER, layer.framebuffer);
      gl.clearColor(0, 0, 0, 0);
      gl.clear(gl.COLOR_BUFFER_BIT);
      const pose = frame.getViewerPose(this.space!);
      this.tracking = !!pose && !pose.emulatedPosition;
      if (pose) {
        const view = pose.views[0];
        const m = view.transform.matrix;
        this.pos = [m[12], m[13], m[14]];
        this.fwd = [-m[8], -m[9], -m[10]]; // camera looks down -Z
        this.viewProj = mul(view.projectionMatrix as Float32Array, view.transform.inverse.matrix as Float32Array);
        if (this.depthSupported && this.frameN++ % this.depthEvery === 0) this.readDepth(frame, view);
        if (this.hitSource && this.tracking) {
          const hit = frame.getHitTestResults(this.hitSource)[0];
          const hp = hit?.getPose(this.space!);
          if (hp) {
            const y = hp.transform.position.y;
            const below = this.pos[1] - y;
            if (below > 0.4 && below < 2.3) {
              this.floorSamples.push(y);
              if (this.floorSamples.length > 40) this.floorSamples.shift();
              const sorted = [...this.floorSamples].sort((a, b) => a - b);
              this.floorY = sorted[Math.floor(sorted.length / 2)];
              this.floorFound = this.floorSamples.length >= 8;
              if (this.cal && this.floorFound) this.cal.floorY += (this.floorY - this.cal.floorY) * 0.05;
            }
          }
        }
      }
      onFrame(ms);
    };
    session.requestAnimationFrame(loop);
  }

  /** Slower phones resample the depth map every few frames instead of every frame. */
  setDepthRate(everyN: number) {
    this.depthEvery = Math.max(1, Math.round(everyN));
  }

  private readDepth(frame: XRFrame, view: XRView) {
    type CPUDepth = { width: number; height: number; getDepthInMeters(x: number, y: number): number };
    let di: CPUDepth | null = null;
    try {
      di = (frame as XRFrame & { getDepthInformation?: (v: XRView) => CPUDepth | null }).getDepthInformation?.(view) ?? null;
    } catch {
      di = null;
    }
    if (!di) return;
    const g = this.depth ?? (this.depth = { w: GW, h: GH, m: new Float32Array(GW * GH), at: 0 });
    // normalized view coordinates: (0,0) top-left of the camera view = top-left of the screen
    for (let j = 0; j < GH; j++)
      for (let i = 0; i < GW; i++) {
        let d = 0;
        try {
          d = di.getDepthInMeters((i + 0.5) / GW, (j + 0.5) / GH);
        } catch {
          d = 0;
        }
        g.m[j * GW + i] = d > 0 && Number.isFinite(d) ? d : 0;
      }
    g.at = performance.now();
  }

  /** Call while standing on the centre spot, aiming at the landmark. */
  calibrate() {
    const len = Math.hypot(this.fwd[0], this.fwd[2]) || 1;
    this.cal = {
      c: [...this.pos] as V3,
      fx: this.fwd[0] / len,
      fz: this.fwd[2] / len,
      // best: the ground ARCore actually found; else the browser's floor; else assume chest height
      floorY: this.floorFound && this.floorY !== null ? this.floorY : this.floorSpace ? 0 : this.pos[1] - 1.35,
    };
  }

  /** The player's position (metres) and heading (degrees, 0 = towards landmark) in the game world. */
  world() {
    const c = this.cal;
    if (!c) return { x: 0, y: 0, heading: 0, pitch: 0, z: 0 };
    const dx = this.pos[0] - c.c[0], dz = this.pos[2] - c.c[2];
    const x = -dx * c.fz + dz * c.fx;
    const y = dx * c.fx + dz * c.fz;
    const rx = -this.fwd[0] * c.fz + this.fwd[2] * c.fx;
    const ry = this.fwd[0] * c.fx + this.fwd[2] * c.fz;
    const heading = ((Math.atan2(rx, ry) * 180) / Math.PI + 360) % 360;
    // how far above the horizon we're looking, for the radar / fallbacks
    const pitch = (Math.asin(Math.max(-1, Math.min(1, this.fwd[1]))) * 180) / Math.PI;
    // Floor height under you, relative to the calibration spot: how much the phone rose or fell.
    // (Climbing onto a raised play mat lifts the phone by the same amount.)
    const z = Math.round((this.pos[1] - c.c[1]) * 10) / 10;
    return { x, y, heading, pitch, z };
  }

  /** Project a game-world point `h` metres above the ground to screen pixels. Null if behind you. */
  project(gx: number, gy: number, h: number, w: number, hgt: number): Projected | null {
    const c = this.cal, M = this.viewProj;
    if (!c || !M) return null;
    // world -> XR: right = (-fz, fx), forward = (fx, fz)
    const X = c.c[0] + -c.fz * gx + c.fx * gy;
    const Z = c.c[2] + c.fx * gx + c.fz * gy;
    const Y = c.floorY + h;
    const cw = M[3] * X + M[7] * Y + M[11] * Z + M[15];
    if (cw < 0.05) return null;
    const cx = (M[0] * X + M[4] * Y + M[8] * Z + M[12]) / cw;
    const cy = (M[1] * X + M[5] * Y + M[9] * Z + M[13]) / cw;
    return { x: ((cx + 1) / 2) * w, y: ((1 - cy) / 2) * hgt, z: cw };
  }

  end() {
    this.session?.end().catch(() => {});
  }
}
