// Phone hardware: rear camera (+ real torch where the browser allows it), GPS and compass.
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

export class Sensors {
  stream: MediaStream | null = null;
  track: MediaStreamTrack | null = null;
  torchSupported = false;
  torchOn = false;
  cameraError: string | null = null;

  lat = 0;
  lon = 0;
  accuracy = Infinity;
  gpsFix = false;
  gpsError: string | null = null;
  gpsCount = 0;
  private watchId: number | null = null;

  heading = 0; // smoothed, degrees
  rawHeading = 0;
  pitch = 0; // degrees above horizon the camera is looking
  compass = false;
  private hasAbsolute = false;

  async startCamera(video: HTMLVideoElement) {
    if (this.stream) {
      video.srcObject = this.stream;
      return true;
    }
    try {
      this.stream = await navigator.mediaDevices.getUserMedia({
        video: { facingMode: { ideal: "environment" }, width: { ideal: 1280 }, height: { ideal: 720 } },
        audio: false,
      });
      this.track = this.stream.getVideoTracks()[0];
      const caps = (this.track.getCapabilities?.() ?? {}) as MediaTrackCapabilities & { torch?: boolean };
      this.torchSupported = !!caps.torch;
      video.srcObject = this.stream;
      await video.play().catch(() => {});
      this.cameraError = null;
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
  async startCompass() {
    const DOE = window.DeviceOrientationEvent as unknown as { requestPermission?: () => Promise<string> } | undefined;
    if (DOE?.requestPermission) {
      try {
        if ((await DOE.requestPermission()) !== "granted") return false;
      } catch {
        return false;
      }
    }
    const onAbs = (e: DeviceOrientationEvent) => {
      this.hasAbsolute = true;
      this.read(e as OrientationEvt);
    };
    const onRel = (e: DeviceOrientationEvent) => {
      const ev = e as OrientationEvt;
      if (ev.webkitCompassHeading !== undefined || (!this.hasAbsolute && ev.absolute)) this.read(ev);
    };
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
      h = compassFromEuler(e.alpha ?? 0, beta, gamma);
    }
    const orient = (screen.orientation?.angle ?? 0) as number;
    this.rawHeading = (h + orient + 360) % 360;
    this.pitch = clamp(beta - 90, -60, 60);
    this.compass = true;
  }

  /** Call every frame for smooth compass. */
  update(dt: number) {
    this.heading = lerpAngle(this.heading, this.rawHeading, Math.min(1, dt * 8));
  }

  stop() {
    if (this.watchId !== null) navigator.geolocation.clearWatch(this.watchId);
    this.watchId = null;
    this.stream?.getTracks().forEach((t) => t.stop());
    this.stream = null;
  }
}
