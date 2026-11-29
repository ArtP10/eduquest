import type { Namespace } from 'socket.io';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  LeaderboardEntry,
  AnswerResult,
  PlayerPosition,
  MatchQuestionStat,
  QuizGlobalStats,
  MatchEndedPlayer
} from '@eduquest/shared/games/jumper/events';
import type { MatchResult, PersistedMatch, PlatformServices } from '../../platform/services.js';
import { connectedPlayerIds, getLobbyPlayerList, type MatchAnswerRecord, type Room } from './room.js';
import { rankPlayersByClimbProgress } from './scoring.js';

export interface JumperSocketData {
  roomCode?: string;
  playerId?: string;
}

export type JumperNamespace = Namespace<
  ClientToServerEvents,
  ServerToClientEvents,
  Record<string, never>,
  JumperSocketData
>;

/** What the match loop needs from outside the room: its transport and the platform services. */
export interface JumperRuntime {
  io: Pick<JumperNamespace, 'to'>;
  platform: Pick<PlatformServices, 'matches'>;
}

export interface MatchPlacement {
  playerId: string;
  rank: number;
  climbProgress: number;
}

const CLIMB_DURATION_MS = 8000;
const RESULTS_DISPLAY_MS = 4000;
// After the LAST question's results, every other question would get one
// more climb phase where the boost/slowdown just earned actually plays out —
// without this, the match cut straight from "here's whether you got the
// final question right" to the end screen, so that last answer's reward/
// penalty was computed but never visually experienced. Shorter than a normal
// CLIMB_DURATION_MS since there's no next question to read/prepare for.
const FINAL_CLIMB_DURATION_MS = 4000;
// Ghost sprites interpolate across this window client-side, so it's both the
// fan-out rate and the perceived smoothness knob (see design.md decision 3).
const POSITION_BROADCAST_MS = 100;

function clearPhaseTimer(room: Room): void {
  if (room.phaseTimer) {
    clearTimeout(room.phaseTimer);
    room.phaseTimer = null;
  }
}

/**
 * One snapshot per recipient rather than a single room-wide emit: each client's
 * snapshot omits its own entry, since it's the authority on its own position
 * and echoing it back would fight its local simulation.
 */
function broadcastPositions(rt: JumperRuntime, room: Room): void {
  const connected = connectedPlayerIds(room);
  for (const recipientId of connected) {
    const recipient = room.players.get(recipientId);
    if (!recipient) continue;
    const positions: Record<string, PlayerPosition> = {};
    for (const playerId of connected) {
      if (playerId === recipientId) continue;
      const position = room.positions.get(playerId);
      if (position) positions[playerId] = position;
    }
    rt.io.to(recipient.socketId).emit('players:positions', { positions });
  }
}

function startPositionBroadcast(rt: JumperRuntime, room: Room): void {
  if (room.positionTimer) return;
  room.positionTimer = setInterval(() => broadcastPositions(rt, room), POSITION_BROADCAST_MS);
}

function stopPositionBroadcast(room: Room): void {
  if (room.positionTimer) {
    clearInterval(room.positionTimer);
    room.positionTimer = null;
  }
}

function buildLeaderboard(room: Room): LeaderboardEntry[] {
  return [...room.scores.entries()]
    .map(([playerId, score]) => ({
      playerId,
      displayName: room.players.get(playerId)?.displayName ?? 'Unknown',
      points: room.players.get(playerId)?.climbProgress ?? 0,
      score: score.correctAnswers,
      answered: score.questionsAnswered,
      rank: 0,
      connected: room.players.get(playerId)?.connected ?? false
    }))
    .sort((a, b) => b.points - a.points)
    .map((entry, index) => ({ ...entry, rank: index + 1 }));
}

export function startMatch(rt: JumperRuntime, room: Room): void {
  room.status = 'climbing';
  room.currentQuestionIndex = -1;
  // Runs for the whole match, not just climb phases: during `frozen`/`results`
  // players stand still but their ghosts must stay on screen, and a snapshot
  // gap would make every client tear down and re-create them.
  startPositionBroadcast(rt, room);
  advanceToNextQuestion(rt, room);
}

function advanceToNextQuestion(rt: JumperRuntime, room: Room): void {
  const nextIndex = room.currentQuestionIndex + 1;
  if (nextIndex >= room.quiz.questions.length) {
    startFinalClimbPhase(rt, room);
    return;
  }
  room.currentQuestionIndex = nextIndex;
  startClimbPhase(rt, room);
}

/**
 * One last climb after the final question's results, so the boost/slowdown
 * that question just earned actually plays out before the match ends —
 * otherwise it was computed and shown in the results overlay but the player
 * never got to act on it. `currentQuestionIndex` deliberately stays put
 * (still the last real question) so the HUD keeps reading "Pregunta N/N"
 * rather than implying a question N+1 exists.
 */
function startFinalClimbPhase(rt: JumperRuntime, room: Room): void {
  clearPhaseTimer(room);
  room.status = 'climbing';
  const serverTime = Date.now();
  room.phaseEndsAt = serverTime + FINAL_CLIMB_DURATION_MS;

  rt.io.to(room.code).emit('match:climb-start', {
    questionIndex: room.currentQuestionIndex,
    totalQuestions: room.quiz.questions.length,
    durationMs: FINAL_CLIMB_DURATION_MS,
    serverTime,
    phaseEndsAt: room.phaseEndsAt,
    leaderboard: buildLeaderboard(room),
    isFinal: true
  });

  room.phaseTimer = setTimeout(() => void endMatch(rt, room), FINAL_CLIMB_DURATION_MS);
}

function startClimbPhase(rt: JumperRuntime, room: Room): void {
  clearPhaseTimer(room);
  room.status = 'climbing';
  room.answers = new Map();
  const serverTime = Date.now();
  room.phaseEndsAt = serverTime + CLIMB_DURATION_MS;

  rt.io.to(room.code).emit('match:climb-start', {
    questionIndex: room.currentQuestionIndex,
    totalQuestions: room.quiz.questions.length,
    durationMs: CLIMB_DURATION_MS,
    serverTime,
    phaseEndsAt: room.phaseEndsAt,
    leaderboard: buildLeaderboard(room),
    isFinal: false
  });

  room.phaseTimer = setTimeout(() => startFreezePhase(rt, room), CLIMB_DURATION_MS);
}

function startFreezePhase(rt: JumperRuntime, room: Room): void {
  clearPhaseTimer(room);
  room.status = 'frozen';
  const question = room.quiz.questions[room.currentQuestionIndex];
  const durationMs = question.seconds * 1000;
  const serverTime = Date.now();
  room.phaseEndsAt = serverTime + durationMs;

  rt.io.to(room.code).emit('match:freeze-start', {
    questionIndex: room.currentQuestionIndex,
    totalQuestions: room.quiz.questions.length,
    question: { text: question.text, choices: question.choices },
    durationMs,
    serverTime,
    phaseEndsAt: room.phaseEndsAt
  });

  room.phaseTimer = setTimeout(() => startResultsPhase(rt, room), durationMs);
}

export function submitAnswer(
  rt: JumperRuntime,
  room: Room,
  playerId: string,
  choiceIndex: number
): { accepted: boolean; reason?: string } {
  if (room.status !== 'frozen') return { accepted: false, reason: 'not_frozen' };
  if (room.answers.has(playerId)) return { accepted: false, reason: 'already_answered' };

  const now = Date.now();
  const remainingMs = Math.max(0, (room.phaseEndsAt ?? now) - now);
  room.answers.set(playerId, { choiceIndex, remainingMs });

  const connected = connectedPlayerIds(room);
  const allAnswered = connected.every((id) => room.answers.has(id));
  if (allAnswered) {
    clearPhaseTimer(room);
    startResultsPhase(rt, room);
  }
  return { accepted: true };
}

function startResultsPhase(rt: JumperRuntime, room: Room): void {
  clearPhaseTimer(room);
  room.status = 'results';
  const serverTime = Date.now();
  room.phaseEndsAt = serverTime + RESULTS_DISPLAY_MS;
  const question = room.quiz.questions[room.currentQuestionIndex];
  const answerResults: Record<string, AnswerResult> = {};

  // Disconnected players are excluded here (unlike buildLeaderboard, which
  // still shows them frozen at their last standing) — without this, a
  // player who dropped mid-match kept silently accumulating a wrong answer
  // on every remaining question, dragging down both the live leaderboard's
  // score/answered counts and the persisted match-history aggregate stats
  // for a quiz, for questions that player never actually saw.
  for (const playerId of connectedPlayerIds(room)) {
    const submitted = room.answers.get(playerId);
    const isCorrect = submitted ? submitted.choiceIndex === question.correctIndex : false;

    const score = room.scores.get(playerId)!;
    score.questionsAnswered += 1;
    if (isCorrect) score.correctAnswers += 1;

    const modifier = isCorrect ? 'boost' : 'slowdown';
    room.modifiers.set(playerId, modifier);

    answerResults[playerId] = {
      choiceIndex: submitted ? submitted.choiceIndex : null,
      isCorrect,
      modifier
    };

    // Captured here (not in endMatch) since `room.answers` is wiped at the
    // start of every climb phase — see design.md decision 3.
    room.answerLog.push({
      playerId,
      questionIndex: room.currentQuestionIndex,
      questionText: question.text,
      choices: question.choices,
      correctChoiceIndex: question.correctIndex,
      selectedChoiceIndex: submitted ? (submitted.choiceIndex as 0 | 1 | 2 | 3) : null,
      isCorrect,
      answerTimeMs: submitted ? question.seconds * 1000 - submitted.remainingMs : null
    });
  }

  rt.io.to(room.code).emit('match:results', {
    questionIndex: room.currentQuestionIndex,
    correctIndex: question.correctIndex,
    answers: answerResults,
    leaderboard: buildLeaderboard(room),
    durationMs: RESULTS_DISPLAY_MS,
    serverTime,
    phaseEndsAt: room.phaseEndsAt
  });

  room.phaseTimer = setTimeout(() => advanceToNextQuestion(rt, room), RESULTS_DISPLAY_MS);
}

/**
 * This match's own per-question and overall percent-correct, computed
 * in-memory from `room.answerLog` — deliberately NOT a DB read (unlike
 * `getQuizGlobalStats` below), so it's always available the instant the
 * match ends, with no dependency on match persistence having run yet.
 */
function computeMatchStats(answerLog: MatchAnswerRecord[]): {
  matchAverageGrade: number;
  questionStats: MatchQuestionStat[];
} {
  const byQuestion = new Map<number, { correct: number; total: number }>();
  let correctTotal = 0;
  for (const entry of answerLog) {
    const bucket = byQuestion.get(entry.questionIndex) ?? { correct: 0, total: 0 };
    bucket.total += 1;
    if (entry.isCorrect) correctTotal += 1;
    if (entry.isCorrect) bucket.correct += 1;
    byQuestion.set(entry.questionIndex, bucket);
  }
  const questionStats = [...byQuestion.entries()]
    .sort(([a], [b]) => a - b)
    .map(([questionIndex, { correct, total }]) => ({
      questionIndex,
      correctCount: correct,
      totalCount: total,
      percentCorrect: total > 0 ? Math.round((correct / total) * 100) : 0
    }));
  const matchAverageGrade = answerLog.length > 0 ? Math.round((correctTotal / answerLog.length) * 100) : 0;
  return { matchAverageGrade, questionStats };
}

/**
 * The explicit persistence payload for this room (one player row per entry
 * in `room.players`, guests included) — the platform never reads the Jumper
 * room itself.
 */
function buildMatchResult(room: Room, placements: MatchPlacement[]): MatchResult {
  const placementByPlayerId = new Map(placements.map((p) => [p.playerId, p]));
  const hostUserId = room.hostPlayerId ? room.players.get(room.hostPlayerId)?.userId ?? null : null;
  return {
    quizId: room.quiz.id,
    quizTitle: room.quiz.title,
    creatorUserId: hostUserId,
    players: [...room.players.entries()].map(([playerId, player]) => {
      const placement = placementByPlayerId.get(playerId);
      return {
        playerId,
        userId: player.userId ?? null,
        nickname: player.displayName,
        finalScore: room.scores.get(playerId)?.correctAnswers ?? 0,
        finalPlacement: placement?.rank ?? 0,
        finalHeight: placement?.climbProgress ?? player.climbProgress
      };
    }),
    answers: room.answerLog.map((entry) => ({ ...entry }))
  };
}

async function endMatch(rt: JumperRuntime, room: Room): Promise<void> {
  clearPhaseTimer(room);
  stopPositionBroadcast(room);
  room.status = 'ended';

  const ranked = rankPlayersByClimbProgress(
    [...room.players.entries()].map(([playerId, player]) => ({
      playerId,
      climbProgress: player.climbProgress
    }))
  );

  const placements = ranked.map((entry, index) => ({
    playerId: entry.playerId,
    rank: index + 1,
    climbProgress: entry.climbProgress
  }));

  const { matchAverageGrade, questionStats } = computeMatchStats(room.answerLog);

  // Persisted BEFORE reading the historical figure below (unlike the
  // fire-and-forget pattern design.md decision 4 describes elsewhere) so
  // this match's own answers are already counted in quizGlobalStats the
  // instant players see the end screen — otherwise the "all-time" average
  // would visibly lag one match behind until the next time it's viewed. A
  // failure here still must never block match:ended from firing, so it's
  // caught and logged rather than awaited-and-thrown.
  let persisted: PersistedMatch | null = null;
  try {
    persisted = await rt.platform.matches.persist(buildMatchResult(room, placements));
  } catch (err) {
    console.error(`Failed to persist match history for room ${room.code}:`, err);
  }

  // Historical (all-time) figure — read after the above so it includes this
  // match when persistence succeeded. A failure here must also never
  // prevent match:ended from firing, so it degrades to null instead of
  // throwing.
  let quizGlobalStats: QuizGlobalStats | null = null;
  try {
    quizGlobalStats = await rt.platform.matches.getQuizGlobalStats(room.quiz.id);
  } catch (err) {
    console.error(`Failed to load historical quiz stats for room ${room.code}:`, err);
  }

  // persist inserts a match_players row for every entry in room.players
  // at the time it ran; nothing can join/leave room.players between that
  // call and here (no await in between), so every player is expected to
  // have a matchPlayerId — the filter is just defense against that
  // invariant ever breaking, rather than silently emitting a bogus id.
  const players: MatchEndedPlayer[] = persisted
    ? [...room.players.entries()].flatMap(([playerId, player]) => {
        const matchPlayerId = persisted!.matchPlayerIdByPlayerId.get(playerId);
        return matchPlayerId ? [{ playerId, matchPlayerId, userId: player.userId ?? null }] : [];
      })
    : [];

  rt.io.to(room.code).emit('match:ended', {
    leaderboard: buildLeaderboard(room),
    placements,
    quizTitle: room.quiz.title,
    matchAverageGrade,
    questionStats,
    quizGlobalStats,
    matchId: persisted?.matchId ?? null,
    players
  });
}

export function setClimbProgress(room: Room, playerId: string, progress: number): void {
  const player = room.players.get(playerId);
  if (!player) return;
  player.climbProgress = progress;
}

export function reportClimbProgress(rt: JumperRuntime, room: Room, playerId: string, progress: number): void {
  setClimbProgress(room, playerId, progress);
  rt.io.to(room.code).emit('leaderboard:update', { leaderboard: buildLeaderboard(room) });
}

export function broadcastLobby(rt: JumperRuntime, room: Room): void {
  rt.io.to(room.code).emit('lobby:update', { players: getLobbyPlayerList(room) });
}
