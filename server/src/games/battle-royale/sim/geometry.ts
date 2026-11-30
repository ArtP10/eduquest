export interface Vec2 {
  x: number;
  y: number;
}

/** Axis-aligned box: `x`/`y` is the top-left corner, `w`/`h` the size. */
export interface Aabb {
  x: number;
  y: number;
  w: number;
  h: number;
}

const EPSILON = 1e-9;

export function length(x: number, y: number): number {
  return Math.hypot(x, y);
}

/** Unit vector in the direction of (x, y), or undefined for a zero vector. */
export function normalize(x: number, y: number): Vec2 | undefined {
  const len = Math.hypot(x, y);
  if (len < EPSILON) return undefined;
  return { x: x / len, y: y / len };
}

export function clamp(value: number, min: number, max: number): number {
  return value < min ? min : value > max ? max : value;
}

export function circleIntersectsAabb(cx: number, cy: number, r: number, box: Aabb): boolean {
  const nx = clamp(cx, box.x, box.x + box.w);
  const ny = clamp(cy, box.y, box.y + box.h);
  const dx = cx - nx;
  const dy = cy - ny;
  return dx * dx + dy * dy < r * r;
}

export function pointInAabb(px: number, py: number, box: Aabb): boolean {
  return px >= box.x && px <= box.x + box.w && py >= box.y && py <= box.y + box.h;
}

/**
 * Pushes a circle out of a box along the shortest direction. Returns the
 * corrected center (the input if they don't overlap).
 */
export function pushCircleOutOfAabb(cx: number, cy: number, r: number, box: Aabb): Vec2 {
  const nx = clamp(cx, box.x, box.x + box.w);
  const ny = clamp(cy, box.y, box.y + box.h);
  const dx = cx - nx;
  const dy = cy - ny;
  const distSq = dx * dx + dy * dy;
  if (distSq >= r * r) return { x: cx, y: cy };

  if (distSq > EPSILON) {
    // Center outside the box: push along the closest-point normal.
    const dist = Math.sqrt(distSq);
    return { x: nx + (dx / dist) * r, y: ny + (dy / dist) * r };
  }

  // Center inside the box: leave through the nearest face.
  const toLeft = cx - box.x;
  const toRight = box.x + box.w - cx;
  const toTop = cy - box.y;
  const toBottom = box.y + box.h - cy;
  const min = Math.min(toLeft, toRight, toTop, toBottom);
  if (min === toLeft) return { x: box.x - r, y: cy };
  if (min === toRight) return { x: box.x + box.w + r, y: cy };
  if (min === toTop) return { x: cx, y: box.y - r };
  return { x: cx, y: box.y + box.h + r };
}

/**
 * Earliest fraction t in [0, 1] at which the segment `from + t·delta` comes
 * within `r` of `center`, or undefined if it never does. t = 0 if it starts inside.
 */
export function segmentCircleHit(from: Vec2, delta: Vec2, center: Vec2, r: number): number | undefined {
  const fx = from.x - center.x;
  const fy = from.y - center.y;
  const c = fx * fx + fy * fy - r * r;
  if (c <= 0) return 0;
  const a = delta.x * delta.x + delta.y * delta.y;
  if (a < EPSILON) return undefined;
  const b = 2 * (fx * delta.x + fy * delta.y);
  const disc = b * b - 4 * a * c;
  if (disc < 0) return undefined;
  const t = (-b - Math.sqrt(disc)) / (2 * a);
  return t >= 0 && t <= 1 ? t : undefined;
}

/**
 * Earliest fraction t in [0, 1] at which the segment enters `box` grown by
 * `r` on every side (a cheap swept-circle test), or undefined. t = 0 if it starts inside.
 */
export function segmentAabbHit(from: Vec2, delta: Vec2, box: Aabb, r = 0): number | undefined {
  const minX = box.x - r;
  const maxX = box.x + box.w + r;
  const minY = box.y - r;
  const maxY = box.y + box.h + r;
  let tMin = 0;
  let tMax = 1;

  for (const [p, d, lo, hi] of [
    [from.x, delta.x, minX, maxX],
    [from.y, delta.y, minY, maxY]
  ] as const) {
    if (Math.abs(d) < EPSILON) {
      if (p < lo || p > hi) return undefined;
      continue;
    }
    let t1 = (lo - p) / d;
    let t2 = (hi - p) / d;
    if (t1 > t2) [t1, t2] = [t2, t1];
    tMin = Math.max(tMin, t1);
    tMax = Math.min(tMax, t2);
    if (tMin > tMax) return undefined;
  }
  return tMin;
}
