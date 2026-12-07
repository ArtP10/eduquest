import { InjectionToken } from '@angular/core';
import { Client } from '@colyseus/sdk';
import {
  BATTLE_ROYALE_HTTP_PREFIX,
  BATTLE_ROYALE_ROOM_NAME,
  type BrCreateOptions,
  type BrJoinOptions,
  type BrRoomLookupResponse
} from '@eduquest/shared/games/battle-royale/messages';
import type { BrSyncedState } from '@eduquest/shared/games/battle-royale/state';
import { environment } from '../../../environments/environment';

/**
 * The slice of a Colyseus SDK `Room` the battle royale client uses. Keeping it
 * this narrow lets unit tests drive the client with a plain fake room, and
 * keeps SDK-specific calls in this file.
 */
export interface BrRoomConnection {
  readonly roomId: string;
  readonly sessionId: string;
  /** Undefined until the first full state arrives. */
  readonly state: BrSyncedState | undefined;
  /** Fires after every applied patch (20 Hz while playing). */
  onStateChange(callback: (state: BrSyncedState) => void): unknown;
  onMessage(type: string, callback: (payload: unknown) => void): unknown;
  onLeave(callback: (code: number) => void): unknown;
  send(type: string, payload?: unknown): void;
  leave(consented?: boolean): Promise<unknown>;
}

/** Opens battle royale rooms; the default implementation talks to the Colyseus server. */
export interface BrConnector {
  create(options: BrCreateOptions): Promise<BrRoomConnection>;
  /** Resolves the platform room code to the Colyseus room and joins it; null when the code is unknown. */
  join(roomCode: string, options: BrJoinOptions): Promise<BrRoomConnection | null>;
}

/** Colyseus endpoint of the battle royale on the shared server. */
export const BR_ENDPOINT = `${environment.apiUrl}${BATTLE_ROYALE_HTTP_PREFIX}`;

export function createColyseusConnector(endpoint: string = BR_ENDPOINT): BrConnector {
  const client = new Client(endpoint);
  return {
    async create(options) {
      return (await client.create(BATTLE_ROYALE_ROOM_NAME, options)) as unknown as BrRoomConnection;
    },
    async join(roomCode, options) {
      // The platform's GET /rooms/:code only says which game a code belongs
      // to; the Colyseus room id comes from the game's own resolver (design §2).
      const res = await fetch(`${endpoint}/rooms/${encodeURIComponent(roomCode)}`);
      if (res.status === 404) return null;
      if (!res.ok) throw new Error(`Room lookup failed with status ${res.status}`);
      const { roomId } = (await res.json()) as BrRoomLookupResponse;
      return (await client.joinById(roomId, options)) as unknown as BrRoomConnection;
    }
  };
}

export const BR_CONNECTOR = new InjectionToken<BrConnector>('BR_CONNECTOR', {
  providedIn: 'root',
  factory: () => createColyseusConnector()
});
