import type { Quiz } from '@eduquest/shared/platform/quiz';
import { verifyAccessToken } from '../auth/jwt.js';
import { resolveQuizForRoom } from '../quiz-builder/gameplay.js';
import {
  persistMatch,
  getQuizGlobalStats,
  type MatchResult,
  type PersistedMatch,
  type QuizGlobalStats
} from '../match-history/matches.js';

export type { MatchResult, MatchResultPlayer, MatchResultAnswer, PersistedMatch, QuizGlobalStats } from '../match-history/matches.js';

export interface AuthUser {
  userId: string;
}

/**
 * The only way a game reaches platform capabilities (see design.md
 * decision 1). Plain async functions — no transport or HTTP framework types —
 * so a Socket.IO middleware or a Colyseus `onAuth` can use them alike.
 */
export interface PlatformServices {
  auth: {
    /** Resolves to null for a missing/invalid/expired token; never rejects. */
    verifyToken(token: string): Promise<AuthUser | null>;
  };
  quizzes: {
    /** A playable (sample or published) quiz, or null if it can't be loaded. */
    getForPlay(quizId: string): Promise<Quiz | null>;
  };
  matches: {
    /** Rejects on failure; the caller decides how to degrade. */
    persist(result: MatchResult): Promise<PersistedMatch>;
    /** All-time aggregate for a quiz, or null if never played. */
    getQuizGlobalStats(quizId: string): Promise<QuizGlobalStats | null>;
  };
}

export function createPlatformServices(): PlatformServices {
  return {
    auth: {
      async verifyToken(token) {
        const payload = verifyAccessToken(token);
        return payload ? { userId: payload.userId } : null;
      }
    },
    quizzes: {
      async getForPlay(quizId) {
        try {
          return await resolveQuizForRoom(quizId);
        } catch {
          return null;
        }
      }
    },
    matches: {
      persist: (result) => persistMatch(result),
      getQuizGlobalStats: (quizId) => getQuizGlobalStats(quizId)
    }
  };
}
