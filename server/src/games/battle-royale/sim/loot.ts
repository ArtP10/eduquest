import type { Balance } from '../balance.js';
import { applyAmmo, applyBoost, applyHealth } from './health.js';
import type { Rng } from './rng.js';
import type { SimPlayer } from './types.js';

/**
 * Chest loot (design.md §5): exactly three kinds, defined as data. Weights
 * and amounts come from `balance.ts`, so tuning never touches this code.
 * Only a correct chest answer rolls; the roll uses the match's seeded RNG.
 */

export type LootKind = 'ammo' | 'health' | 'speed';

export interface LootDefinition {
  kind: LootKind;
  /** Relative weight of the roll; 0 or less never drops. */
  weight: number;
  /** Mudballs added (ammo), HP restored (health) or boost duration in ms (speed). */
  amount: number;
}

/** What a roll actually gave the player (after caps). */
export interface LootGrant {
  kind: LootKind;
  /**
   * Mudballs actually added (ammo) or HP actually restored (health), after
   * the caps; may be 0 when already full. Omitted for speed (the boost end
   * time is in the synced state).
   */
  amount?: number;
}

/** The loot table built from the balance. */
export function lootTable(balance: Balance): LootDefinition[] {
  return [
    { kind: 'ammo', weight: balance.lootWeights.ammo, amount: balance.ammoLoot },
    { kind: 'health', weight: balance.lootWeights.health, amount: balance.healthLoot },
    { kind: 'speed', weight: balance.lootWeights.speed, amount: balance.speedBoostMs }
  ];
}

/**
 * Weighted pick: each entry with a positive weight wins with probability
 * weight / total. Undefined if no entry can drop.
 */
export function rollLoot(table: readonly LootDefinition[], rng: Rng): LootDefinition | undefined {
  let total = 0;
  for (const entry of table) if (entry.weight > 0 && Number.isFinite(entry.weight)) total += entry.weight;
  if (!(total > 0)) return undefined;
  let pick = rng() * total;
  let last: LootDefinition | undefined;
  for (const entry of table) {
    if (!(entry.weight > 0) || !Number.isFinite(entry.weight)) continue;
    last = entry;
    pick -= entry.weight;
    if (pick < 0) return entry;
  }
  return last; // float rounding at the top end
}

/** Applies a loot definition immediately (no inventory), respecting the caps. */
export function applyLoot(player: SimPlayer, loot: LootDefinition, timeMs: number, balance: Balance): LootGrant {
  switch (loot.kind) {
    case 'ammo':
      return { kind: 'ammo', amount: applyAmmo(player, loot.amount, balance.maxAmmo) };
    case 'health':
      return { kind: 'health', amount: applyHealth(player, loot.amount, balance.maxHealth) };
    case 'speed':
      applyBoost(player, timeMs, loot.amount);
      return { kind: 'speed' };
  }
}
