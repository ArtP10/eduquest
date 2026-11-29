## 1. Package rename

- [x] 1.1 Rename `quizjumper` → `eduquest` (root), `quizjumper-server` → `@eduquest/server`, `@quizjumper/shared` → `@eduquest/shared`; update descriptions in all `package.json` files
- [x] 1.2 Update `"@quizjumper/shared"` dependencies in `server/package.json` and `client/package.json`
- [x] 1.3 Update every `@quizjumper/shared/*` import (client: `core/socket.service.ts`, `match/jumper-scene.ts`; server: `index.ts`, `match.ts`, `rooms.ts`, `quiz-builder/gameplay.ts`, `positions.test.ts`, `prng.test.ts`)
- [x] 1.4 Run `npm install` to regenerate `package-lock.json` and the workspace symlink; confirm `npm run build` passes
- [x] 1.5 Update names in README, `docs/*`, `risks.md`, `.claude/agents/small-bug-solver.md`, server startup log; keep DB name `quizjumper` and `quizjumper_token` key (and the `'QuizJumper'` fallback in `published-quizzes.ts` + its test unless changed together)

## 2. Shared split

- [x] 2.1 Create `shared/platform/` (`quiz.ts`, room/lobby/leaderboard/match-ended types) and `shared/games/jumper/` (`events.ts` with Jumper event maps, modifiers, positions, climb/freeze/results, `platformSeed` extensions; `prng.ts`)
- [x] 2.2 Update `shared/package.json` `exports` and `files`; remove old `events.ts`/`quiz.ts`/`prng.ts`
- [x] 2.3 Repoint all imports; ensure platform code imports only `platform` entries; `npm run build` passes

## 3. Server platform vs. Jumper

- [x] 3.1 Define `GameDefinition`, `GameContext` and the server registry (`platform/games.ts`); the contract must not reference Socket.IO or Express
- [x] 3.1b Implement `PlatformServices` (`auth.verifyToken` over `auth/jwt.ts`, `quizzes.getForPlay` over `quiz-builder/gameplay.ts`, `matches.persist` over `match-history/matches.ts`) and pass them via `ctx.platform`; Jumper uses them instead of importing platform modules directly
- [x] 3.2 Reduce `platform/rooms.ts` to a `RoomDirectory` (`code`, `inviteLink`, `gameId`, `sessionRef`; `register/get/remove`, `generateCode`, `buildInviteLink`); no players/host/status/quiz in platform
- [x] 3.3 Move the Jumper room model (players, host, status, quiz, answerLog, platformSeed, positions, modifiers, timers), `match.ts`, `scoring.ts` and the Jumper socket handlers (incl. create/join/start) into `server/src/games/jumper/`; Jumper registers its rooms in the directory with `gameId: 'jumper'`
- [x] 3.4 Jumper `attach(ctx)` creates its Socket.IO `Server` on the shared `http.Server` with the existing CORS config and serves namespace `/jumper`; keep event names/payloads unchanged
- [x] 3.5 Make `index.ts` platform-only: Express, REST routers, `http.Server`, register games, `listen`; add `GET /rooms/:code` → `{ code, gameId, status }`
- [x] 3.6 Remove `match-history/matches.ts`'s `type Room` import; Jumper passes an explicit persistence payload built from its own room (including `final_height`)
- [x] 3.7 Update tests and `vi.mock` paths (`positions.test.ts`, `prng.test.ts`, `matches.test.ts`); `npm test -w server` passes

## 4. Client platform vs. Jumper

- [x] 4.1 Add client `GAME_REGISTRY` (`id`, `name`, `minPlayers`, `maxPlayers`, `route`) with only `jumper`
- [x] 4.2 Create `client/src/app/games/jumper/` with `jumper.routes.ts`, `jumper-socket.service.ts` (connects to `apiUrl + '/jumper'`), and move `match/*` (`match.ts`, `phaser-board.ts`, `jumper-scene.ts`, styles) there
- [x] 4.3 Split `core/socket.service.ts`: platform room/lobby/leaderboard/end-stats store stays; Jumper-only state and emitters (`platformSeed`, `playerPositions`, `myModifier`, `isFinalClimb`, `reportClimbProgress`, `reportPlayerPosition`, climb/freeze phases) move to the Jumper service; audio loop handling preserved
- [x] 4.4 Add lazy route `games/jumper` in `app.routes.ts`; move the in-room experience (waiting room, match, victory sequence, end stats) into a Jumper shell reusing platform components; remove the eager `Match` import from `Home`
- [x] 4.5 Lobby: game picker driven by the registry; join by code/invite resolves game via `GET /rooms/:code` then navigates to that game's route; update `room-creation-state.ts` accordingly
- [x] 4.6 Confirm Phaser is absent from the initial bundle (lazy chunk) and `npm run build -w client` passes; client specs pass

## 5. Migrate scripts

- [x] 5.1 Change `migrate`, `migrate:up`, `migrate:down` in `server/package.json` to resolve `node-pg-migrate` via the workspace bin (hoisting-safe) while still loading `.env` via dotenv; check v9 flags
- [ ] 5.2 Verify `npm run migrate:up -w server` works against local Postgres (docker-compose) from repo root and from `server/` (partial: from both locations the bin resolves and reaches the connection step with a fake URL; still needs a run against the real local Postgres)

## 6. Verification

- [ ] 6.1 `npm run build` and `npm test -w server` pass from a clean `npm install`
- [ ] 6.2 Two-client end-to-end Jumper match: create room, join by code and by invite link, host starts, climb/freeze/results cycle, ghost positions, victory sequence, final stats and match-history drill-down identical to before
- [ ] 6.3 Verify with the browser dev tools that the client connects to the `/jumper` namespace and that no platform page loads the Jumper chunk
- [x] 6.4 Grep for stale `@quizjumper` references outside archived changes; confirm no `games/*` imports from platform code
