## Why

The repo only hosts QuizJumper, but Eduquest is meant to be a multi-game platform (next: a 2D battle royale on Colyseus). Today Jumper logic is entangled with platform code: `shared/events.ts` mixes room/lobby types with climb/freeze/modifier events, `server/src/index.ts` registers every Jumper handler on the default Socket.IO namespace, `Room` mixes generic fields with Jumper state, and the client's `Home` eagerly imports the Phaser match. Adding a second game on top of that would mean copy-paste or deeper entanglement. This change separates platform from game **without changing behavior**, so the next game plugs in instead of forking.

## What Changes

- **Rename packages** `quizjumper` / `quizjumper-server` / `@quizjumper/shared` → `eduquest` / `@eduquest/server` / `@eduquest/shared` and update all imports (workspace folders `client`, `server`, `shared` stay).
- **Split `shared/`** into platform types (`shared/platform`: `Quiz`, `QuizQuestion`, room/lobby/leaderboard/end-of-match types) and Jumper types (`shared/games/jumper`: climb/freeze/results events, modifiers, positions, `platformSeed`, `prng`). Update the package `exports` map.
- **Server**: move Jumper match logic (`match.ts`, `scoring.ts`, position/phase handling, Jumper socket handlers) to `server/src/games/jumper`, served on the Socket.IO namespace `/jumper`. Platform room management (`rooms.ts`: codes, invite links, host, players, quiz) stays outside `games/` and becomes game-agnostic.
- **Rooms store their game; platform room is a thin directory**: the platform keeps only `code`, `inviteLink`, `gameId` and a game-defined `sessionRef`. Players, host, lobby status, quiz, answer log and all Jumper match state move into `games/jumper` and are owned by the game, so games never share room logic (accepted duplication for isolation). Rooms are in-memory, so **no DB migration** is required.
- **Game registries**: client registry (`id`, `name`, `minPlayers`, `maxPlayers`, `route`) and server registry (`id` + a game-provided session/transport handler that does not assume Socket.IO). Only `jumper` is registered; the lobby picks the game from the registry.
- **Platform services for games**: `GameContext` gives a game the HTTP server, the room directory and `PlatformServices` (`auth.verifyToken`, `quizzes.getForPlay`, `matches.persist`), so any transport (Socket.IO middleware or Colyseus `onAuth`) can authenticate, load quizzes and persist results without importing platform internals. Match history schema stays unchanged here; a game-neutral extension is deferred to the Battle Royale change.
- **Room lookup endpoint** (game-agnostic): `GET /rooms/:code` returns `{ code, gameId, status }` so invite links/room codes can be resolved to a game (and its transport/route) before connecting.
- **Client**: move Jumper client code (`match/*`, Jumper parts of `SocketService`, Phaser scene) to `client/src/app/games/jumper`, exposed as a lazy-loaded route; `Home` no longer imports Phaser eagerly.
- **Fix migrate scripts** in `server/package.json` to resolve `node-pg-migrate` from the hoisted root `node_modules` (use the `node-pg-migrate` bin via the workspace instead of the hardcoded `./node_modules/...` path).
- **Colyseus-ready, not Colyseus-installed**: the server exposes its `http.Server` to games so a game can attach its own transport (Socket.IO namespace today, Colyseus later) on the same port. Nothing in the platform creates a global Socket.IO server.

Non-goals / unchanged: gameplay, question format, quiz builder, AI prompt, UI/visuals, per-game quiz settings, deploy config beyond renames, any Colyseus or battle-royale code.

## Capabilities

### New Capabilities
- `game-registry`: Client and server registries describing available games; lobby game selection; game-agnostic transport contract.
- `platform-workspace`: Workspace packaging rules — `@eduquest/*` package names, `shared` split into platform vs. game-specific modules, lazy-loaded game routes, working migrate scripts, `npm run build` passing.

### Modified Capabilities
- `room-management`: Rooms record their game (`gameId` + game session reference); room code/invite link resolution is game-agnostic and can be queried without joining.
- `realtime-sync`: Jumper's Socket.IO connection is scoped to the `/jumper` namespace in addition to per-room scoping.

## Impact

- **Packages/imports**: `package.json` (root, server, client, shared), `package-lock.json`, every `@quizjumper/shared/*` import (≈10 files), `.claude/agents/small-bug-solver.md`, README/docs titles. A reinstall is needed to refresh the workspace symlink.
- **Server**: `src/index.ts` (split: platform bootstrap vs. Jumper wiring), `rooms.ts`, `match.ts`, `scoring.ts`, `match-history/matches.ts` (imports `Room` type), tests (`positions.test.ts`, `prng.test.ts`, `matches.test.ts` — `vi.mock` paths must follow moves), `package.json` migrate scripts.
- **Client**: `core/socket.service.ts` (split platform vs. Jumper state), `home/home.*`, `lobby/*`, `match/*`, `quiz-library/room-creation-state.ts`, `app.routes.ts`.
- **Shared**: `events.ts`, `quiz.ts`, `prng.ts`, `package.json` exports.
- **Deliberately kept**: DB name `quizjumper` (docker-compose, `config.ts`, `.env.example`), and the `quizjumper_token` localStorage key — renaming would orphan local data / log users out and is outside "package renames needed to build". Revisit in a separate change.
- **Risk**: the `SocketService` split is the riskiest piece (it owns both lobby and Jumper state); mitigated by keeping event names and payloads identical and verifying a 2-client match end-to-end.
