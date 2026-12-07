import type { Type } from '@angular/core';
import type { Routes } from '@angular/router';
import type { GameRoomClient } from './game-room-client';

/** Client-side description of a playable game. */
export interface ClientGameDefinition {
  id: string;
  name: string;
  minPlayers: number;
  maxPlayers: number;
  /** Absolute app route hosting the game's in-room experience (lazy-loaded). */
  route: string;
  /** Lazy child routes mounted at `route`; keeps game code (and engines like Phaser) out of the initial bundle. */
  loadRoutes: () => Promise<Routes>;
  /** Lazy reference to the game's root-provided room client (its transport). */
  loadClient: () => Promise<Type<GameRoomClient>>;
}

/**
 * The only place platform code references game modules — and only through
 * `import()`, so each game stays in its own lazy chunk.
 */
export const GAME_REGISTRY: readonly ClientGameDefinition[] = [
  {
    id: 'jumper',
    name: 'Jumper',
    // The server's room:start requires at least one player.
    minPlayers: 1,
    // The server enforces no upper bound on Jumper room size.
    maxPlayers: Number.POSITIVE_INFINITY,
    route: '/games/jumper',
    loadRoutes: () => import('../games/jumper/jumper.routes').then((m) => m.JUMPER_ROUTES),
    loadClient: () => import('../games/jumper/jumper-socket.service').then((m) => m.JumperSocketService)
  },
  {
    id: 'battle-royale',
    name: 'Battle Royale',
    // Mirrors the server's balance (minPlayers / maxPlayers).
    minPlayers: 2,
    maxPlayers: 30,
    route: '/games/battle-royale',
    loadRoutes: () => import('../games/battle-royale/battle-royale.routes').then((m) => m.BATTLE_ROYALE_ROUTES),
    loadClient: () => import('../games/battle-royale/battle-royale-client').then((m) => m.BattleRoyaleClient)
  }
];

/** Game used when the user doesn't pick one (the lobby's game picker starts on it). */
export const DEFAULT_GAME_ID = GAME_REGISTRY[0].id;

export function findGame(gameId: string | null | undefined): ClientGameDefinition | undefined {
  return GAME_REGISTRY.find((game) => game.id === gameId);
}
