import type { SimPlayer } from './types.js';

/**
 * Health, ammo and boost effects. The chest loot flow (phase 4) reuses the
 * `apply*` helpers, so they enforce the caps themselves.
 */

/**
 * Removes `amount` HP from a player still in the match. Returns true when
 * this damage took the player to zero (the caller then knocks them out).
 * A knocked-out player can't be damaged again.
 */
export function applyDamage(player: SimPlayer, amount: number): boolean {
  if (!player.alive || !(amount > 0)) return false;
  player.health = Math.max(0, player.health - amount);
  return player.health === 0;
}

/** Heals up to `maxHealth`. Returns the HP actually gained. */
export function applyHealth(player: SimPlayer, amount: number, maxHealth: number): number {
  if (!player.alive || !(amount > 0)) return 0;
  const before = player.health;
  player.health = Math.min(maxHealth, player.health + amount);
  return player.health - before;
}

/** Adds mudballs up to `maxAmmo`. Returns the mudballs actually added. */
export function applyAmmo(player: SimPlayer, amount: number, maxAmmo: number): number {
  if (!player.alive || !(amount > 0)) return 0;
  const before = player.ammo;
  player.ammo = Math.min(maxAmmo, player.ammo + amount);
  return player.ammo - before;
}

/**
 * Starts or refreshes a speed boost lasting `durationMs` from `timeMs`.
 * Boosts don't stack: a second boost only resets the timer (never shortens it),
 * and the speed multiplier is a flag, not a counter.
 */
export function applyBoost(player: SimPlayer, timeMs: number, durationMs: number): void {
  if (!player.alive || !(durationMs > 0)) return;
  player.boostUntilMs = Math.max(player.boostUntilMs, timeMs + durationMs);
}
