import { expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const API = process.env['E2E_API_URL'] ?? 'http://localhost:3000';
export const ART = join(__dirname, '..', 'artifacts');
mkdirSync(ART, { recursive: true });

export interface Player {
  name: string;
  email: string;
  password: string;
  context: BrowserContext;
  page: Page;
  token?: string;
}

export const stamp = Date.now().toString(36);

export async function newPlayer(browser: Browser, label: string): Promise<Player> {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } });
  const page = await context.newPage();
  const p: Player = {
    name: `e2e${label}${stamp}`.slice(0, 20),
    email: `e2e-${label}-${stamp}@example.test`,
    password: `Pw-${stamp}-${label}-e2e`,
    context,
    page
  };
  page.on('pageerror', (e) => console.log(`[${label}] pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error') console.log(`[${label}] console.error: ${m.text()}`);
  });
  return p;
}

/** Sign up through the real UI (header -> "Iniciar sesión" -> "Crear cuenta"). */
export async function signUpViaUi(p: Player): Promise<void> {
  const { page } = p;
  await page.goto('/');
  await page.getByRole('button', { name: 'Iniciar sesión' }).click();
  await page.getByRole('button', { name: /^Crear cuenta$|Crear cuenta/ }).first().click().catch(() => undefined);
  const dialog = page.locator('.auth-overlay-content');
  // The login panel has a "switch to signup" link; click it if the signup form isn't showing yet.
  if (!(await dialog.getByText('Crear cuenta', { exact: true }).first().isVisible().catch(() => false))) {
    await dialog.locator('button.link').click();
  }
  await dialog.getByLabel('Usuario').fill(p.name);
  await dialog.getByLabel('Correo').fill(p.email);
  await dialog.getByLabel('Contraseña').fill(p.password);
  await dialog.locator('form button[type=submit]').click();
  await expect(page.locator('.auth-header .username')).toHaveText(p.name, { timeout: 15_000 });
  p.token = await page.evaluate(() => localStorage.getItem('quizjumper_token') ?? '');
  expect(p.token).toBeTruthy();
}

async function api(p: Player, method: string, path: string, body?: unknown) {
  const res = await p.page.request.fetch(`${API}${path}`, {
    method,
    headers: { 'content-type': 'application/json', authorization: `Bearer ${p.token}` },
    data: body === undefined ? undefined : JSON.stringify(body)
  });
  if (!res.ok()) throw new Error(`${method} ${path} -> ${res.status()} ${await res.text()}`);
  return res.json();
}

/** Quiz creation goes through the REST API (the manual UI editor is slow); AI/PDF generation is never used. */
export async function createPublishedQuiz(p: Player, title: string, n = 4): Promise<string> {
  const { quiz } = await api(p, 'POST', '/quizzes', { title });
  for (let i = 1; i <= n; i++) {
    await api(p, 'POST', `/quizzes/${quiz.id}/questions`, {
      questionText: `E2E question ${i}: what is ${i} + ${i}?`,
      choices: [`${i * 2}`, `${i * 2 + 1}`, `${i * 2 + 2}`, `${i * 2 + 3}`],
      correctChoice: 0
    });
  }
  await api(p, 'PATCH', `/quizzes/${quiz.id}`, { status: 'published' });
  return quiz.id;
}

/** Lobby -> pick game -> "Crear sala" -> library -> click the quiz card -> returns the room code. */
export async function createRoom(p: Player, gameName: string, quizTitle: string): Promise<string> {
  const { page } = p;
  await page.goto('/');
  await page.getByPlaceholder('Tu nombre').fill(p.name);
  await page.getByRole('button', { name: gameName, exact: true }).click();
  await page.getByRole('button', { name: 'Crear sala' }).click();
  await expect(page).toHaveURL(/\/library/);
  await page.getByPlaceholder('Buscar por título').fill(quizTitle);
  const card = page.getByText(quizTitle).first();
  await expect(card).toBeVisible({ timeout: 15_000 });
  await card.click();
  const code = page.locator('.room .code');
  await expect(code).toBeVisible({ timeout: 15_000 });
  return (await code.innerText()).trim();
}

export async function joinRoom(p: Player, code: string): Promise<void> {
  const { page } = p;
  await page.goto('/');
  await page.getByPlaceholder('Tu nombre').fill(p.name);
  await page.getByPlaceholder('Código de sala').fill(code);
  await page.getByRole('button', { name: 'Unirse' }).click();
  await expect(page.locator('.room .code')).toHaveText(code, { timeout: 15_000 });
}

export async function shot(p: Page, name: string): Promise<string> {
  const path = join(ART, `${name}.png`);
  await p.screenshot({ path });
  return path;
}

export function record(results: Record<string, unknown>, file: string): void {
  writeFileSync(join(ART, file), JSON.stringify(results, null, 2));
}
