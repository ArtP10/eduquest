/**
 * Render remote entities this far in the past, so there are (usually) two
 * patches to interpolate between: 2 patches at the server's 20 Hz.
 */
export const INTERPOLATION_DELAY_MS = 100;

const MAX_SAMPLES = 8;

interface Sample {
  t: number;
  x: number;
  y: number;
}

/**
 * Position history of one entity, sampled at patch arrival times (client
 * clock). `sample(t)` interpolates linearly between the two samples around
 * `t`, holds the first one before it and the last one after it (no
 * extrapolation, so nothing overshoots a wall).
 */
export class SnapshotBuffer {
  private readonly samples: Sample[] = [];

  push(t: number, x: number, y: number): void {
    const last = this.samples[this.samples.length - 1];
    if (last && t <= last.t) {
      // Same (or out-of-order) timestamp: the newer value wins.
      last.x = x;
      last.y = y;
      return;
    }
    this.samples.push({ t, x, y });
    if (this.samples.length > MAX_SAMPLES) this.samples.shift();
  }

  get size(): number {
    return this.samples.length;
  }

  /** Time of the newest sample, or -Infinity when empty. */
  get lastTime(): number {
    return this.samples[this.samples.length - 1]?.t ?? -Infinity;
  }

  sample(t: number): { x: number; y: number } | null {
    const samples = this.samples;
    if (samples.length === 0) return null;
    const first = samples[0];
    if (t <= first.t) return { x: first.x, y: first.y };
    for (let i = samples.length - 1; i > 0; i--) {
      const a = samples[i - 1];
      const b = samples[i];
      if (t >= a.t && t <= b.t) {
        const k = b.t === a.t ? 1 : (t - a.t) / (b.t - a.t);
        return { x: a.x + (b.x - a.x) * k, y: a.y + (b.y - a.y) * k };
      }
    }
    const last = samples[samples.length - 1];
    return { x: last.x, y: last.y };
  }
}

/**
 * Frame-rate independent exponential smoothing toward a target (used for the
 * local player, rendered from server state without prediction).
 */
export function smoothToward(current: number, target: number, deltaMs: number, halfLifeMs = 40): number {
  if (Math.abs(target - current) > 400) return target; // teleport/respawn: snap
  const k = 1 - Math.pow(0.5, deltaMs / halfLifeMs);
  return current + (target - current) * k;
}
