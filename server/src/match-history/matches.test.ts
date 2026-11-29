import { describe, expect, it, vi, beforeEach } from 'vitest';
import type { MatchResult } from './matches.js';

const query = vi.fn();
const connect = vi.fn();

vi.mock('../db.js', () => ({ getPool: () => ({ connect }) }));

const { persistMatch } = await import('./matches.js');

function makeResult(): MatchResult {
  return {
    quizId: 'quiz-1',
    quizTitle: 'Algebra',
    creatorUserId: 'user-1',
    players: [
      { playerId: 'p1', userId: 'user-1', nickname: 'Ada', finalScore: 1, finalPlacement: 1, finalHeight: 10 },
      { playerId: 'p2', userId: null, nickname: 'Bea', finalScore: 0, finalPlacement: 2, finalHeight: 5 }
    ],
    answers: [
      {
        playerId: 'p1',
        questionIndex: 0,
        questionText: 'Q1',
        choices: ['a', 'b', 'c', 'd'],
        correctChoiceIndex: 0,
        selectedChoiceIndex: 0,
        isCorrect: true,
        answerTimeMs: 1000
      }
    ]
  };
}

beforeEach(() => {
  query.mockReset();
  connect.mockReset();
});

describe('persistMatch', () => {
  it('returns the persisted matchId and a matchPlayerId for every player in the room', async () => {
    const client = { query, release: vi.fn() };
    connect.mockResolvedValue(client);
    query.mockImplementation((sql: string) => {
      if (sql.startsWith('INSERT INTO matches')) return Promise.resolve({ rows: [{ id: 'match-1' }] });
      if (sql.startsWith('INSERT INTO match_players')) {
        return Promise.resolve({ rows: [{ id: `mp-${query.mock.calls.length}` }] });
      }
      return Promise.resolve({ rows: [] });
    });

    const result = await persistMatch(makeResult());

    expect(result.matchId).toBe('match-1');
    expect(result.matchPlayerIdByPlayerId.size).toBe(2);
    expect(result.matchPlayerIdByPlayerId.get('p1')).toBeDefined();
    expect(result.matchPlayerIdByPlayerId.get('p2')).toBeDefined();
    // The explicit payload lands in the unchanged schema columns (room creator, final_height, guest user_id).
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO matches'), ['quiz-1', 'Algebra', 'user-1']);
    expect(query).toHaveBeenCalledWith(expect.stringContaining('INSERT INTO match_players'), [
      'match-1',
      null,
      'Bea',
      0,
      2,
      5
    ]);
  });

  it('rolls back and rethrows on failure, without returning anything', async () => {
    const client = { query, release: vi.fn() };
    connect.mockResolvedValue(client);
    query.mockImplementation((sql: string) => {
      if (sql.startsWith('INSERT INTO matches')) return Promise.reject(new Error('connection lost'));
      return Promise.resolve({ rows: [] });
    });

    await expect(persistMatch(makeResult())).rejects.toThrow('connection lost');
    expect(query).toHaveBeenCalledWith('ROLLBACK');
  });
});
