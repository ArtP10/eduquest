import { describe, expect, it } from 'vitest';
import bcrypt from 'bcryptjs';
import { DEMO_PASSWORD, seedDemoData, seedDemoDataIfEnabled, type SeedDb } from './demo-seed.js';

/** In-memory fake that honours the ON CONFLICT / existence semantics the seed relies on. */
function fakeDb() {
  const users = new Map<string, { username: string; hash: string }>();
  const quizzes = new Set<string>();
  const questions: unknown[][] = [];
  const db: SeedDb = {
    async query(sql, params = []) {
      if (sql.includes('INSERT INTO users')) {
        const [username, email, hash] = params as string[];
        if (!users.has(email!)) users.set(email!, { username: username!, hash: hash! });
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('SELECT id FROM users')) return { rowCount: 1, rows: [{ id: 'user-1' }] };
      if (sql.includes('INSERT INTO quizzes')) {
        quizzes.add(params[0] as string);
        return { rowCount: 1, rows: [] };
      }
      if (sql.includes('FROM questions')) return { rowCount: questions.length, rows: questions.length ? [{}] : [] };
      if (sql.includes('INSERT INTO questions')) {
        // One multi-row insert: 5 params per question row.
        const all = params ?? [];
        for (let i = 0; i < all.length; i += 5) questions.push(all.slice(i, i + 5));
        return { rowCount: all.length / 5, rows: [] };
      }
      throw new Error(`unexpected sql: ${sql}`);
    }
  };
  return { db, users, quizzes, questions };
}

describe('demo seed', () => {
  it('does nothing unless DEMO_SEED=true', async () => {
    const f = fakeDb();
    expect(await seedDemoDataIfEnabled({}, f.db)).toBe(false);
    expect(await seedDemoDataIfEnabled({ DEMO_SEED: 'false' }, f.db)).toBe(false);
    expect(f.users.size + f.quizzes.size + f.questions.length).toBe(0);
  });

  it('seeds two users and a quiz, and is idempotent', async () => {
    const f = fakeDb();
    expect(await seedDemoDataIfEnabled({ DEMO_SEED: 'true', CLIENT_ORIGIN: 'http://localhost:8080' }, f.db)).toBe(true);
    await seedDemoData(f.db);
    expect([...f.users.keys()].sort()).toEqual(['demo1@eduquest.local', 'demo2@eduquest.local']);
    expect(await bcrypt.compare(DEMO_PASSWORD, f.users.get('demo1@eduquest.local')!.hash)).toBe(true);
    expect(f.quizzes.size).toBe(1);
    expect(f.questions).toHaveLength(8);
    expect(f.questions.map((row) => row[4])).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it('refuses to seed when CLIENT_ORIGIN is not a localhost origin', async () => {
    const f = fakeDb();
    for (const origin of [undefined, 'https://eduquest.example.com', 'not a url']) {
      await expect(seedDemoDataIfEnabled({ DEMO_SEED: 'true', CLIENT_ORIGIN: origin }, f.db)).rejects.toThrow(/localhost/);
    }
    expect(f.users.size + f.quizzes.size + f.questions.length).toBe(0);
  });
});
