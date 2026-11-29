// Socket.IO event contract of the Jumper game, shared between the server and client.
// Platform-level (game-agnostic) types live in `platform/events` and are re-exported
// here so Jumper consumers have a single import point.

import type {
  QuestionPayload,
  LeaderboardEntry,
  LobbyUpdateEvent,
  LeaderboardUpdateEvent,
  MatchEndedEvent,
  RoomCreateRequest,
  RoomCreateResponse,
  RoomJoinRequest,
  RoomJoinResponse,
  RoomStartResponse,
  AnswerSubmitRequest,
  AnswerSubmitResponse
} from '@eduquest/shared/platform/events';

export type {
  QuestionPayload,
  LobbyPlayer,
  LeaderboardEntry,
  PlacementEntry,
  RoomCreateRequest,
  RoomCreateResponse,
  RoomJoinRequest,
  RoomJoinResponse,
  RoomStartResponse,
  AnswerSubmitRequest,
  AnswerSubmitResponse,
  LobbyUpdateEvent,
  LeaderboardUpdateEvent,
  MatchQuestionStat,
  QuizGlobalStats,
  MatchEndedPlayer,
  MatchEndedEvent
} from '@eduquest/shared/platform/events';

export type MatchPhase = 'lobby' | 'climbing' | 'frozen' | 'results' | 'ended';

export type Modifier = 'boost' | 'slowdown' | 'none';

export interface AnswerResult {
  choiceIndex: number | null;
  isCorrect: boolean;
  modifier: Modifier;
}

export type PlayerAnimKey = 'idle' | 'walk' | 'jump';

/** A player's live world-space position and visual state, as reported by their own client. */
export interface PlayerPosition {
  x: number;
  y: number;
  facingRight: boolean;
  animKey: PlayerAnimKey;
}

// --- Client -> Server ---

export interface JumperRoomCreateResponse extends RoomCreateResponse {
  /** Seeds each client's deterministic platform generation, so every player in the room climbs an identical tower. */
  platformSeed?: number;
}

export interface JumperRoomJoinResponse extends RoomJoinResponse {
  /** Seeds each client's deterministic platform generation, so every player in the room climbs an identical tower. */
  platformSeed?: number;
}

export interface ClimbProgressUpdate {
  progress: number;
}

// --- Server -> Clients (room broadcast) ---

export interface MatchClimbStartEvent {
  questionIndex: number;
  totalQuestions: number;
  durationMs: number;
  serverTime: number;
  phaseEndsAt: number;
  leaderboard: LeaderboardEntry[];
  // True for the extra climb after the last question's results, where no
  // next question is coming and the match ends when this phase's timer
  // expires — lets clients label this countdown differently from a normal
  // climb leading into another question.
  isFinal: boolean;
}

export interface MatchFreezeStartEvent {
  questionIndex: number;
  totalQuestions: number;
  question: QuestionPayload;
  durationMs: number;
  serverTime: number;
  phaseEndsAt: number;
}

export interface MatchResultsEvent {
  questionIndex: number;
  correctIndex: number;
  answers: Record<string, AnswerResult>;
  leaderboard: LeaderboardEntry[];
  durationMs: number;
  serverTime: number;
  phaseEndsAt: number;
}

/**
 * A full picture of where everyone else is, keyed by playerId. Only currently
 * connected players appear, and the recipient's own entry is always omitted —
 * a client is the authority on its own position and never needs it echoed back.
 */
export interface PlayersPositionsEvent {
  positions: Record<string, PlayerPosition>;
}

export interface JumperClientToServerEvents {
  'room:create': (req: RoomCreateRequest, ack: (res: JumperRoomCreateResponse) => void) => void;
  'room:join': (req: RoomJoinRequest, ack: (res: JumperRoomJoinResponse) => void) => void;
  'room:start': (ack: (res: RoomStartResponse) => void) => void;
  'answer:submit': (req: AnswerSubmitRequest, ack: (res: AnswerSubmitResponse) => void) => void;
  'climb:progress': (req: ClimbProgressUpdate) => void;
  'player:move': (req: PlayerPosition) => void;
}

export interface JumperServerToClientEvents {
  'lobby:update': (event: LobbyUpdateEvent) => void;
  'match:climb-start': (event: MatchClimbStartEvent) => void;
  'match:freeze-start': (event: MatchFreezeStartEvent) => void;
  'match:results': (event: MatchResultsEvent) => void;
  'match:ended': (event: MatchEndedEvent) => void;
  'leaderboard:update': (event: LeaderboardUpdateEvent) => void;
  'players:positions': (event: PlayersPositionsEvent) => void;
}

/** Short aliases for the Jumper event maps. */
export type ClientToServerEvents = JumperClientToServerEvents;
export type ServerToClientEvents = JumperServerToClientEvents;
