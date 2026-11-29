import { getPool } from '../db.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** True for a well-formed UUID string. Route params (match id, match_player id) must be checked before use in a `uuid`-typed WHERE clause — Postgres raises a hard error (not just "no rows") for a malformed one. */
export function isUuid(value: string): boolean {
  return UUID_RE.test(value);
}

export interface MatchResultPlayer {
  /** The game's in-memory player id — only used to attribute answers and key the returned ids. */
  playerId: string;
  userId: string | null;
  nickname: string;
  finalScore: number;
  finalPlacement: number;
  finalHeight: number;
}

export interface MatchResultAnswer {
  playerId: string;
  questionIndex: number;
  // Snapshot of the question as presented in the match — `questions` rows
  // aren't a reliable source for this later (per-room shuffling, sample
  // quizzes without `questions` rows; see design.md decision 6).
  questionText: string;
  choices: [string, string, string, string];
  correctChoiceIndex: 0 | 1 | 2 | 3;
  selectedChoiceIndex: 0 | 1 | 2 | 3 | null;
  isCorrect: boolean;
  answerTimeMs: number | null;
}

/**
 * Explicit, game-built persistence payload (mirrors the current Jumper-shaped
 * schema — see restructure-eduquest-platform design.md decision 2b).
 */
export interface MatchResult {
  quizId: string;
  quizTitle: string;
  /** The room creator's (host's) user id, or null for a guest host. */
  creatorUserId: string | null;
  players: MatchResultPlayer[];
  answers: MatchResultAnswer[];
}

export interface PersistedMatch {
  matchId: string;
  /** playerId (the game's in-memory id) -> matchPlayerId (the persisted row's id) — lets the game build match:ended's per-player drill-down ids without a second query. */
  matchPlayerIdByPlayerId: Map<string, string>;
}

/**
 * Writes one `matches` row, one `match_players` row per player in the result
 * (guests included, `user_id` null), and one `match_answers` row per answer,
 * in a single transaction. Awaited (not fire-and-forget) by the game before
 * match:ended is emitted, so its result — the ids needed for match:ended's
 * per-player drill-down — is always available on success; a failure here
 * must still never affect the already-computed match:ended payload (the game
 * degrades matchId/players instead).
 */
export async function persistMatch(result: MatchResult): Promise<PersistedMatch> {
  const client = await getPool().connect();
  try {
    await client.query('BEGIN');

    // quizId is always a real `quizzes` row now — sample quizzes
    // (server/src/quizzes.ts) are seeded with fixed ids matching real rows
    // (see 1788600000003_add-sample-quiz-support), so this FK never fails.
    const { rows: matchRows } = await client.query<{ id: string }>(
      `INSERT INTO matches (quiz_id, quiz_title, room_creator_id)
       VALUES ($1, $2, $3)
       RETURNING id`,
      [result.quizId, result.quizTitle, result.creatorUserId]
    );
    const matchId = matchRows[0]!.id;

    const matchPlayerIdByPlayerId = new Map<string, string>();

    for (const player of result.players) {
      const { rows } = await client.query<{ id: string }>(
        `INSERT INTO match_players (match_id, user_id, nickname, final_score, final_placement, final_height)
         VALUES ($1, $2, $3, $4, $5, $6)
         RETURNING id`,
        [matchId, player.userId, player.nickname, player.finalScore, player.finalPlacement, player.finalHeight]
      );
      matchPlayerIdByPlayerId.set(player.playerId, rows[0]!.id);
    }

    for (const entry of result.answers) {
      const matchPlayerId = matchPlayerIdByPlayerId.get(entry.playerId);
      if (!matchPlayerId) continue; // Player left before ever being added — nothing to attribute the answer to.
      await client.query(
        `INSERT INTO match_answers
           (match_id, question_index, match_player_id, question_text, choices, correct_choice_index, selected_choice_index, is_correct, answer_time_ms)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [
          matchId,
          entry.questionIndex,
          matchPlayerId,
          entry.questionText,
          JSON.stringify(entry.choices),
          entry.correctChoiceIndex,
          entry.selectedChoiceIndex,
          entry.isCorrect,
          entry.answerTimeMs
        ]
      );
    }

    await client.query('COMMIT');
    return { matchId, matchPlayerIdByPlayerId };
  } catch (err) {
    await client.query('ROLLBACK');
    throw err;
  } finally {
    client.release();
  }
}

export interface MatchSummary {
  id: string;
  quizId: string;
  quizTitle: string;
  playedAt: Date;
  isHost: boolean;
  finalScore: number;
  finalPlacement: number;
  /** Total questions in this match — score is shown as "finalScore/questionCount", not a bare point total. */
  questionCount: number;
}

/** Every match a user participated in (as player and/or host), with their own score/placement. */
export async function listMatchesForUser(userId: string): Promise<MatchSummary[]> {
  const { rows } = await getPool().query<{
    id: string;
    quiz_id: string;
    quiz_title: string;
    played_at: Date;
    room_creator_id: string | null;
    final_score: number;
    final_placement: number;
    question_count: string;
  }>(
    `SELECT m.id, m.quiz_id, m.quiz_title, m.played_at, m.room_creator_id,
            mp.final_score, mp.final_placement,
            (SELECT COUNT(DISTINCT question_index) FROM match_answers WHERE match_answers.match_id = m.id) AS question_count
     FROM match_players mp
     JOIN matches m ON m.id = mp.match_id
     WHERE mp.user_id = $1
     ORDER BY m.played_at DESC`,
    [userId]
  );
  return rows.map((row) => ({
    id: row.id,
    quizId: row.quiz_id,
    quizTitle: row.quiz_title,
    playedAt: row.played_at,
    isHost: row.room_creator_id === userId,
    questionCount: Number(row.question_count),
    finalScore: row.final_score,
    finalPlacement: row.final_placement
  }));
}

export interface MatchLeaderboardEntry {
  matchPlayerId: string;
  userId: string | null;
  nickname: string;
  finalScore: number;
  finalPlacement: number;
  // Null only for a match recorded before this column existed.
  finalHeight: number | null;
}

export interface MatchQuestionStats {
  questionIndex: number;
  correctCount: number;
  totalCount: number;
  percentCorrect: number;
}

export interface QuizGlobalStats {
  percentCorrect: number;
  averageGrade: number;
}

export interface MatchDetail {
  id: string;
  quizId: string;
  quizTitle: string;
  playedAt: Date;
  roomCreatorId: string | null;
  leaderboard: MatchLeaderboardEntry[];
  questionStats: MatchQuestionStats[];
  /** This match's own aggregate percent-correct, across every answer recorded in it — distinct from quizGlobalStats below, which is all-time across every match of this quiz. Null only if this match somehow has no recorded answers. */
  matchAverageGrade: number | null;
  quizGlobalStats: QuizGlobalStats | null;
}

export async function getMatchDetail(matchId: string): Promise<MatchDetail | null> {
  const { rows: matchRows } = await getPool().query<{
    id: string;
    quiz_id: string;
    quiz_title: string;
    played_at: Date;
    room_creator_id: string | null;
  }>('SELECT id, quiz_id, quiz_title, played_at, room_creator_id FROM matches WHERE id = $1', [matchId]);
  const match = matchRows[0];
  if (!match) return null;

  const { rows: playerRows } = await getPool().query<{
    id: string;
    user_id: string | null;
    nickname: string;
    final_score: number;
    final_placement: number;
    final_height: number | null;
  }>(
    'SELECT id, user_id, nickname, final_score, final_placement, final_height FROM match_players WHERE match_id = $1 ORDER BY final_placement ASC',
    [matchId]
  );

  const { rows: statsRows } = await getPool().query<{
    question_index: number;
    correct_count: string;
    total_count: string;
  }>(
    `SELECT question_index,
            COUNT(*) FILTER (WHERE is_correct) AS correct_count,
            COUNT(*) AS total_count
     FROM match_answers
     WHERE match_id = $1
     GROUP BY question_index
     ORDER BY question_index ASC`,
    [matchId]
  );

  const quizGlobalStats = await getQuizGlobalStats(match.quiz_id);

  const questionStats = statsRows.map((row) => {
    const correctCount = Number(row.correct_count);
    const totalCount = Number(row.total_count);
    return {
      questionIndex: row.question_index,
      correctCount,
      totalCount,
      percentCorrect: totalCount > 0 ? Math.round((correctCount / totalCount) * 100) : 0
    };
  });
  const matchTotalAnswers = questionStats.reduce((sum, q) => sum + q.totalCount, 0);
  const matchTotalCorrect = questionStats.reduce((sum, q) => sum + q.correctCount, 0);
  const matchAverageGrade = matchTotalAnswers > 0 ? Math.round((matchTotalCorrect / matchTotalAnswers) * 100) : null;

  return {
    id: match.id,
    quizId: match.quiz_id,
    quizTitle: match.quiz_title,
    playedAt: match.played_at,
    roomCreatorId: match.room_creator_id,
    leaderboard: playerRows.map((row) => ({
      matchPlayerId: row.id,
      userId: row.user_id,
      nickname: row.nickname,
      finalScore: row.final_score,
      finalPlacement: row.final_placement,
      finalHeight: row.final_height
    })),
    questionStats,
    matchAverageGrade,
    quizGlobalStats
  };
}

export interface PlayerAnswerBreakdown {
  questionIndex: number;
  questionText: string;
  choices: [string, string, string, string];
  correctChoiceIndex: number;
  selectedChoiceIndex: number | null;
  isCorrect: boolean;
  answerTimeMs: number | null;
}

/** One participant's full per-question breakdown for a match — question text, choices, which was correct, and which they picked (or null if they didn't answer in time). */
export async function getPlayerAnswers(matchId: string, matchPlayerId: string): Promise<PlayerAnswerBreakdown[] | null> {
  const { rows: playerRows } = await getPool().query(
    'SELECT id FROM match_players WHERE id = $1 AND match_id = $2',
    [matchPlayerId, matchId]
  );
  if (playerRows.length === 0) return null;

  const { rows } = await getPool().query<{
    question_index: number;
    question_text: string;
    choices: [string, string, string, string];
    correct_choice_index: number;
    selected_choice_index: number | null;
    is_correct: boolean;
    answer_time_ms: number | null;
  }>(
    `SELECT question_index, question_text, choices, correct_choice_index, selected_choice_index, is_correct, answer_time_ms
     FROM match_answers WHERE match_id = $1 AND match_player_id = $2 ORDER BY question_index ASC`,
    [matchId, matchPlayerId]
  );
  return rows.map((row) => ({
    questionIndex: row.question_index,
    questionText: row.question_text,
    choices: row.choices,
    correctChoiceIndex: row.correct_choice_index,
    selectedChoiceIndex: row.selected_choice_index,
    isCorrect: row.is_correct,
    answerTimeMs: row.answer_time_ms
  }));
}

/** A quiz's aggregate percent-correct/grade across every match it has ever been played in (sample quizzes included). Null if never played, or if `quizId` isn't even a well-formed UUID (this is also reachable directly from the public `GET /quizzes/:id/stats` route with an arbitrary `:id`). */
export async function getQuizGlobalStats(quizId: string): Promise<QuizGlobalStats | null> {
  if (!UUID_RE.test(quizId)) return null;
  const { rows } = await getPool().query<{ correct_count: string; total_count: string }>(
    `SELECT COUNT(*) FILTER (WHERE ma.is_correct) AS correct_count, COUNT(*) AS total_count
     FROM match_answers ma
     JOIN matches m ON m.id = ma.match_id
     WHERE m.quiz_id = $1`,
    [quizId]
  );
  const totalCount = Number(rows[0]?.total_count ?? 0);
  if (totalCount === 0) return null;
  const correctCount = Number(rows[0]!.correct_count);
  const percentCorrect = Math.round((correctCount / totalCount) * 100);
  return { percentCorrect, averageGrade: percentCorrect };
}
