import type { Balance } from '../balance.js';
import { clamp, pushCircleOutOfAabb, type Aabb, type Vec2 } from './geometry.js';
import type { SimPlayer } from './types.js';

export interface CollisionWorld {
  /** Square map side; positions stay in [radius, size - radius]. */
  size: number;
  obstacles: readonly Aabb[];
}

export function isBoosted(player: Pick<SimPlayer, 'boostUntilMs'>, timeMs: number): boolean {
  return timeMs < player.boostUntilMs;
}

/** Current top speed, px/s: base speed, times the boost multiplier while boosted. */
export function currentSpeed(
  player: Pick<SimPlayer, 'boostUntilMs'>,
  timeMs: number,
  balance: Pick<Balance, 'baseSpeed' | 'speedBoostMultiplier'>
): number {
  return isBoosted(player, timeMs) ? balance.baseSpeed * balance.speedBoostMultiplier : balance.baseSpeed;
}

/**
 * Keeps a circle inside the map and out of every obstacle. Two passes so a
 * push out of one box into a neighbor is corrected too.
 */
export function resolveCollisions(x: number, y: number, radius: number, world: CollisionWorld): Vec2 {
  let pos = { x, y };
  for (let pass = 0; pass < 2; pass++) {
    for (const box of world.obstacles) pos = pushCircleOutOfAabb(pos.x, pos.y, radius, box);
    pos = { x: clamp(pos.x, radius, world.size - radius), y: clamp(pos.y, radius, world.size - radius) };
  }
  return pos;
}

/**
 * New position after moving `from` along `direction` (length <= 1, as
 * produced by `sanitizeMove`) at `speed` for `dtSeconds`. The length is
 * re-capped here, so a direction longer than 1 can never exceed `speed`.
 */
export function movePlayer(
  from: Vec2,
  direction: Vec2,
  speed: number,
  dtSeconds: number,
  radius: number,
  world: CollisionWorld
): Vec2 {
  const len = Math.hypot(direction.x, direction.y);
  if (!(len > 0) || !(dtSeconds > 0)) return { x: from.x, y: from.y };
  const scale = (Math.min(len, 1) / len) * speed * dtSeconds;
  return resolveCollisions(from.x + direction.x * scale, from.y + direction.y * scale, radius, world);
}
