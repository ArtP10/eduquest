import { BALANCE } from '../balance.js';
import { circleIntersectsAabb, type Aabb, type Vec2 } from '../sim/geometry.js';
import { createRng } from '../sim/rng.js';

/**
 * The one hand-built demo map (design.md §3, "Map scale"). Spawn points and
 * obstacles are authored as fractions of the map side, so changing
 * `MAP_CROSSING_SECONDS` rescales the layout with no other change. Obstacle
 * sizes are absolute (a tree stays a tree). Chests are too many to hand-place
 * at this scale, so their positions are scattered from a seed.
 */

export type ObstacleKind = 'bush' | 'tree' | 'rock';

export interface Obstacle extends Aabb {
  kind: ObstacleKind;
}

export interface Arena {
  /** Square map side in px; the playable area is [0, size] on both axes. */
  size: number;
  spawnPoints: Vec2[];
  obstacles: Obstacle[];
  /**
   * Hand-placed chest positions. When absent (the demo map) the room
   * scatters them from its seed with `scatterChestPositions`.
   */
  chestPositions?: Vec2[];
}

/** Solid footprint of each obstacle kind, px. */
export const OBSTACLE_SIZE: Record<ObstacleKind, { w: number; h: number }> = {
  bush: { w: 160, h: 160 },
  tree: { w: 240, h: 240 },
  rock: { w: 320, h: 220 }
};

/**
 * Obstacle centers as [x, y] fractions of the map side. Laid out on rings
 * that avoid the spawn rings (0.18 and 0.38 from the center): a rock cluster
 * in the middle, a ring at 0.28, an outer ring at 0.46, corners and edges.
 */
const OBSTACLE_LAYOUT: ReadonlyArray<readonly [number, number, ObstacleKind]> = [
  // Center cluster
  [0.549, 0.549, 'rock'],
  [0.451, 0.549, 'rock'],
  [0.451, 0.451, 'rock'],
  [0.549, 0.451, 'rock'],
  // Middle ring
  [0.778, 0.534, 'tree'],
  [0.724, 0.669, 'bush'],
  [0.609, 0.758, 'rock'],
  [0.466, 0.778, 'tree'],
  [0.331, 0.724, 'bush'],
  [0.242, 0.609, 'rock'],
  [0.222, 0.466, 'tree'],
  [0.276, 0.331, 'bush'],
  [0.391, 0.242, 'rock'],
  [0.534, 0.222, 'tree'],
  [0.669, 0.276, 'bush'],
  [0.758, 0.391, 'rock'],
  // Outer ring
  [0.927, 0.672, 'bush'],
  [0.68, 0.923, 'rock'],
  [0.328, 0.927, 'tree'],
  [0.077, 0.68, 'bush'],
  [0.073, 0.328, 'rock'],
  [0.32, 0.077, 'tree'],
  [0.672, 0.073, 'bush'],
  [0.923, 0.32, 'rock'],
  // Corners and edges
  [0.06, 0.06, 'tree'],
  [0.94, 0.06, 'tree'],
  [0.06, 0.94, 'tree'],
  [0.94, 0.94, 'tree'],
  [0.5, 0.04, 'bush'],
  [0.5, 0.96, 'bush'],
  [0.04, 0.5, 'bush'],
  [0.96, 0.5, 'bush']
];

/** Spawn rings: [count, radius as a fraction of the map side, angle offset in degrees]. */
const SPAWN_RINGS: ReadonlyArray<readonly [number, number, number]> = [
  [20, 0.38, 0],
  [12, 0.18, 15]
];

export function createArena(mapSize: number = BALANCE.mapSize): Arena {
  const center = mapSize / 2;
  const spawnPoints: Vec2[] = [];
  for (const [count, radius, offsetDeg] of SPAWN_RINGS) {
    for (let i = 0; i < count; i++) {
      const angle = ((offsetDeg + (360 / count) * i) * Math.PI) / 180;
      spawnPoints.push({
        x: Math.round(center + Math.cos(angle) * radius * mapSize),
        y: Math.round(center + Math.sin(angle) * radius * mapSize)
      });
    }
  }
  const obstacles = OBSTACLE_LAYOUT.map(([fx, fy, kind]): Obstacle => {
    const { w, h } = OBSTACLE_SIZE[kind];
    return { kind, x: Math.round(fx * mapSize - w / 2), y: Math.round(fy * mapSize - h / 2), w, h };
  });
  return { size: mapSize, spawnPoints, obstacles };
}

export interface ChestScatterOptions {
  count: number;
  /** Minimum center-to-center distance between two chests. */
  minSpacing: number;
  /** Seed of the room (e.g. the Colyseus room id): same seed, same positions. */
  seed: string | number;
  /** Free space kept around a chest: no obstacle within it, and this far from the map edge. */
  clearance?: number;
  /** Rejection-sampling budget per requested chest. */
  attemptsPerChest?: number;
}

/**
 * Seeded rejection sampling of chest positions: inside the map (minus
 * `clearance`), not overlapping any obstacle and at least `minSpacing` apart.
 * Returns positions only; the match turns them into chests (`sim/chests.ts`).
 * May return fewer than `count` if the map can't fit them.
 */
export function scatterChestPositions(
  arena: Arena,
  { count, minSpacing, seed, clearance = 40, attemptsPerChest = 50 }: ChestScatterOptions
): Vec2[] {
  const rng = createRng(`chests:${seed}`);
  const positions: Vec2[] = [];
  const span = arena.size - 2 * clearance;
  if (span <= 0 || count <= 0) return positions;
  const spacingSq = minSpacing * minSpacing;

  for (let attempt = 0; attempt < count * attemptsPerChest && positions.length < count; attempt++) {
    const x = Math.round(clearance + rng() * span);
    const y = Math.round(clearance + rng() * span);
    if (arena.obstacles.some((box) => circleIntersectsAabb(x, y, clearance, box))) continue;
    if (positions.some((p) => (p.x - x) ** 2 + (p.y - y) ** 2 < spacingSq)) continue;
    positions.push({ x, y });
  }
  return positions;
}
