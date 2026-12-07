import { test, expect, type Page } from '@playwright/test';
import { createPublishedQuiz, createRoom, joinRoom, newPlayer, record, shot, signUpViaUi, stamp } from './helpers';

const results: Record<string, unknown> = {};

async function hudText(page: Page): Promise<string> {
  return (await page.locator('app-br-hud .hud').first().innerText().catch(() => '')).replace(/\s+/g, ' ').trim();
}

test('Battle Royale: 2 players, start, move, throw, chest', async ({ browser }) => {
  const a = await newPlayer(browser, 'ba');
  const b = await newPlayer(browser, 'bb');

  // 1. sign up both players through the UI
  await signUpViaUi(a);
  await signUpViaUi(b);
  results['1_signup'] = 'ok';

  // 2. quiz (REST API) 
  const title = `E2E BR ${stamp}`;
  await createPublishedQuiz(a, title, 4);
  results['2_quiz'] = 'ok (created via REST API, 4 questions)';

  // 3. room + join
  const code = await createRoom(a, 'Battle Royale', title);
  await joinRoom(b, code);
  await expect(a.page.locator('.players li')).toHaveCount(2);
  await expect(b.page.locator('.players li')).toHaveCount(2);
  results['3_room'] = `ok (code ${code}, lobby shows 2 players on both clients)`;

  // 4. start
  await a.page.getByRole('button', { name: 'Iniciar partida' }).click();
  for (const p of [a, b]) {
    await expect(p.page.locator('app-br-board canvas')).toBeVisible({ timeout: 20_000 });
  }
  results['4_start'] = 'ok (both clients render the BR canvas)';

  // 5. both see 2 players in synced state (HUD "alive/total")
  for (const p of [a, b]) {
    await expect(p.page.locator('app-br-hud .hud')).toBeVisible({ timeout: 15_000 });
    await expect(p.page.locator('app-br-hud [title="Jugadores en juego"]')).toContainText(/2\s*\/\s*2/, { timeout: 15_000 });
  }
  await a.page.waitForTimeout(2000);
  await shot(a.page, 'br-A-start');
  await shot(b.page, 'br-B-start');
  results['5_two_players'] = { A: await hudText(a.page), B: await hudText(b.page) };

  // 6. gameplay (exploratory: recorded, not hard failures)
  const canvas = a.page.locator('app-br-board canvas');
  const box = (await canvas.boundingBox())!;
  const cx = box.x + box.width / 2;
  const cy = box.y + box.height / 2;
  await a.page.mouse.move(cx, cy);

  const before = await canvas.screenshot();
  let chestSeen = false;
  let questionSeen = false;
  let answered = false;
  const hudBefore = await hudText(a.page);

  // Walk in a square-ish spiral, polling for a chest hint.
  const keys = ['d', 's', 'a', 'w'];
  let legMs = 1500;
  const deadline = Date.now() + 60_000;
  let leg = 0;
  while (Date.now() < deadline && !chestSeen) {
    const k = keys[leg % 4]!;
    await a.page.keyboard.down(k);
    const legEnd = Date.now() + legMs;
    while (Date.now() < legEnd) {
      if (await a.page.locator('.chest-hint').isVisible().catch(() => false)) {
        chestSeen = true;
        break;
      }
      await a.page.waitForTimeout(100);
    }
    await a.page.keyboard.up(k);
    leg++;
    if (leg % 2 === 0) legMs += 1000;
  }
  const afterMove = await canvas.screenshot();
  const moved = !before.equals(afterMove);
  await shot(a.page, 'br-A-after-move');
  results['6a_move'] = { canvasChanged: moved, hudBefore, hudAfter: await hudText(a.page) };

  // Throw a mudball toward the right of the canvas centre (B direction unknown; this exercises the input path).
  const ammoBefore = await a.page.locator('app-br-hud [title="Bolas de barro"]').innerText().catch(() => '?');
  await a.page.mouse.click(cx + 200, cy);
  await a.page.waitForTimeout(150);
  await shot(a.page, 'br-A-throw');
  await a.page.waitForTimeout(500);
  const ammoAfter = await a.page.locator('app-br-hud [title="Bolas de barro"]').innerText().catch(() => '?');
  results['6b_throw'] = { ammoBefore: ammoBefore.replace(/\s+/g, ''), ammoAfter: ammoAfter.replace(/\s+/g, '') };

  // Chest
  results['6c_chest_hint_seen'] = chestSeen;
  if (chestSeen) {
    await a.page.waitForTimeout(300);
    await a.page.keyboard.down('e');
    await a.page.waitForTimeout(150);
    await a.page.keyboard.up('e');
    await a.page.waitForTimeout(1000);
    await shot(a.page, 'br-A-after-E');
    results['6c_notice_after_E'] = await a.page.locator('.notice').innerText({ timeout: 500 }).catch(() => null);
    questionSeen = await a.page.locator('app-br-question-panel .choice').first().isVisible({ timeout: 5000 }).catch(() => false);
    if (questionSeen) {
      await shot(a.page, 'br-A-question');
      await a.page.getByRole('button', { name: /^1\. / }).click({ timeout: 5000 });
      answered = await a.page.locator('app-br-question-panel .outcome').waitFor({ timeout: 10_000 }).then(() => true, () => false);
      await shot(a.page, 'br-A-answer-feedback');
      results['6c_chest_outcome'] = await a.page.locator('app-br-question-panel .outcome').innerText({ timeout: 1000 }).catch(() => '');
    }
  }
  results['6c_chest'] = { chestSeen, questionSeen, answered };
  await shot(b.page, 'br-B-end');
  record(results, 'br-results.json');
  console.log(JSON.stringify(results, null, 2));

  await a.context.close();
  await b.context.close();
});
