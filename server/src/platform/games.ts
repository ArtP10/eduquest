import type { Server as HttpServer } from 'node:http';
import type { RoomDirectory } from './rooms.js';
import type { PlatformServices } from './services.js';

export type GameRoomStatus = 'lobby' | 'playing' | 'ended';

/**
 * What a game receives when it attaches. Transport-neutral on purpose: a game
 * builds whatever transport it needs (Socket.IO namespace, Colyseus server…)
 * on `httpServer` — the platform itself creates none.
 */
export interface GameContext {
  httpServer: HttpServer;
  rooms: RoomDirectory;
  platform: PlatformServices;
  /** Browser origin allowed to reach the game's transport (CORS). */
  clientOrigin: string;
}

export interface GameDefinition {
  id: string;
  /** The game owns its transport AND its room state. */
  attach(ctx: GameContext): void;
  /** Status of a game session, for `GET /rooms/:code`; undefined if the session no longer exists. */
  getStatus?(sessionRef: string): GameRoomStatus | undefined;
}

export interface GameRegistry {
  get(id: string): GameDefinition | undefined;
  list(): GameDefinition[];
  attachAll(ctx: GameContext): void;
}

export function createGameRegistry(games: GameDefinition[]): GameRegistry {
  const byId = new Map<string, GameDefinition>();
  for (const game of games) {
    if (byId.has(game.id)) throw new Error(`Game "${game.id}" is registered twice`);
    byId.set(game.id, game);
  }
  return {
    get: (id) => byId.get(id),
    list: () => [...byId.values()],
    attachAll(ctx) {
      for (const game of byId.values()) game.attach(ctx);
    }
  };
}
