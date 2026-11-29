import type { RoomCreateResponse, RoomJoinResponse, RoomStartResponse } from '@eduquest/shared/platform/events';

/**
 * What the platform needs from a game's client to drive the game-agnostic
 * room flow (create, join, start, leave). Each game implements it on top of
 * its own transport and writes room/lobby/leaderboard/end-of-match state into
 * the platform `RoomSession` store. The platform reaches an implementation
 * only through the game registry's lazy `loadClient()` reference.
 */
export interface GameRoomClient {
  createRoom(displayName: string, quizId?: string): Promise<RoomCreateResponse>;
  joinRoom(roomCode: string, displayName: string): Promise<RoomJoinResponse>;
  startMatch(): Promise<RoomStartResponse>;
  /** Leaves the current room and resets the game's own state (transport, game-only signals, game audio). */
  leaveRoom(): void;
}
