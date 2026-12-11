// When a ghost can be seen. In the dark a ghost only shows in the flashlight's beam (the same beam that shows
// everything else), and just a faint shiver when it's very close, so you can feel it coming without seeing it.
// Shared by the 2D drawing and the 3D layer, so both agree.

/** Beam half-angle, degrees (the same as the other lights in render.ts). */
const BEAM_DEG = 26;

/**
 * How visible a ghost is, 0..1.
 * @param dark     the night phase (in daylight ghosts are always fully visible)
 * @param flashOn  the flashlight is on
 * @param relDeg   angle from where you look to the ghost, degrees
 * @param d        distance in metres
 * @param reach    how far the flashlight reaches, metres
 */
export function ghostAlpha(dark: boolean, flashOn: boolean, relDeg: number, d: number, reach: number): number {
  if (!dark) return 1;
  let beam = 0;
  if (flashOn && d < reach) {
    const a = Math.abs(relDeg);
    if (a < BEAM_DEG) beam = Math.pow(1 - a / BEAM_DEG, 0.5) * (1 - d / reach);
  }
  const shiver = d < 4 ? 0.22 * (1 - d / 4) + 0.05 : 0;
  return Math.max(0, Math.min(1, Math.max(beam * 0.95, shiver)));
}
