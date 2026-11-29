## Context

The repo is an npm-workspaces monorepo (`shared`, `server`, `client`) containing only QuizJumper. Findings from inspecting the current code:

- **Server**: `server/src/index.ts` creates Express + `http.Server` + one Socket.IO `Server` on the default namespace and registers all handlers inline (`room:create|join|start`, `answer:submit`, `climb:progress`, `player:move`). `rooms.ts` holds an in-memory `Map<string, Room>`; `Room` mixes generic fields (`code`, `inviteLink`, `hostPlayerId`, `status`, `quiz`, `players`, `answerLog`) with Jumper fields (`platformSeed`, `positions`, `modifiers`, `positionTimer`, `phaseTimer`). `match.ts` is the Jumper match loop (climb → freeze → results). `match-history/matches.ts` persists `matches`, `match_players`, `match_answers` and imports `type Room`.
- **Rooms are not persisted** (migrations create only users, quizzes, questions, tags, quiz_tags, matches, match_players, match_answers) → a game id on rooms needs no migration.
- **Shared** exports raw `.ts` via `exports` (`./events`, `./quiz`, `./prng`) with no build; consumers use `import type`, except the client's `jumper-scene.ts` which imports `prng` at runtime.
- **Client**: `Home` is an eager state switch on `socketService.roomCode()`/`matchPhase()` that renders `Lobby`, `VictorySequence`, the end stats, or `Match` (→ `PhaserBoard` → `JumperScene`). `SocketService` (root singleton, default namespace) holds both lobby and Jumper state. Routing already uses `loadComponent` for non-home pages.
- **Migrate scripts** hardcode `./node_modules/node-pg-migrate/bin/...`, which doesn't exist because npm hoists the package to the root `node_modules`.
- Invite links are `${CLIENT_ORIGIN}/join/${code}`; the client has no `/join` route (`lobby.ts` parses `window.location.pathname`).

## Goals / Non-Goals

**Goals:** platform/game separation on both sides; rename to Eduquest; game registries; rooms know their game; `/jumper` namespace; shared split; working migrate scripts; identical Jumper behavior; Colyseus-compatible structure.

**Non-Goals:** Colyseus or battle-royale code, gameplay/UI changes, quiz format/AI prompt changes, per-game quiz settings, DB/localStorage renames, deploy config changes beyond renames.

## Decisions

### 1. Server layout and the game contract
```
server/src/
  index.ts              # platform bootstrap: express, REST routers, http.Server, registry attach
  platform/rooms.ts     # RoomDirectory: code -> {gameId, sessionRef}, code/invite helpers
  platform/games.ts     # GameDefinition + registry
  games/jumper/
    index.ts            # exports jumperGame: GameDefinition
    room.ts             # Jumper room model (players, host, status, quiz, answerLog)
    match.ts scoring.ts positions/phase logic, socket handlers
```
```ts
interface GameDefinition {
  id: string;
  attach(ctx: GameContext): void; // game owns transport AND room state
  getStatus?(sessionRef: string): 'lobby' | 'playing' | 'ended' | undefined; // optional, for GET /rooms/:code
}
```
```ts
interface GameContext {
  httpServer: http.Server;
  rooms: RoomDirectory;
  platform: PlatformServices;   // the only way a game reaches platform capabilities
}
interface PlatformServices {
  auth: { verifyToken(token: string): Promise<AuthUser | null> };      // for Socket.IO middleware or Colyseus onAuth
  quizzes: { getForPlay(quizId: string, userId?: string): Promise<Quiz | null> }; // wraps quiz-builder/gameplay.ts
  matches: { persist(result: MatchResult): Promise<void> };            // wraps match-history/matches.ts
}
```
Why: a Colyseus room must authenticate users in `onAuth`, load quiz questions and persist results, none of which can be reached through `httpServer` or the directory. Games get these capabilities only via `ctx.platform`, never by importing platform modules or other games, so they stay transport-neutral and testable. The services are plain async functions, with no Express or Socket.IO types.

The contract is deliberately small and must stay small: new needs are added as optional members only when a second real game requires them.

### 2b. Match persistence stays Jumper-shaped for now
`matches`, `match_players` and `match_answers` carry Jumper-specific columns (`final_height`, `final_placement`). This change keeps the schema untouched and `MatchResult` mirrors today's payload, so Jumper history behaves identically. The Battle Royale change is expected to add a `game_id` column and game-neutral stats (e.g. a JSON `stats` column) in its own migration and widen `MatchResult` additively; that is deliberately deferred so this restructure stays behavior-preserving.
The platform never creates a Socket.IO server. Jumper's `attach` builds `new Server(httpServer, { cors })` and uses `io.of('/jumper')`. A future Colyseus game would call `new Colyseus.Server({ transport: new WebSocketTransport({ server: httpServer }) })`; Socket.IO's `/socket.io` path and a Colyseus WS upgrade can coexist on one `http.Server`. `index.ts` must `listen` on the `http.Server` (not the Express app) *after* games attach — already how it works today.

*Alternative rejected*: platform-owned Socket.IO `io` handed to games — would leak Socket.IO into the contract and block Colyseus.

### 2. Platform room = thin directory entry; each game owns its room state
The platform does NOT own players, host, lobby status or answers. Those belong to the game, because a Colyseus game already has its own authoritative room (players, lobby, state) and two sources of truth would drift.
```ts
// platform/rooms.ts — a directory, nothing more
interface RoomEntry { code: string; inviteLink: string; gameId: string;
                      sessionRef: string /* game-defined id, e.g. Jumper room key or Colyseus roomId */;
                      quizId?: string }
interface RoomDirectory { register(entry): void; get(code): RoomEntry | undefined; remove(code): void;
                          generateCode(): string; buildInviteLink(code): string }
```
- `generateCode` / `buildInviteLink` are pure helpers shared by games (collision checks go through `get`).
- Each game keeps its own room model in its own module (`games/jumper/room.ts`: players, host, status, quiz, answerLog, platformSeed, positions, modifiers, timers). **No game imports another game's room code and the platform never reads game room contents.**
- Duplication between games (e.g. "join by name") is accepted on purpose: isolation beats a premature shared abstraction. Extract only when two real games prove the same shape.
- The directory is the only cross-game surface. `status` for `GET /rooms/:code` comes from an optional `GameDefinition.getStatus(sessionRef)`.

`match-history/matches.ts` must stop importing `type Room`; Jumper passes an explicit persistence payload (quiz id/title, creator id, players with score/placement/final height, answers) built from its own room.

*Trade-off*: Jumper's create/join/lobby logic moves out of `rooms.ts` into `games/jumper`, so the next game re-implements its equivalents. Accepted to guarantee no cross-game coupling.

### 3. Room creation/joining and the lobby stay game-agnostic — transport per game
Room creation/join today ride the Socket.IO connection (they need a socket identity). To keep behavior and event names identical, Jumper's `/jumper` namespace keeps `room:create|join|start`, implemented inside `games/jumper`; on create it asks the platform `RoomDirectory` for a unique code and invite link and registers `{ gameId: 'jumper', sessionRef }`. Because the client must know *which* transport to open before joining, add a platform HTTP endpoint `GET /rooms/:code → { code, gameId, status }`. Flow:
- **Create**: lobby chooses a game from the client registry → navigates to its `route` → game module connects its own transport and creates the room (`gameId` set by the game's handler).
- **Join by code/invite**: lobby calls `GET /rooms/:code` → gets `gameId` → looks up registry → navigates to that game's route with the code → game module connects and joins.

*Alternative rejected*: moving room create/join to REST + game-specific "attach" tokens — cleaner long-term but changes the join flow and risks behavior drift in a "no behavior change" PR.

### 4. Client layout and lazy loading
```
client/src/app/
  platform stays: auth, quiz-builder, quiz-library, lobby, match-history, shared/pixel-ui, core/audio
  core/games.ts                # GAME_REGISTRY: {id,name,minPlayers,maxPlayers,route}
  games/jumper/
    jumper.routes.ts           # lazy route children
    jumper-socket.service.ts   # was SocketService's Jumper part, connects io(apiUrl + '/jumper')
    match/ (match.ts, phaser-board.ts, jumper-scene.ts)
```
`app.routes.ts` adds `{ path: 'games/jumper', loadChildren: () => import('./games/jumper/jumper.routes') }`. `Home` stops importing `Match`; the in-room experience (waiting room, match, victory sequence, end stats) moves into a Jumper shell component under the lazy route that reuses the platform lobby/room-waiting component and the end-stats panel via inputs. The platform lobby (`/` with create/join and game picker) reads only the registry.

`SocketService` splits: generic parts (room code, lobby players, end stats, leaderboard) either stay in a platform service that the game's socket service writes into, or move wholesale with the game if only Jumper uses them. Decision: **keep one `RoomSession` signal store in the platform** (code, players, phase-agnostic status, leaderboard, end stats) that games feed, and move Jumper-only state (`platformSeed`, `playerPositions`, `myModifier`, `isFinalClimb`, climb/freeze phases, `reportClimbProgress`, `reportPlayerPosition`) into the Jumper service. This preserves what `Home`'s end-stats panel and `Leaderboard` read.

### 5. Shared split
```
shared/
  platform/{quiz.ts, room.ts, match.ts}      # exports "./platform/*"
  games/jumper/{events.ts, prng.ts}          # exports "./games/jumper/*"
```
Event maps become `JumperClientToServerEvents/ServerToClientEvents` in `games/jumper`; platform types (`LobbyPlayer`, `Room*`, `LeaderboardEntry`, `MatchEndedEvent`, `Quiz`…) in `platform`. `MatchResultsEvent`, `Modifier`, climb/freeze events, positions, `platformSeed` fields on create/join responses → Jumper. Create/join request/response types: platform base + Jumper extension (`platformSeed`). Exports use explicit subpaths (no wildcard barrel) to keep tree-shaking and `import type` erasure intact. `prng` is the only runtime import (client).

### 6. Package rename
Root `eduquest`, `@eduquest/server`, `@eduquest/shared`; client package name stays `client` (angular project name unchanged → no `angular.json`/railway changes). Update `"@eduquest/shared": "*"` deps and every import. Regenerate `package-lock.json` with `npm install` (symlink `node_modules/@quizjumper/shared` is untracked). Keep DB name `quizjumper` and localStorage key `quizjumper_token`.

### 7. Migrate scripts
Replace `node -r dotenv/config ./node_modules/node-pg-migrate/bin/node-pg-migrate.js` with the `node-pg-migrate` bin, which npm scripts resolve through the workspace/root `.bin` regardless of hoisting, and load `.env` with Node's `--env-file-if-exists=.env` or node-pg-migrate's own dotenv support (confirm the exact option in v9 during implementation; engines allow Node ≥22). Acceptance: `npm run migrate:up -w server` works from the repo root and from `server/` with the hoisted layout.

## Risks / Trade-offs

- **SocketService split** is the highest-risk piece (state shared by Home, Leaderboard, Lobby, Match). Mitigate: keep event names/payloads byte-identical, move code mechanically, verify a 2-client match plus victory sequence and match-history drill-down.
- **Namespace move** changes the client connection URL; CORS must be set on the Jumper `Server` (same `CLIENT_ORIGIN`). Verify the browser connects to `/jumper` and websocket upgrade works on Railway-style hosting.
- **Test mocks**: `vi.mock` paths in `positions.test.ts`/`matches.test.ts` use relative `.js` paths and break on moves; update alongside.
- **`rootDir: src`** in server tsconfig: all moved server code must stay inside `src/`; shared remains type-only (erased) on the server.
- **Invite links** point to `/join/:code`, which has no client route today; leave as-is (out of scope) but ensure the `GET /rooms/:code` flow handles it when added.
- **Open question**: where `createRoom` assigns `gameId` when the client sends the request over `/jumper` — plan: the Jumper handler passes `'jumper'` itself, so the client never sends a game id over Jumper's socket; the registry-driven picker selects the *route/transport*, not a payload field.

## Migration Plan

Single branch, incremental commits so the build stays green. Order by what the Battle Royale needs first: (1) shared split; (2) server platform/game split + `PlatformServices` + `/jumper` namespace + `GET /rooms/:code`; (3) client registry, lazy route, socket split; then the non-blocking items: (4) package rename + imports (can move earlier if preferred, it is mechanical); (5) migrate scripts; (6) docs/titles. Items 4–6 do not block starting the Battle Royale change. Rollback = revert the branch (no DB or data changes).
