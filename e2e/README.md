# Eduquest e2e (Playwright) - Battle Royale smoke

Self-contained package (not an npm workspace member). Test credentials are generated per run:
`e2e-<ba|bb>-<timestamp>@example.test`, password `Pw-<timestamp>-<ba|bb>-e2e`, username `e2e<ba|bb><timestamp>`.
Accounts accumulate in the local dev DB (no cleanup).

## Prerequisites (localhost only)
- Postgres on :5433 (`docker compose up -d postgres`; migrated, uses server/.env DATABASE_URL)
- Server: `cd server && npm run dev` (port 3000)
- Client: `cd client && npm run start` (port 4200)

## Run
```
cd e2e
npm install --no-workspaces
npx playwright install chromium     # or: E2E_CHANNEL=chrome npx playwright test
npx playwright test                 # E2E_CLIENT_URL / E2E_API_URL override defaults
```
Screenshots and `br-results.json` land in `e2e/artifacts/`.

## Notes
- Sign-up is through the UI; the quiz (4 questions, published) is created via the REST API (no AI/PDF generation).
- Phaser canvas is not DOM: assertions use HUD text (`app-br-hud`, "Jugadores en juego" = alive/total), the chest hint and question panel.
- Chest key must be held ~150ms; a bare keyboard.press('e') may be missed by Phaser's polling.
- Step 6 (move/throw/chest) is exploratory and recorded in br-results.json rather than hard-asserted.
