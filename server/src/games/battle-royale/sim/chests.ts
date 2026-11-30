import type { Vec2 } from './geometry.js';
import type { SimPlayer } from './types.js';

/**
 * Chest entities and the open-request rules (design.md §4). A chest is
 * `closed` until a player opens it, `locked` to that player while they answer
 * its question, and `opened` (consumed) once the question resolves, whatever
 * the outcome. Each chest is opened at most once per match.
 */

export type ChestState = 'closed' | 'locked' | 'opened';

export interface SimChest {
  id: string;
  x: number;
  y: number;
  state: ChestState;
  /** The player answering this chest's question while `locked`. */
  lockedBy: string | undefined;
}

/** Why an `openChest` request was refused (mirrors the shared reject reasons). */
export type OpenChestRejection = 'out-of-range' | 'chest-unavailable' | 'already-answering' | 'knocked-out';

/** Chest ids are short and stable per match: `c0`, `c1`, ... in position order. */
export function createChests(positions: readonly Vec2[]): Map<string, SimChest> {
  const chests = new Map<string, SimChest>();
  positions.forEach((p, i) => {
    const id = `c${i}`;
    chests.set(id, { id, x: p.x, y: p.y, state: 'closed', lockedBy: undefined });
  });
  return chests;
}

/**
 * Checks whether `player` may open `chest` now: still in the match, no other
 * open question, the chest exists and is closed, and its center is within
 * `range` of the player's center. Undefined means allowed.
 */
export function validateOpenChest(
  player: SimPlayer | undefined,
  chest: SimChest | undefined,
  range: number
): OpenChestRejection | undefined {
  if (!player?.alive) return 'knocked-out';
  if (player.answering) return 'already-answering';
  if (!chest || chest.state !== 'closed') return 'chest-unavailable';
  const dx = chest.x - player.x;
  const dy = chest.y - player.y;
  if (dx * dx + dy * dy > range * range) return 'out-of-range';
  return undefined;
}

export function lockChest(chest: SimChest, playerId: string): void {
  chest.state = 'locked';
  chest.lockedBy = playerId;
}

/** Consumes the chest (every outcome, loot or not). */
export function consumeChest(chest: SimChest): void {
  chest.state = 'opened';
  chest.lockedBy = undefined;
}
