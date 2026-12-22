// Phone hardware: rear camera (+ real torch where the browser allows it), GPS and compass.
import { perf, RES_CAM } from "./perf";
import { clamp, lerpAngle } from "./geo";

type OrientationEvt = DeviceOrientationEvent & { webkitCompassHeading?: number };

/** Heading of the rear camera from Euler angles (W3C DeviceOrientation spec, example 9). */
function compassFromEuler(alpha: number, beta: number, gamma: number) {
  const r = Math.PI / 180;
  const cX = Math.cos(beta * r), cY = Math.cos(gamma * r), cZ = Math.cos(alpha * r);
  const sX = Math.sin(beta * r), sY = Math.sin(gamma * r), sZ = Math.sin(alpha * r);
  const Vx = -cZ * sY - sZ * sX * cY;
  const Vy = -sZ * sY + cZ * sX * cY;
  let h = Math.atan(Vx / Vy);
  if (Vy < 0) h += Math.PI;
  else if (Vx < 0) h += 2 * Math.PI;
  return (h * 180) / Math.PI;
}

/** Which kind of lens a camera has: sets the field of view the 3D models are drawn with. */
export type Lens = "wide" | "normal" | "tele";
/** Half the field of view across the picture's long side, degrees (typical phone lenses). */
export const LENS_HALF: Record<Lens, number> = { wide: 52, normal: 34, tele: 15 };

/**
 * Like the phone camera app's modes. A website can't open those modes, but it can ask for the same kind
 * of picture:
 *  - video: 16:9, held at 24-30 fps. In a dim room most phones let the preview drop to ~15 fps to keep it
 *    bright, which makes the camera feel laggy; video mode asks the camera not to.
 *  - photo: the full 4:3 sensor (taller view), and the camera may slow down in the dark to stay bright.
 */
export type CamMode = "video" | "photo";

export interface BackCamera {
  id: string;
  label: string;
}

function load<T>(k: string, fb: T): T {
  try {
    const v = localStorage.getItem(k);
    return v ? (JSON.parse(v) as T) : fb;
  } catch {
    return fb;
  }
}
function save(k: string, v: unknown) {
  try {
    localStorage.setItem(k, JSON.stringify(v));
  } catch {
    /* storage blocked */
  }
}

/** Guess the lens from the browser's camera name (only some phones say). */
export function guessLens(label: string): Lens {
  const l = label.toLowerCase();
  if (/ultra|wide/.test(l)) return "wide";
  if (/tele|zoom|periscope/.test(l)) return "tele";
  return "normal";
}

export class Sensors {
  /** the chosen back camera (null = let the browser pick) and what lens each camera is */
  camId: string | null = load<string | null>("ah-cam", null);
  private lensOf: Record<string, Lens> = load<Record<string, Lens>>("ah-lens", {});
  /** VIDEO or PHOTO style camera picture (see CamMode) */
  camMode: CamMode = load<CamMode>("ah-cammode", "video") === "photo" ? "photo" : "video";
  /** label of the camera in use (for the lens guess) */
  private camLabel = "";
  stream: MediaStream | null = null;
  track: MediaStreamTrack | null = null;
  torchSupported = false;
  torchOn = false;
  cameraError: string | null = null;
  /** The camera was allowed once: Play can turn it back on without asking again. */
  camAllowed = false;

  lat = 0;
  lon = 0;
  accuracy = Infinity;
  gpsFix = false;
  gpsError: string | null = null;
  gpsCount = 0;
  private watchId: number | null = null;

  heading = 0; // smoothed compass heading, degrees from north
  rawHeading = 0;
  // Gyro-fused heading: arbitrary zero, but steady and not thrown off by metal (playground frames!).
  gyroHeading = 0;
  rawGyro = 0;
  gyro = false;
  /** gyro − compass, slowly filtered: compass gives the absolute direction, gyro the fast, steady motion. */
  compassOffset = 0;
  private offsetInit = false;
  /** Raw gyro Euler angles with timestamps, so the drawing can be delayed to match camera lag. */
  private hist: { t: number; a: number; b: number; g: number }[] = [];
  cameraLagMs = 70;
  pitch = 0; // degrees above horizon the camera is looking
  compass = false;
  /** Some phone browsers report turning the wrong way round; this mirrors it back (set by the turn test). */
  flipTurn = false;
  private hasAbsolute = false;

  // Pedometer: steps from the accelerometer, for small areas where GPS is useless.
  // Peak-valley detection with adaptive magnitude + timing thresholds (robust to different phones and
  // to waving the phone around), Weinberg stride (acceleration swing^¼) scaled by the player's height.
  steps = 0;
  distance = 0; // metres walked
  motion = false;
  stepSensitivity = 1; // 0.65 (sensitive) .. 1.5 (strict)
  stride = 0.62; // last stride length, metres
  /** how much the phone is moving right now, 0..1 */
  shake = 0;
  strideScale = 1; // manual correction from the menu
  height = 1.65; // player's height in metres: sets the stride scale and the camera's eye height
  /** Steps waiting for a second one in rhythm (a single bump is not walking). */
  private pending: number[] = [];
  private grav = 9.8;
  private smooth = 0;
  private hunting: "peak" | "valley" = "peak";
  private ext = 0; // running max (when hunting a peak) or min (valley)
  private extT = 0;
  private peak = 0;
  private peakT = 0;
  private lastStep = 0;
  private avgAmp = 2; // typical peak-to-valley swing of this phone/person
  private avgInt = 0.55; // typical seconds per step
  private normW = 0; // typical Weinberg factor, so stride only reacts to *changes* in pace
  private spin = 0; // fastest rotation since the last step, deg/s
  private motionOn = false;

  private onMotion = (e: DeviceMotionEvent) => {
    const a = e.accelerationIncludingGravity;
    if (!a || a.x === null || a.x === undefined) return;
    const mag = Math.hypot(a.x ?? 0, a.y ?? 0, a.z ?? 0);
    if (!mag || !Number.isFinite(mag)) return;
    this.motion = true;
    const rr = e.rotationRate;
    if (rr) this.spin = Math.max(this.spin, Math.hypot(rr.alpha ?? 0, rr.beta ?? 0, rr.gamma ?? 0));
    this.grav += (mag - this.grav) * 0.02; // slow average = gravity
    // how much the phone is moving, 0..1: ~0.05 held still in a hand, ~0.8 walking
    const jolt = Math.min(1, Math.abs(mag - this.grav) / 1.9 + (rr ? Math.hypot(rr.alpha ?? 0, rr.beta ?? 0, rr.gamma ?? 0) / 260 : 0));
    this.shake += (jolt - this.shake) * (jolt > this.shake ? 0.25 : 0.05);
    this.smooth += (mag - this.grav - this.smooth) * 0.3; // low-pass: walking is 1–3 Hz
    const v = this.smooth;
    const now = performance.now() / 1000;
    const hyst = Math.max(0.25, this.avgAmp * 0.2) * this.stepSensitivity;
    if (this.hunting === "peak") {
      if (v > this.ext) {
        this.ext = v;
        this.extT = now;
      } else if (v < this.ext - hyst) {
        this.peak = this.ext;
        this.peakT = this.extT;
        this.hunting = "valley";
        this.ext = v;
      }
    } else {
      if (v < this.ext) {
        this.ext = v;
        this.extT = now;
      } else if (v > this.ext + hyst) {
        this.onPeakValley(this.peak, this.ext, now);
        this.hunting = "peak";
        this.ext = v;
      }
    }
  };

  private onPeakValley(peak: number, valley: number, now: number) {
    const amp = peak - valley;
    const minAmp = Math.max(0.9, this.avgAmp * 0.45) * this.stepSensitivity;
    const gap = now - this.lastStep;
    const spin = this.spin;
    if (amp < minAmp || gap < 0.26) return; // too weak, or too soon after the last one
    this.spin = 0;
    if (spin > 280 || amp > this.avgAmp * 4 + 4) return; // waving / swinging / bumping the phone, not a step
    this.avgAmp += (Math.min(amp, this.avgAmp * 2.5) - this.avgAmp) * 0.15;
    this.lastStep = now;
    if (gap > 1.6) {
      // first step after standing still: hold it until a second one confirms you're walking
      this.pending = [amp];
      return;
    }
    this.avgInt += (Math.min(1.2, Math.max(0.3, gap)) - this.avgInt) * 0.25;
    for (const p of this.pending) this.credit(p);
    this.pending = [];
    this.credit(amp);
  }

  private credit(amp: number) {
    // Weinberg: stride ∝ swing^¼. Normalise by this phone's typical swing so different phones agree,
    // then let the person's height and cadence set the actual length (linear height–frequency model).
    const w = Math.pow(amp, 0.25);
    this.normW = this.normW ? this.normW + (w - this.normW) * 0.05 : w;
    const ratio = Math.min(1.2, Math.max(0.82, w / this.normW));
    const f = Math.min(2.6, Math.max(1, 1 / this.avgInt));
    const base = this.height * (0.2 + 0.11 * f); // ≈0.40×height at a normal 1.8 steps/s
    this.stride = Math.min(1.0, Math.max(0.3, base * Math.sqrt(ratio)));
    this.steps += 1;
    this.distance += this.stride * this.strideScale;
  }

  /** Must be called from a tap (iOS asks for motion permission). */
  async startMotion() {
    if (this.motionOn) return true;
    const DME = window.DeviceMotionEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    if (!DME) return false;
    if (DME.requestPermission) await DME.requestPermission().catch(() => "denied");
    window.addEventListener("devicemotion", this.onMotion);
    this.motionOn = true;
    return true;
  }

  async startCamera(video: HTMLVideoElement) {
    if (this.stream) {
      video.srcObject = this.stream;
      return true;
    }
    try {
      // The picture is only a backdrop: LOW asks for a small, 24 fps feed, which the camera
      // and the GPU handle far more cheaply. Never more than 30 fps (some phones default to 60).
      const ask = async (id: string | null) => {
        const where = id ? { deviceId: { exact: id } } : { facingMode: { ideal: "environment" } };
        try {
          return await navigator.mediaDevices.getUserMedia({ video: { ...where, ...this.camSize() }, audio: false });
        } catch (e) {
          // a camera that can't promise video mode's steady frame rate: ask again without that promise
          if ((e as Error).name !== "OverconstrainedError") throw e;
          return navigator.mediaDevices.getUserMedia({ video: { ...where, ...this.camSize(false) }, audio: false });
        }
      };
      try {
        this.stream = await ask(this.camId);
      } catch (e) {
        if (!this.camId) throw e;
        this.stream = await ask(null); // the chosen camera is gone (new phone, browser reset): any back camera
      }
      this.track = this.stream.getVideoTracks()[0];
      this.camLabel = this.track.label;
      const caps = (this.track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
      this.torchSupported = !!caps.torch;
      video.srcObject = this.stream;
      await video.play().catch(() => {});
      this.cameraError = null;
      this.camAllowed = true;
      return true;
    } catch (e) {
      this.cameraError = (e as Error).message || "Camera blocked";
      return false;
    }
  }

  attach(video: HTMLVideoElement) {
    if (this.stream && video.srcObject !== this.stream) {
      video.srcObject = this.stream;
      video.play().catch(() => {});
    }
  }

  async setTorch(on: boolean) {
    if (!this.torchSupported || !this.track || on === this.torchOn) return;
    this.torchOn = on;
    try {
      await this.track.applyConstraints({ advanced: [{ torch: on } as MediaTrackConstraintSet] });
    } catch {
      this.torchSupported = false;
    }
  }

  startGps() {
    if (this.watchId !== null || !("geolocation" in navigator)) {
      if (!("geolocation" in navigator)) this.gpsError = "No GPS on this device";
      return;
    }
    this.watchId = navigator.geolocation.watchPosition(
      (pos) => {
        this.lat = pos.coords.latitude;
        this.lon = pos.coords.longitude;
        this.accuracy = pos.coords.accuracy;
        this.gpsFix = true;
        this.gpsError = null;
        this.gpsCount += 1;
      },
      (err) => (this.gpsError = err.message || "GPS blocked"),
      { enableHighAccuracy: true, maximumAge: 0, timeout: 20000 },
    );
  }

  /** Must be called from a tap (iOS asks for motion permission). */
  private compassOn = false;
  async startCompass() {
    if (this.compassOn) return true; // listeners are added once; calling again must not double them
    const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    // Ask (iOS); if it isn't granted we still listen, since some browsers don't need it.
    if (DOE?.requestPermission) await DOE.requestPermission().catch(() => "denied");
    const onAbs = (e: DeviceOrientationEvent) => {
      this.hasAbsolute = true;
      this.read(e as OrientationEvt);
    };
    const onRel = (e: DeviceOrientationEvent) => {
      const ev = e as OrientationEvt;
      if (ev.webkitCompassHeading !== undefined || (!this.hasAbsolute && ev.absolute)) this.read(ev);
      // Relative (gyro) orientation: Android "deviceorientation" and iOS alpha are both relative.
      if (!ev.absolute && ev.alpha !== null && ev.beta !== null) {
        const orient = (screen.orientation?.angle ?? 0) as number;
        const al = this.flipTurn ? (360 - (ev.alpha ?? 0)) % 360 : ev.alpha ?? 0;
        const g = compassFromEuler(al, ev.beta ?? 90, ev.gamma ?? 0);
        if (!Number.isFinite(g)) return; // phone lying exactly flat: no camera direction
        this.rawGyro = (g + orient + 360) % 360;
        if (!this.gyro) this.gyroHeading = this.rawGyro;
        this.gyro = true;
        this.hist.push({ t: performance.now(), a: al, b: ev.beta ?? 90, g: ev.gamma ?? 0 });
        if (this.hist.length > 40) this.hist.shift();
        if (this.compass) {
          const target = (this.rawGyro - this.rawHeading + 360) % 360;
          this.compassOffset = this.offsetInit ? lerpAngle(this.compassOffset, target, 0.02) : target;
          this.offsetInit = true;
        }
        if (!this.compass) this.pitch = clamp((ev.beta ?? 90) - 90, -60, 60);
      }
    };
    this.compassOn = true;
    window.addEventListener("deviceorientationabsolute", onAbs as EventListener);
    window.addEventListener("deviceorientation", onRel);
    return true;
  }

  private read(e: OrientationEvt) {
    if (e.beta === null || e.alpha === null) return;
    const beta = e.beta ?? 90, gamma = e.gamma ?? 0;
    let h: number;
    if (typeof e.webkitCompassHeading === "number" && !Number.isNaN(e.webkitCompassHeading)) {
      h = e.webkitCompassHeading; // iOS gives true-ish heading of the device's top; good enough upright
      // when held upright iOS reports the heading the back camera faces
    } else {
      h = compassFromEuler(this.flipTurn ? (360 - (e.alpha ?? 0)) % 360 : e.alpha ?? 0, beta, gamma);
    }
    if (!Number.isFinite(h)) return;
    const orient = (screen.orientation?.angle ?? 0) as number;
    this.rawHeading = (h + orient + 360) % 360;
    this.pitch = clamp(beta - 90, -60, 60);
    this.compass = true;
  }

  setFlipTurn(on: boolean) {
    this.flipTurn = on;
    this.hist = [];
    this.gyro = false; // next event snaps the heading instead of sweeping round
  }

  /** Call every frame for smooth compass. */
  update(dt: number) {
    this.heading = lerpAngle(this.heading, this.rawHeading, Math.min(1, dt * 8));
    this.gyroHeading = lerpAngle(this.gyroHeading, this.rawGyro, Math.min(1, dt * 15));
  }

  /** Gyro orientation as it was `cameraLagMs` ago (the camera picture is that old). */
  eulerDelayed() {
    const h = this.hist;
    if (!h.length) return null;
    const want = performance.now() - this.cameraLagMs;
    for (let i = h.length - 1; i >= 0; i--) if (h[i].t <= want) return h[i];
    return h[0];
  }

  /** Release the camera (WebXR needs it for itself). */
  /**
   * Camera size and frame rate for the chosen resolution and camera mode. LOW graphics asks for fewer
   * frames. `steady` = video mode's minimum frame rate (left out if the camera can't promise it).
   */
  private camSize(steady = true): MediaTrackConstraints {
    const [w, h] = RES_CAM[perf.res];
    if (this.camMode === "photo") {
      // the full 4:3 sensor, same height as the video picture
      return { width: { ideal: Math.round((h * 4) / 3) }, height: { ideal: h }, aspectRatio: { ideal: 4 / 3 }, frameRate: perf.low ? { ideal: 20, max: 24 } : { ideal: 30, max: 30 } };
    }
    const fps = perf.low ? { ideal: 24, max: 24 } : { ideal: 30, max: 30 };
    return { width: { ideal: w }, height: { ideal: h }, aspectRatio: { ideal: 16 / 9 }, frameRate: steady ? { ...fps, min: perf.low ? 20 : 24 } : fps };
  }

  /** Apply a new resolution choice or camera mode to the running camera (no restart needed). */
  applyRes() {
    const t = this.track;
    t?.applyConstraints(this.camSize()).catch(() => t.applyConstraints(this.camSize(false)).catch(() => {}));
  }

  setCamMode(m: CamMode) {
    this.camMode = m;
    save("ah-cammode", m);
    this.applyRes();
  }

  /** The back cameras this phone lets the browser use (names only show once the camera is allowed). */
  async backCameras(): Promise<BackCamera[]> {
    try {
      const all = (await navigator.mediaDevices.enumerateDevices()).filter((d) => d.kind === "videoinput" && d.deviceId);
      const back = all.filter((d) => !/front|user|face ?time|selfie/i.test(d.label));
      return (back.length ? back : all).map((d) => ({ id: d.deviceId, label: d.label }));
    } catch {
      return [];
    }
  }

  /**
   * First time only: pick the phone's main back camera. Chrome on Android names cameras "camera2 N,
   * facing back" and the main one is almost always number 0; left to itself the browser sometimes
   * opens the ultra-wide instead.
   */
  async pickDefaultCamera() {
    if (this.camId) return;
    const cams = await this.backCameras();
    const main = cams.find((c) => /camera2 0\b/.test(c.label)) ?? cams.find((c) => /back|rear|environment/i.test(c.label));
    if (main) this.setCamera(main.id);
  }

  setCamera(id: string | null, label?: string) {
    this.camId = id;
    if (label) this.camLabel = label;
    save("ah-cam", id);
  }

  /** The lens of the camera in use: what the player said, else a guess from its name. */
  get lens(): Lens {
    return (this.camId && this.lensOf[this.camId]) || guessLens(this.camLabel);
  }

  lensFor(id: string, label: string): Lens {
    return this.lensOf[id] ?? guessLens(label);
  }

  setLens(id: string, lens: Lens) {
    this.lensOf[id] = lens;
    save("ah-lens", this.lensOf);
  }

  /** A short live picture from one camera (lobby preview), low resolution. Stop it with stopPreview. */
  async preview(id: string, video: HTMLVideoElement) {
    this.stopPreview(video);
    try {
      const st = await navigator.mediaDevices.getUserMedia({ video: { deviceId: { exact: id }, width: { ideal: 320 }, height: { ideal: 240 }, frameRate: { max: 15 } }, audio: false });
      video.srcObject = st;
      await video.play().catch(() => {});
      return true;
    } catch {
      return false;
    }
  }

  stopPreview(video: HTMLVideoElement) {
    const st = video.srcObject as MediaStream | null;
    st?.getTracks().forEach((t) => t.stop());
    video.srcObject = null;
  }

  /** Turn the camera off but remember it's allowed (the lobby doesn't show it, so it shouldn't run). */
  pauseCamera() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
  }

  stopCamera() {
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
    this.track = null;
    this.torchSupported = false;
  }

  stop() {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
