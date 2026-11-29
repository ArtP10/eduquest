import type { GameDefinition } from '../../platform/games.js';
import { BATTLE_ROYALE_GAME_ID, getSessionStatus } from './room.js';
import { attachBattleRoyaleTransport, type BattleRoyaleTransport } from './transport.js';

let attached: BattleRoyaleTransport | undefined;

export const battleRoyaleGame: GameDefinition = {
  id: BATTLE_ROYALE_GAME_ID,
  attach(ctx) {
    // Colyseus' matchmaker is a process-wide singleton: one attach per process.
    if (attached) throw new Error('battle-royale is already attached');
    // The battle royale owns its transport: Colyseus on the shared HTTP
    // server, scoped to /games/battle-royale (see transport.ts).
    attached = attachBattleRoyaleTransport(ctx);
  },
  getStatus: getSessionStatus
};

/** For tests and scripts that boot the game in-process; not part of the platform contract. */
export function getBattleRoyaleTransport(): BattleRoyaleTransport | undefined {
  return attached;
}
