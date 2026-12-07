import { BALANCE } from '../balance.js';
import { circleIntersectsAabb, type Aabb, type Vec2 } from '../sim/geometry.js';
import { createRng } from '../sim/rng.js';

/**
 * The one hand-built demo map (design.md §3, "Map scale"). Obstacles are
 * authored as fractions of the map side, so the map size (which depends on
 * the number of players) rescales the layout with no other change. Spawn
 * points are generated for the actual player count. Obstacle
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
 * around the center: a rock cluster in the middle, a ring at 0.28, an outer
 * ring at 0.46, corners and edges.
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

/** Free space kept around a spawn point: obstacles within it are dropped. */
const SPAWN_CLEARANCE = 100;

/** Golden angle: successive spiral points never line up, so spacing stays even. */
const GOLDEN_ANGLE = Math.PI * (3 - Math.sqrt(5));

/**
 * Spawn spread, as a fraction of the map side: the radius of the disc the
 * spawn points fill. It grows with the player count from `SPAWN_SPREAD_MIN`
 * (2 players, ~1,300 px apart on the smallest maps) to `SPAWN_SPREAD_MAX`
 * (a full lobby, covering most of the map like the old two rings did).
 */
const SPAWN_SPREAD_MIN = 0.16;
const SPAWN_SPREAD_MAX = 0.4;
const SPAWN_SPREAD_MIN_PLAYERS = 2;

/**
 * `playerCount` evenly spread spawn points on a sunflower spiral around the
 * map center: constant density, so any count is spread without picking slots
 * out of a fixed layout. Deterministic (the match shuffles who gets which).
 */
export function spawnPointsFor(playerCount: number, mapSize: number, maxPlayers: number = BALANCE.maxPlayers): Vec2[] {
  const n = Math.max(1, Math.floor(playerCount));
  const t = Math.min(1, Math.max(0, (n - SPAWN_SPREAD_MIN_PLAYERS) / (maxPlayers - SPAWN_SPREAD_MIN_PLAYERS)));
  const spread = (SPAWN_SPREAD_MIN + (SPAWN_SPREAD_MAX - SPAWN_SPREAD_MIN) * t) * mapSize;
  const scale = spread / Math.sqrt(n);
  const center = mapSize / 2;
  const points: Vec2[] = [];
  for (let i = 0; i < n; i++) {
    const radius = scale * Math.sqrt(i + 0.5);
    const angle = i * GOLDEN_ANGLE;
    points.push({ x: Math.round(center + Math.cos(angle) * radius), y: Math.round(center + Math.sin(angle) * radius) });
  }
  return points;
}

/**
 * The demo map for a match of `playerCount` players on a square of side
 * `mapSize` (see `mapSizeForPlayers`). Obstacles that would sit on a spawn
 * point are dropped, leaving a clearing.
 */
export function createArena(mapSize: number = BALANCE.mapSize, playerCount: number = BALANCE.maxPlayers): Arena {
  const spawnPoints = spawnPointsFor(playerCount, mapSize);
  const obstacles = OBSTACLE_LAYOUT.map(([fx, fy, kind]): Obstacle => {
    const { w, h } = OBSTACLE_SIZE[kind];
    return { kind, x: Math.round(fx * mapSize - w / 2), y: Math.round(fy * mapSize - h / 2), w, h };
  }).filter((box) => !spawnPoints.some((p) => circleIntersectsAabb(p.x, p.y, SPAWN_CLEARANCE, box)));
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
