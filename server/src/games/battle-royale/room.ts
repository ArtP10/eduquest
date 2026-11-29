import { Room, type Client } from '@colyseus/core';
import type { BrCreateOptions, BrJoinOptions } from '@eduquest/shared/games/battle-royale/messages';
import type { GameRoomStatus } from '../../platform/games.js';
import type { RoomDirectory } from '../../platform/rooms.js';
import { BattleRoyaleState } from './state.js';

export const BATTLE_ROYALE_GAME_ID = 'battle-royale';
export const BATTLE_ROYALE_MAX_PLAYERS = 30;

/**
 * Live sessions owned by this game, keyed by Colyseus room id (the directory
 * `sessionRef`). The platform reaches it only through `getStatus`.
 */
const sessions = new Map<string, { code: string; status: GameRoomStatus }>();

export function getSessionStatus(roomId: string): GameRoomStatus | undefined {
  return sessions.get(roomId)?.status;
}

export interface BattleRoyaleRoomDeps {
  rooms: RoomDirectory;
}

/**
 * Builds the room class with its dependencies closed over, instead of passing
 * them through Colyseus `defaultOptions`: those are merged with client-sent
 * options, so a client could override them.
 *
 * Spike stub (tasks 1.3/1.4): registers itself in the platform directory on
 * create and removes itself on dispose. Lifecycle, auth and simulation come
 * in phase 3.
 */
export function createBattleRoyaleRoom({ rooms }: BattleRoyaleRoomDeps) {
  return class BattleRoyaleRoom extends Room<{ state: BattleRoyaleState }> {
    state = new BattleRoyaleState();
    maxClients = BATTLE_ROYALE_MAX_PLAYERS;

    private code = '';

    onCreate(_options: BrCreateOptions) {
      this.code = rooms.generateCode();
      rooms.register({
        code: this.code,
        inviteLink: rooms.buildInviteLink(this.code),
        gameId: BATTLE_ROYALE_GAME_ID,
        sessionRef: this.roomId
      });
      sessions.set(this.roomId, { code: this.code, status: 'lobby' });
      this.state.code = this.code;

      // Spike-only echo, used by the coexistence test and the load-test
      // script to measure input round trips. Replaced by real inputs in 3.4.
      this.onMessage('ping', (client, payload: unknown) => client.send('pong', payload));
      this.onMessage('*', () => {
        // Inputs are accepted and dropped until the simulation exists (3.4).
      });
    }

    onJoin(_client: Client, _options?: BrJoinOptions) {
      this.state.playerCount = this.clients.length;
    }

    onLeave(_client: Client) {
      this.state.playerCount = this.clients.length;
    }

    onDispose() {
      sessions.delete(this.roomId);
      rooms.remove(this.code);
    }
  };
}
