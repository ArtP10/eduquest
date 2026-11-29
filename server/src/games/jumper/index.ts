import { Server } from 'socket.io';
import type { ClientToServerEvents, ServerToClientEvents } from '@eduquest/shared/games/jumper/events';
import type { GameDefinition } from '../../platform/games.js';
import { JUMPER_GAME_ID, getRoomStatus } from './room.js';
import type { JumperSocketData } from './match.js';
import { registerJumperHandlers } from './socket-handlers.js';

export const JUMPER_NAMESPACE = '/jumper';

export const jumperGame: GameDefinition = {
  id: JUMPER_GAME_ID,
  attach(ctx) {
    // Jumper owns its transport: a Socket.IO server on the shared HTTP
    // server, serving only the `/jumper` namespace (the platform creates none).
    const io = new Server<ClientToServerEvents, ServerToClientEvents, Record<string, never>, JumperSocketData>(
      ctx.httpServer,
      { cors: { origin: ctx.clientOrigin } }
    );
    registerJumperHandlers(io.of(JUMPER_NAMESPACE), ctx);
  },
  getStatus: getRoomStatus
};
