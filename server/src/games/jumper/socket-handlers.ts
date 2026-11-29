import type { GameContext } from '../../platform/games.js';
import {
  createRoom,
  getRoom,
  deleteRoom,
  addPlayer,
  removePlayerBySocketId,
  setPlayerPosition
} from './room.js';
import {
  startMatch,
  submitAnswer,
  reportClimbProgress,
  broadcastLobby,
  type JumperNamespace,
  type JumperRuntime
} from './match.js';

/**
 * Registers every Jumper socket event on the `/jumper` namespace. Event names,
 * payloads and acks are unchanged from the pre-restructure default namespace.
 */
export function registerJumperHandlers(nsp: JumperNamespace, ctx: Pick<GameContext, 'rooms' | 'platform'>): void {
  const rt: JumperRuntime = { io: nsp, platform: ctx.platform };

  /** Resolves an optional socket-payload authToken to a userId, or undefined for a missing/invalid token — never throws, never rejects the caller (see design.md decision 1). */
  async function resolveSocketUserId(authToken?: string): Promise<string | undefined> {
    if (!authToken) return undefined;
    return (await ctx.platform.auth.verifyToken(authToken))?.userId;
  }

  nsp.on('connection', (socket) => {
    socket.on('room:create', async ({ displayName, quizId, authToken }, ack) => {
      if (!displayName || typeof displayName !== 'string') {
        ack({ ok: false, error: 'Se requiere un nombre para mostrar.' });
        return;
      }
      if (!quizId || typeof quizId !== 'string') {
        ack({ ok: false, error: 'Se requiere seleccionar un quiz.' });
        return;
      }
      const quiz = await ctx.platform.quizzes.getForPlay(quizId);
      if (!quiz) {
        ack({ ok: false, error: 'No se pudo cargar el quiz seleccionado.' });
        return;
      }
      // Resolved before the room exists so room creation and adding its host
      // stay one synchronous step (no window with an empty registered room).
      const userId = await resolveSocketUserId(authToken);
      // The creator may have dropped during the awaits above; `disconnect`
      // already ran with no roomCode set, so creating now would orphan a room.
      if (!socket.connected) return;
      const room = createRoom(ctx.rooms, { quiz });
      const { playerId, isHost } = addPlayer(room, { displayName, socketId: socket.id, userId });

      socket.join(room.code);
      socket.data.roomCode = room.code;
      socket.data.playerId = playerId;

      ack({
        ok: true,
        roomCode: room.code,
        inviteLink: room.inviteLink,
        playerId,
        isHost,
        platformSeed: room.platformSeed
      });
      broadcastLobby(rt, room);
    });

    socket.on('room:join', async ({ roomCode, displayName, authToken }, ack) => {
      if (!roomCode || !displayName) {
        ack({ ok: false, error: 'Se requieren el código de sala y un nombre para mostrar.' });
        return;
      }
      // Resolved up front (it never fails or rejects) so the room lookup,
      // lobby-status check and addPlayer below stay one synchronous step.
      const userId = await resolveSocketUserId(authToken);
      // Same guard as room:create: a socket that dropped during the await must
      // not be added to the room as a ghost "connected" player.
      if (!socket.connected) return;
      const room = getRoom(String(roomCode).toUpperCase());
      if (!room) {
        ack({ ok: false, error: 'Sala no encontrada.' });
        return;
      }
      if (room.status !== 'lobby') {
        ack({ ok: false, error: 'Esta sala ya comenzó y ya no se puede unir.' });
        return;
      }

      const { playerId, isHost } = addPlayer(room, { displayName, socketId: socket.id, userId });
      socket.join(room.code);
      socket.data.roomCode = room.code;
      socket.data.playerId = playerId;

      ack({ ok: true, roomCode: room.code, playerId, isHost, platformSeed: room.platformSeed });
      broadcastLobby(rt, room);
    });

    socket.on('room:start', (ack) => {
      const { roomCode, playerId } = socket.data;
      const room = roomCode ? getRoom(roomCode) : null;
      if (!room) {
        ack({ ok: false, error: 'Sala no encontrada.' });
        return;
      }
      if (room.hostPlayerId !== playerId) {
        ack({ ok: false, error: 'Solo el anfitrión puede iniciar la partida.' });
        return;
      }
      if (room.status !== 'lobby') {
        ack({ ok: false, error: 'La partida ya comenzó.' });
        return;
      }
      if (room.players.size < 1 || !room.quiz) {
        ack({ ok: false, error: 'La sala necesita al menos un jugador y un cuestionario para iniciar.' });
        return;
      }

      startMatch(rt, room);
      ack({ ok: true });
    });

    socket.on('answer:submit', ({ choiceIndex }, ack) => {
      const { roomCode, playerId } = socket.data;
      const room = roomCode ? getRoom(roomCode) : null;
      if (!room || !playerId) {
        ack({ ok: false, error: 'Sala no encontrada.' });
        return;
      }
      const result = submitAnswer(rt, room, playerId, choiceIndex);
      ack(result.accepted ? { ok: true } : { ok: false, error: result.reason });
    });

    socket.on('climb:progress', ({ progress }) => {
      const { roomCode, playerId } = socket.data;
      const room = roomCode ? getRoom(roomCode) : null;
      if (!room || !playerId || typeof progress !== 'number') return;
      reportClimbProgress(rt, room, playerId, progress);
    });

    socket.on('player:move', ({ x, y, facingRight, animKey }) => {
      const { roomCode, playerId } = socket.data;
      const room = roomCode ? getRoom(roomCode) : null;
      if (!room || !playerId) return;
      if (typeof x !== 'number' || typeof y !== 'number' || !Number.isFinite(x) || !Number.isFinite(y)) return;
      if (animKey !== 'idle' && animKey !== 'walk' && animKey !== 'jump') return;
      setPlayerPosition(room, playerId, { x, y, facingRight: Boolean(facingRight), animKey });
    });

    socket.on('disconnect', () => {
      const { roomCode } = socket.data;
      if (!roomCode) return;
      const room = getRoom(roomCode);
      if (!room) return;

      removePlayerBySocketId(room, socket.id);

      if (room.status === 'lobby') {
        if (room.players.size === 0) {
          deleteRoom(ctx.rooms, room.code);
        } else {
          broadcastLobby(rt, room);
        }
      }
    });
  });
}
