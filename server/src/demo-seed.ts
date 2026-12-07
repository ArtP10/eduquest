import bcrypt from 'bcryptjs';
import { getPool } from './db.js';
import { BCRYPT_ROUNDS } from './auth/users.js';

// Demo-only data for the self-contained `demo/` Docker stack and the Render demo.
// Never runs unless DEMO_SEED=true. On localhost the default password is
// deliberately weak and publicly documented; on a public origin the seed needs an
// explicit opt-in plus a strong DEMO_PASSWORD (see seedDemoDataIfEnabled).
export const DEMO_PASSWORD = '123456';
export const MIN_PUBLIC_DEMO_PASSWORD_LENGTH = 12;
export const DEMO_USERS = [
  { username: 'demo1', email: 'demo1@eduquest.local' },
  { username: 'demo2', email: 'demo2@eduquest.local' }
] as const;

// Fixed id so re-running the seed is a no-op instead of creating a duplicate.
export const DEMO_QUIZ_ID = 'de000000-0000-4000-8000-000000000001';
const DEMO_QUIZ_TITLE = 'Cultura General (Demo)';

type Choices = [string, string, string, string];
// The quiz schema has no per-question timer: the match clock is set by the game.
const DEMO_QUESTIONS: Array<{ text: string; choices: Choices; correct: 0 | 1 | 2 | 3 }> = [
  { text: '¿Cuál es la capital de Francia?', choices: ['Berlín', 'Madrid', 'París', 'Roma'], correct: 2 },
  { text: '¿Qué planeta es conocido como el Planeta Rojo?', choices: ['Venus', 'Marte', 'Júpiter', 'Saturno'], correct: 1 },
  { text: '¿Cuántos continentes hay en la Tierra?', choices: ['5', '6', '7', '8'], correct: 2 },
  { text: '¿Cuál es el océano más grande del mundo?', choices: ['Atlántico', 'Índico', 'Ártico', 'Pacífico'], correct: 3 },
  { text: '¿Cuál es el símbolo químico del agua?', choices: ['H2O', 'CO2', 'O2', 'NaCl'], correct: 0 },
  { text: '¿Qué fuerza atrae los objetos hacia el centro de la Tierra?', choices: ['Magnetismo', 'Fricción', 'Gravedad', 'Inercia'], correct: 2 },
  { text: '¿Cuántos lados tiene un hexágono?', choices: ['5', '6', '7', '8'], correct: 1 },
  { text: '¿Cuál es la central energética de la célula?', choices: ['Núcleo', 'Ribosoma', 'Mitocondria', 'Aparato de Golgi'], correct: 2 }
];

/** Minimal slice of `pg.Pool` the seed needs (keeps it unit-testable). */
export interface SeedDb {
  query(sql: string, params?: unknown[]): Promise<{ rowCount: number | null; rows: Array<Record<string, unknown>> }>;
}

/** Idempotent: safe to run on every boot. */
export async function seedDemoData(db: SeedDb, password: string = DEMO_PASSWORD): Promise<void> {
  // Same hashing as POST /auth/register (bcryptjs, shared cost factor).
  const passwordHash = await bcrypt.hash(password, BCRYPT_ROUNDS);
  let authorId: string | undefined;
  for (const user of DEMO_USERS) {
    await db.query(
      `INSERT INTO users (username, email, password_hash) VALUES ($1, $2, $3)
       ON CONFLICT (email) DO UPDATE SET password_hash = EXCLUDED.password_hash`,
      [user.username, user.email, passwordHash]
    );
    if (!authorId) {
      const { rows } = await db.query('SELECT id FROM users WHERE email = $1', [user.email]);
      authorId = rows[0]?.['id'] as string | undefined;
    }
  }
  if (!authorId) throw new Error('Demo seed: demo user could not be created.');

  await db.query(
    `INSERT INTO quizzes (id, title, author_id, status) VALUES ($1, $2, $3, 'published')
     ON CONFLICT (id) DO NOTHING`,
    [DEMO_QUIZ_ID, DEMO_QUIZ_TITLE, authorId]
  );
  // Keyed on "has questions" (not on the quiz insert) so a crash between the two
  // steps is repaired on the next boot instead of leaving an empty quiz.
  const existing = await db.query('SELECT 1 FROM questions WHERE quiz_id = $1 LIMIT 1', [DEMO_QUIZ_ID]);
  if (existing.rows.length > 0) return;

  // One multi-row INSERT (a single statement is atomic): a crash can't leave a
  // partial quiz that the "has questions" guard above would then skip forever.
  const params: unknown[] = [];
  const values = DEMO_QUESTIONS.map((q, index) => {
    const base = params.length;
    params.push(DEMO_QUIZ_ID, q.text, JSON.stringify(q.choices), q.correct, index);
    return `($${base + 1}, $${base + 2}, $${base + 3}, $${base + 4}, $${base + 5})`;
  });
  await db.query(
    `INSERT INTO questions (quiz_id, question_text, choices, correct_choice, order_index) VALUES ${values.join(', ')}`,
    params
  );
}

/** True when the origin is a loopback host (the demo stack only binds 127.0.0.1). */
function isLocalOrigin(origin: string | undefined): boolean {
  if (!origin) return false;
  try {
    const host = new URL(origin).hostname;
    return host === 'localhost' || host === '127.0.0.1' || host === '[::1]';
  } catch {
    return false;
  }
}

/**
 * Entry point used by index.ts: does nothing unless DEMO_SEED=true.
 *
 * - Loopback CLIENT_ORIGIN: seeds with DEMO_PASSWORD if set, else '123456'.
 * - Any other CLIENT_ORIGIN: refuses (loudly) unless DEMO_SEED_ALLOW_PUBLIC=true
 *   AND DEMO_PASSWORD has at least 12 characters, so a stray flag on a public
 *   deployment can never create accounts with the published password.
 *
 * DEMO_PASSWORD is the source of truth: the demo users' hashes are refreshed on
 * every boot, so changing the env var and restarting rotates the password.
 */
export async function seedDemoDataIfEnabled(env: NodeJS.ProcessEnv, db?: SeedDb): Promise<boolean> {
  if (env['DEMO_SEED'] !== 'true') return false;
  const override = env['DEMO_PASSWORD'] || undefined;
  let password = override ?? DEMO_PASSWORD;
  if (!isLocalOrigin(env['CLIENT_ORIGIN'])) {
    if (env['DEMO_SEED_ALLOW_PUBLIC'] !== 'true') {
      throw new Error(
        '[demo-seed] DEMO_SEED=true on a non-localhost CLIENT_ORIGIN requires DEMO_SEED_ALLOW_PUBLIC=true; refusing to create demo accounts.'
      );
    }
    if (!override || override.length < MIN_PUBLIC_DEMO_PASSWORD_LENGTH) {
      throw new Error(
        `[demo-seed] A public demo requires DEMO_PASSWORD with at least ${MIN_PUBLIC_DEMO_PASSWORD_LENGTH} characters; refusing to create demo accounts.`
      );
    }
    password = override;
  }
  await seedDemoData(db ?? getPool(), password);
  console.log('[demo-seed] demo users and quiz are ready.');
  return true;
}
