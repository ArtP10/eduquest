import type { Balance } from '../balance.js';
import { segmentAabbHit, segmentCircleHit, type Aabb, type Vec2 } from './geometry.js';
import type { SimPlayer, SimProjectile } from './types.js';

type ProjectileBalance = Pick<
  Balance,
  'throwCooldownMs' | 'mudballSpeed' | 'mudballRange' | 'mudballRadius' | 'playerRadius'
>;

export type ThrowRejection = 'knocked-out' | 'no-ammo' | 'cooldown' | 'no-aim';

export type ThrowResult =
  | { ok: true; projectile: SimProjectile }
  | { ok: false; reason: ThrowRejection };

/**
 * Throws a mudball from the edge of the thrower toward `aim` (a unit vector;
 * see `sanitizeAim`). Consumes one mudball and starts the cooldown. No
 * mudball leaves when the thrower is knocked out, has none left, is still
 * cooling down, or gave no direction.
 */
export function tryThrow(
  player: SimPlayer,
  aim: Vec2 | undefined,
  timeMs: number,
  id: string,
  balance: ProjectileBalance
): ThrowResult {
  if (!player.alive) return { ok: false, reason: 'knocked-out' };
  if (!aim) return { ok: false, reason: 'no-aim' };
  if (player.ammo <= 0) return { ok: false, reason: 'no-ammo' };
  if (timeMs - player.lastThrowMs < balance.throwCooldownMs) return { ok: false, reason: 'cooldown' };

  player.ammo -= 1;
  player.lastThrowMs = timeMs;
  player.aimX = aim.x;
  player.aimY = aim.y;
  const spawnX = player.x + aim.x * balance.playerRadius;
  const spawnY = player.y + aim.y * balance.playerRadius;
  return {
    ok: true,
    projectile: {
      id,
      ownerId: player.id,
      x: spawnX,
      y: spawnY,
      vx: aim.x * balance.mudballSpeed,
      vy: aim.y * balance.mudballSpeed,
      spawnX,
      spawnY,
      travelled: 0
    }
  };
}

export type ProjectileOutcome =
  | { kind: 'flying' }
  | { kind: 'hit'; targetId: string }
  | { kind: 'blocked' }
  | { kind: 'expired' };

export interface ProjectileWorld {
  size: number;
  obstacles: readonly Aabb[];
}

/**
 * Advances one mudball by `dtSeconds` with a swept test (no tunneling at any
 * tick rate): it hits the FIRST thing along its path — another living
 * player (never the thrower, never a knocked-out player) or an obstacle /
 * the map edge — and otherwise expires at max range. Mutates the position;
 * the caller removes the mudball unless the outcome is `flying`.
 */
export function stepProjectile(
  projectile: SimProjectile,
  dtSeconds: number,
  players: Iterable<SimPlayer>,
  world: ProjectileWorld,
  balance: ProjectileBalance
): ProjectileOutcome {
  const speed = Math.hypot(projectile.vx, projectile.vy);
  const remaining = balance.mudballRange - projectile.travelled;
  const distance = Math.min(speed * dtSeconds, Math.max(0, remaining));
  const from = { x: projectile.x, y: projectile.y };
  const delta = speed > 0 ? { x: (projectile.vx / speed) * distance, y: (projectile.vy / speed) * distance } : { x: 0, y: 0 };

  let bestT = Infinity;
  let best: ProjectileOutcome = { kind: 'flying' };

  for (const box of world.obstacles) {
    const t = segmentAabbHit(from, delta, box, balance.mudballRadius);
    if (t !== undefined && t < bestT) {
      bestT = t;
      best = { kind: 'blocked' };
    }
  }
  // Leaving the map counts as hitting its edge.
  const endX = from.x + delta.x;
  const endY = from.y + delta.y;
  if (endX < 0 || endY < 0 || endX > world.size || endY > world.size) {
    const t = exitFraction(from, delta, world.size);
    if (t < bestT) {
      bestT = t;
      best = { kind: 'blocked' };
    }
  }
  const hitRadius = balance.playerRadius + balance.mudballRadius;
  for (const player of players) {
    if (!player.alive || player.id === projectile.ownerId) continue;
    const t = segmentCircleHit(from, delta, player, hitRadius);
    // On a tie the player wins: it is touched before the mudball reaches the box.
    if (t !== undefined && t <= bestT) {
      bestT = t;
      best = { kind: 'hit', targetId: player.id };
    }
  }

  const travelledT = best.kind === 'flying' ? 1 : bestT;
  projectile.x = from.x + delta.x * travelledT;
  projectile.y = from.y + delta.y * travelledT;
  projectile.travelled += distance * travelledT;

  if (best.kind !== 'flying') return best;
  return projectile.travelled >= balance.mudballRange - 1e-6 ? { kind: 'expired' } : best;
}

/** Fraction of `delta` at which a segment starting inside [0, size]² leaves it. */
function exitFraction(from: Vec2, delta: Vec2, size: number): number {
  let t = 1;
  if (delta.x > 0) t = Math.min(t, (size - from.x) / delta.x);
  if (delta.x < 0) t = Math.min(t, -from.x / delta.x);
  if (delta.y > 0) t = Math.min(t, (size - from.y) / delta.y);
  if (delta.y < 0) t = Math.min(t, -from.y / delta.y);
  return Math.max(0, t);
}
