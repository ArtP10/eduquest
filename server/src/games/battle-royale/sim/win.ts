import type { SimPlayer } from './types.js';

export interface WinCheck {
  ended: boolean;
  /** The last player still in the match; undefined when nobody is left (a draw). */
  winnerId: string | undefined;
}

/**
 * The match ends when at most one player is still in it. With one left,
 * that player wins; with none (everyone remaining knocked out on the same
 * tick) the match is a draw: no winner, and the players of that last
 * knock-out share first place (see `knockOutBatchPlacement`).
 */
export function checkWinCondition(players: Iterable<SimPlayer>): WinCheck {
  let alive: SimPlayer | undefined;
  let count = 0;
  for (const player of players) {
    if (!player.alive) continue;
    count++;
    alive = player;
    if (count > 1) return { ended: false, winnerId: undefined };
  }
  return { ended: true, winnerId: count === 1 ? alive!.id : undefined };
}

/**
 * Placement for a batch of players knocked out together (one tick, or a
 * single knock-out outside a tick), called once the whole batch is out:
 * players still in the match + 1. Ties share the best placement of the tie
 * group (standard competition ranking): out of 3, two knocked out together
 * with one left are both 2nd; the first one out of 30 alone is 30th; if
 * nobody is left (a draw) the batch shares 1st. Never depends on join order.
 */
export function knockOutBatchPlacement(players: Iterable<SimPlayer>): number {
  let alive = 0;
  for (const player of players) if (player.alive) alive++;
  return alive + 1;
}
