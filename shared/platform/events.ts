// Game-agnostic contract types shared by the Eduquest platform and every game:
// room create/join bases, lobby, leaderboard and end-of-match stats.
// Must not reference any game-specific concept (modifiers, positions, seeds, ...).

export interface QuestionPayload {
  text: string;
  choices: string[];
}

export interface LobbyPlayer {
  playerId: string;
  displayName: string;
  isHost: boolean;
}

export interface LeaderboardEntry {
  playerId: string;
  displayName: string;
  /** Climb height — the value that decides ranking. */
  points: number;
  /** Number of correctly-answered questions. */
  score: number;
  /** Number of questions answered (scored) so far — stops incrementing once a player disconnects, rather than counting every remaining question as a silent wrong answer. */
  answered: number;
  rank: number;
  /** False once this player has disconnected mid-match (see rooms.ts removePlayerBySocketId) — still shown on the leaderboard with their last-known standing, but frozen from further scoring. */
  connected: boolean;
}

export interface PlacementEntry {
  playerId: string;
  rank: number;
  climbProgress: number;
}

// --- Client -> Server ---

export interface RoomCreateRequest {
  displayName: string;
  /** Optional: a mock quiz id, or a published quiz id chosen from the Quiz Library (GET /quizzes/published). Omitted or unresolvable falls back to a random mock quiz. */
  quizId?: string;
  /** Optional: the caller's JWT access token, so the resulting match/player can be attributed to their account. Missing or invalid is never rejected — treated as a guest. */
  authToken?: string;
}

export interface RoomCreateResponse {
  ok: boolean;
  error?: string;
  roomCode?: string;
  inviteLink?: string;
  playerId?: string;
  isHost?: boolean;
}

export interface RoomJoinRequest {
  roomCode: string;
  displayName: string;
  /** Optional: the caller's JWT access token, so the resulting match/player can be attributed to their account. Missing or invalid is never rejected — treated as a guest. */
  authToken?: string;
}

export interface RoomJoinResponse {
  ok: boolean;
  error?: string;
  roomCode?: string;
  playerId?: string;
  isHost?: boolean;
}

export interface RoomStartResponse {
  ok: boolean;
  error?: string;
}

export interface AnswerSubmitRequest {
  choiceIndex: number;
}

export interface AnswerSubmitResponse {
  ok: boolean;
  error?: string;
}

// --- Server -> Clients (room broadcast) ---

export interface LobbyUpdateEvent {
  players: LobbyPlayer[];
}

/** Per-question correct/total breakdown, scoped to one match (see MatchEndedEvent). */
export interface MatchQuestionStat {
  questionIndex: number;
  correctCount: number;
  totalCount: number;
  percentCorrect: number;
}

/** A quiz's aggregate percent-correct across every match ever recorded for it. */
export interface QuizGlobalStats {
  percentCorrect: number;
  averageGrade: number;
}

/** One room player's identity in the persisted match, once persistMatch has run — lets the live end screen drill into that player's answers exactly like the historical match-detail page does. */
export interface MatchEndedPlayer {
  playerId: string;
  matchPlayerId: string;
  userId: string | null;
}

export interface MatchEndedEvent {
  leaderboard: LeaderboardEntry[];
  placements: PlacementEntry[];
  quizTitle: string;
  /** This match's own aggregate percent-correct across every answer submitted in it — computed in-memory, always present, independent of match-history persistence. */
  matchAverageGrade: number;
  questionStats: MatchQuestionStat[];
  /** All-time percent-correct across every OTHER recorded match of this quiz. This match's own answers are already persisted by the time this event fires (persistMatch is awaited before match:ended is emitted — see match.ts's endMatch), so once this match itself has been recorded once, its own answers ARE counted here too. Null if this quiz has no prior recorded plays, or the historical lookup failed. */
  quizGlobalStats: QuizGlobalStats | null;
  /** The persisted match's id, or null if persistence failed — used to drill into individual player answers via the same endpoint the historical match-detail page uses. Null means `players` is empty and drill-down isn't available for this match. */
  matchId: string | null;
  players: MatchEndedPlayer[];
}

export interface LeaderboardUpdateEvent {
  leaderboard: LeaderboardEntry[];
}
