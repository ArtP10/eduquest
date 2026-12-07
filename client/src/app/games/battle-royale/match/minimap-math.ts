// Pure math of the minimap (no Phaser): converts world px to panel px.
// Unit-tested in minimap-math.spec.ts.

export interface Point {
  x: number;
  y: number;
}

export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface Circle {
  x: number;
  y: number;
  r: number;
}

function clamp(value: number, min: number, max: number): number {
  return Math.max(min, Math.min(max, value));
}

/** Panel px per world px for a square map shown in a square panel. */
export function minimapScale(mapSize: number, size: number): number {
  return mapSize > 0 ? size / mapSize : 0;
}

/** A world position as a point of the panel (0..size on both axes), clamped to the panel. */
export function worldToMinimap(x: number, y: number, mapSize: number, size: number): Point {
  const scale = minimapScale(mapSize, size);
  return { x: clamp(x * scale, 0, size), y: clamp(y * scale, 0, size) };
}

/** A world distance (e.g. a zone radius) in panel px. */
export function worldLengthToMinimap(length: number, mapSize: number, size: number): number {
  return Math.max(0, length) * minimapScale(mapSize, size);
}

/** A world circle in panel px (not clamped: the zone may extend past the panel). */
export function circleToMinimap(x: number, y: number, radius: number, mapSize: number, size: number): Circle {
  const scale = minimapScale(mapSize, size);
  return { x: x * scale, y: y * scale, r: Math.max(0, radius) * scale };
}

/** What the main camera sees, as a panel rectangle clamped to the panel. */
export function viewportToMinimap(view: Rect, mapSize: number, size: number): Rect {
  const scale = minimapScale(mapSize, size);
  const left = clamp(view.x * scale, 0, size);
  const top = clamp(view.y * scale, 0, size);
  const right = clamp((view.x + view.w) * scale, 0, size);
  const bottom = clamp((view.y + view.h) * scale, 0, size);
  return { x: left, y: top, w: Math.max(0, right - left), h: Math.max(0, bottom - top) };
}

/**
 * Polygon of the part of a world circle that lies inside the panel: circle
 * vertices clamped to the panel square. Good to a pixel for the zone, whose
 * circle often covers the whole panel or sticks out of it.
 */
export function circleInsidePanel(circle: Circle, size: number, segments = 64): Point[] {
  const points: Point[] = [];
  for (let i = 0; i < segments; i++) {
    const angle = (i / segments) * Math.PI * 2;
    points.push({
      x: clamp(circle.x + Math.cos(angle) * circle.r, 0, size),
      y: clamp(circle.y + Math.sin(angle) * circle.r, 0, size)
    });
  }
  return points;
}
