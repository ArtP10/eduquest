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
        // Mirrors ON CONFLICT (email) DO UPDATE SET password_hash.
        users.set(email!, { username: username!, hash: hash! });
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
      await expect(seedDemoDataIfEnabled({ DEMO_SEED: 'true', CLIENT_ORIGIN: origin }, f.db)).rejects.toThrow(
        /DEMO_SEED_ALLOW_PUBLIC/
      );
    }
    expect(f.users.size + f.quizzes.size + f.questions.length).toBe(0);
  });

  it('on a public origin requires the opt-in flag AND a DEMO_PASSWORD of 12+ chars', async () => {
    const f = fakeDb();
    const base = { DEMO_SEED: 'true', CLIENT_ORIGIN: 'https://eduquest.onrender.com' };
    await expect(
      seedDemoDataIfEnabled({ ...base, DEMO_PASSWORD: 'a-long-enough-password' }, f.db)
    ).rejects.toThrow(/DEMO_SEED_ALLOW_PUBLIC/);
    await expect(
      seedDemoDataIfEnabled({ ...base, DEMO_SEED_ALLOW_PUBLIC: 'true' }, f.db)
    ).rejects.toThrow(/at least 12/);
    await expect(
      seedDemoDataIfEnabled({ ...base, DEMO_SEED_ALLOW_PUBLIC: 'true', DEMO_PASSWORD: 'short-11-ch' }, f.db)
    ).rejects.toThrow(/at least 12/);
    expect(f.users.size + f.quizzes.size + f.questions.length).toBe(0);

    const strong = 'a-long-enough-password';
    expect(await seedDemoDataIfEnabled({ ...base, DEMO_SEED_ALLOW_PUBLIC: 'true', DEMO_PASSWORD: strong }, f.db)).toBe(true);
    const hash = f.users.get('demo1@eduquest.local')!.hash;
    expect(await bcrypt.compare(strong, hash)).toBe(true);
    expect(await bcrypt.compare(DEMO_PASSWORD, hash)).toBe(false);
  });

  it('on localhost uses DEMO_PASSWORD when set, and re-seeding rotates the hash without duplicating data', async () => {
    const f = fakeDb();
    const env = { DEMO_SEED: 'true', CLIENT_ORIGIN: 'http://localhost:8080' };
    await seedDemoDataIfEnabled({ ...env, DEMO_PASSWORD: 'first-password' }, f.db);
    await seedDemoDataIfEnabled({ ...env, DEMO_PASSWORD: 'second-password' }, f.db);
    const hash = f.users.get('demo2@eduquest.local')!.hash;
    expect(await bcrypt.compare('second-password', hash)).toBe(true);
    expect(await bcrypt.compare('first-password', hash)).toBe(false);
    expect(f.users.size).toBe(2);
    expect(f.quizzes.size).toBe(1);
    expect(f.questions).toHaveLength(8);
  });
});
