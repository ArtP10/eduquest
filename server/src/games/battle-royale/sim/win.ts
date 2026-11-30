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
 * knock-out share first place (see `resolveWinCondition`).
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
 * Placement for players knocked out now: the number of players still in the
 * match before it, so the first one out of 30 is 30th. Players knocked out on
 * the same tick share it (the count is taken once, at the start of the
 * tick's resolution), so the result never depends on join order.
 */
export function nextKnockOutPlacement(players: Iterable<SimPlayer>): number {
  let alive = 0;
  for (const player of players) if (player.alive) alive++;
  return alive;
}
