import { Router } from 'express';
import type { RoomDirectory } from './rooms.js';
import type { GameRegistry, GameRoomStatus } from './games.js';

export interface RoomLookupResponse {
  code: string;
  gameId: string;
  /** 'unknown' only when the owning game doesn't report session status. */
  status: GameRoomStatus | 'unknown';
}

/** Game-agnostic `GET /rooms/:code` — resolves a code/invite link to its game before connecting. */
export function createRoomLookupRouter({ rooms, games }: { rooms: RoomDirectory; games: GameRegistry }): Router {
  const router = Router();

  router.get('/rooms/:code', (req, res) => {
    const code = String(req.params['code'] ?? '').toUpperCase();
    const entry = rooms.get(code);
    if (!entry) {
      res.status(404).json({ error: 'Room not found.' });
      return;
    }
    const game = games.get(entry.gameId);
    let status: RoomLookupResponse['status'] = 'unknown';
    if (game?.getStatus) {
      const gameStatus = game.getStatus(entry.sessionRef);
      if (!gameStatus) {
        // Directory entry outlived its game session.
        res.status(404).json({ error: 'Room not found.' });
        return;
      }
      status = gameStatus;
    }
    const body: RoomLookupResponse = { code: entry.code, gameId: entry.gameId, status };
    res.json(body);
  });

  return router;
}
