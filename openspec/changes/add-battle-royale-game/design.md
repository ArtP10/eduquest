## Context

Eduquest hosts games behind a registry (see `restructure-eduquest-platform`): the platform keeps only a room directory (`code`, `inviteLink`, `gameId`, `sessionRef`), and each game owns its transport and room state. A game's server entry is `GameDefinition.attach(ctx)` where `ctx` carries the shared `http.Server`, the room directory and `PlatformServices` (`auth.verifyToken`, `quizzes.getForPlay`, `matches.persist`). Jumper uses a Socket.IO namespace `/jumper`. The battle royale is the first game that needs a real-time authoritative simulation and the first on Colyseus.

Existing facts that shape this design: quizzes (`Quiz`, `QuizQuestion`: text, 4 choices, `correctIndex`, `seconds`) are created in the builder or generated from a PDF by the existing AI feature; Jumper allows guests (join by display name, no account); `matches`/`match_players`/`match_answers` are Jumper-shaped (`final_height`, `final_placement`).

## Goals / Non-Goals

**Goals:** a playable demo of the chest-question-loot-fight loop; Colyseus on the same HTTP server as Socket.IO; no coupling to Jumper; additive match-history changes.

**Non-Goals:** polished art/audio, bots, matchmaking, anti-cheat beyond server authority, multi-instance scaling, loot/map generation from PDF, per-game quiz settings.

## Decisions

### 1. Server structure
```
server/src/games/battle-royale/
  index.ts          # exports battleRoyaleGame: GameDefinition (attach: starts Colyseus on ctx.httpServer)
  room.ts           # BattleRoyaleRoom extends Colyseus Room<BRState>
  state.ts          # @colyseus/schema: Player, Chest, Projectile?, ZoneState
  sim/              # pure functions: movement, combat, zone, loot roll (unit-testable, no Colyseus imports)
  loot/table.ts     # data-driven loot definitions + weights
  map/arena.ts      # chest positions, spawn points, obstacles
```
`attach` (see `server/src/games/battle-royale/transport.ts`) attaches Colyseus to `ctx.httpServer` **without** `listen()` and **without** `WebSocketTransport({ server })`. The spike showed the literal wiring is unsafe next to Socket.IO: the first Socket.IO websocket upgrade crashes the process (`handleUpgrade() was called more than once with the same socket`), and `listen()`/`serverless()` add wildcard CORS, `GET /` and `/__healthcheck` handlers and pre-read POST bodies that would break `express.json()`/multer. What works (proven in `coexistence.test.ts`):
- `new WebSocketTransport({ noServer: true })` + `transport.attachToServer(httpServer, { filter })` where the filter only accepts upgrades under `/games/battle-royale/`.
- Wrap the http server's existing `request` listeners (the engine.io trick), so attach order vs. Jumper doesn't matter, and answer only `/games/battle-royale/matchmake/*` (via `createNodeMatchmakingMiddleware`) and `GET /games/battle-royale/rooms/:code` → `{ roomId }`; everything else falls through unchanged.
- Start the matchmaker manually (`setTransport` from the `@colyseus/core/Transport` subpath, then `matchMaker.accept()`); override matchmaker CORS headers to `ctx.clientOrigin` with credentials; `gracefullyShutdown: false` so Colyseus doesn't install signal handlers that call `process.exit`.
- Client uses `new Client(serverUrl + '/games/battle-royale')`.
- engine.io's `destroyUpgrade` is not a problem today (Colyseus writes its handshake response immediately); it would only matter if a slow async `beforeUpgrade` is added, in which case set `destroyUpgrade: false` on the Jumper server.
Risk: `setTransport` is not a public export of `@colyseus/core`; versions are pinned exactly to contain it. The `GameContext` contract is unchanged (no `app` was added).

*Rejected*: running Colyseus as a separate process/port — adds deploy surface and breaks the "one Node server" assumption of the platform.

### 2. Room identity and joining
Eduquest owns the human-facing room code. On create, the game creates a Colyseus room, asks `ctx.rooms.generateCode()`/`buildInviteLink`, and registers `{ gameId: 'battle-royale', sessionRef: colyseusRoomId }` in the directory. Join: client calls `GET /rooms/:code` → `{gameId, sessionRef?}`; the platform returns only `gameId` and `status`, and the BR client module then asks a BR-owned endpoint (or Colyseus `joinById` via a small BR resolver) for the Colyseus room id. Decision: expose `sessionRef` through the BR game's own HTTP route `GET /games/battle-royale/rooms/:code`, keeping the platform endpoint game-agnostic.

Players, host, lobby status live in the Colyseus room state (single source of truth). The shared presentational waiting-room component renders from that state.

Auth: `onAuth` calls `ctx.platform.auth.verifyToken` when a token is present; guests are allowed with a display name (parity with Jumper). Quiz: loaded once at room creation through `ctx.platform.quizzes.getForPlay`; correct answers never go to clients.

### 3. Simulation model
- Fixed tick 20 Hz (Colyseus 0.18 `setFixedTimestep`: fixed dt with catch-up, at most 5 steps per frame), patch rate 20 Hz for the demo (tune later). Clients send **inputs** (`move` direction vector, `attack`, `useItem`, `openChest`, `answer`), never state.
- Top-down 2D, circle colliders vs. axis-aligned obstacles; speed constant × booster multiplier.
- Combat: mudballs are server-simulated **projectiles** (small, short-lived schema entities, capped per player), not hitscan: kids can see and dodge them and it is the classic feel of the reference (Super Animal Royale-style top-down). Cooldowns server-side. With 30 players the live-projectile count stays bounded (cooldown 0.5 s × ~0.75 s flight ≈ 2 per player, ≈ 60 total), which is fine for Colyseus schema sync. To keep bandwidth in check at 30 players, use Colyseus state filtering (`StateView`) or an area-of-interest so each client only receives entities near it, and verify bandwidth in the spike (task 1.5); a 20 Hz patch of full state for 30 players plus projectiles is the first thing to measure.
- Zone: 3–4 shrink stages by time; damage per interval outside the circle.

**Starting numbers (all constants in one `balance.ts`, to be tuned by playtest):**

| Constant | Value | Notes |
|---|---|---|
| Max health | 100 (shown as 5 hearts) | 1 heart = 20 HP |
| Mudball damage | 20 | 5 hits to knock out |
| Throw cooldown | 0.5 s | |
| Mudball speed / range | 600 px/s / 450 px | ~0.75 s flight |
| Start / max ammo | 8 / 20 | ammo loot +6 |
| Health loot | +40 (2 hearts) | capped at max |
| Speed boost | ×1.4 for 8 s | refresh, no stack |
| Base speed | 200 px/s | |
| Loot weights | ammo 45 / health 35 / speed 20 | only correct answers roll |
| Zone damage | 10 HP per second outside | scales up per stage |

**Map scale.** Define the map by traversal time, not by distance: `mapSide = BASE_SPEED × MAP_CROSSING_SECONDS`. With sessions of up to 30 players, the requested "2 minutes edge to edge" is the right order of magnitude: `MAP_CROSSING_SECONDS = 120` → 200 × 120 = 24,000 px. Sanity check by player density: 8 players on a 60 s map (12,000 px) is 8 / 1.44e8 px²; 30 players at 120 s (24,000 px) is 30 / 5.76e8 px², about the same density (a 90 s map would be denser). Small sessions would feel empty on that map (players start tens of seconds apart), so the map is sized per match at start: `side = full × √(players / maxPlayers)` rounded to 100 px, never below 6,000 px and never above the full map (2 players → 6,200; 5 → 9,800; 10 → 13,900; 30 → 24,000), so the area, and with it the player density, scales with the player count. Spawn points are generated for the actual count on an evenly spread sunflower spiral whose radius grows from 0.16 to 0.40 of the map side (2 players start ~1,300 px apart, about two screens; 30 players ~2,700 px between neighbours), assigned by the seeded shuffle; obstacles sitting on a spawn are dropped. Every map-derived value (chest count, zone radii, crossing time) is recomputed from that size and the synced `mapSize`/obstacles are rewritten at match start (the client rebuilds its border and obstacles when they change). The constant is one line, so playtests can adjust it. Chest density target: one chest roughly every 4-5 s of walking (~710 chests on the 30-player map, capped at 800), which is too many to hand-place, so chest positions are scattered procedurally from the room seed (with a minimum spacing and no placement inside obstacles), while the obstacle layout is hand-authored.

**Testing knob.** The optional env var `BR_MAP_CROSSING_SECONDS` (server) overrides `MAP_CROSSING_SECONDS` for the production `BALANCE`, so a developer can shrink the map without code edits (e.g. `40` → 8,000 px). It sets the full-lobby map and therefore caps every per-match map (a smaller lobby never gets a larger map; the 6,000 px floor yields to it). It is clamped to 25..300 s (the map side must stay below the uint16 limit of the synced positions): obstacles, spawn spread and zone radii are fractions of the map side so they rescale with it, but below ~24 s spawn neighbours would come within mudball range of each other. Unset or invalid keeps 120.
- Client: interpolate remote entities between patches; local player uses simple prediction only if movement feels bad (not in demo scope).

### 4. Chest → question → loot
Per-player private flow over Colyseus messages (not synced state, so choices and correct index never leak):
1. `openChest {chestId}` → server checks range, chest `closed`, player alive, no open question → chest `locked(playerId)`, player `answering`.
2. Server sends `question {chestId, text, choices[4], seconds, deadline}` to that client only (correct index kept server-side in a per-player map).
3. `answer {choiceIndex}` or timer expiry → server resolves: correct → `rollLoot()` and apply; otherwise no loot. Chest becomes `opened` in all cases.
4. Server records `{questionId, correct}` per player for results.
`answering` players cannot move or attack but can take damage (risk/reward). If eliminated or disconnected, the question is discarded, no loot, chest consumed.
Question selection per player: shuffled copy of the quiz order, consumed in sequence, reshuffled when exhausted.

Implementation (phase 4):
- Pure modules `sim/questions.ts` (per-player queue, seeded `questions:{salt}:{roomId}:{playerId}`; a reshuffle never starts with the question just served), `sim/chests.ts` (chests `c0..cN` from the arena's `chestPositions` or the seeded scatter; `closed | locked | opened`; open validation order: knocked out → already answering → chest not closed/unknown → out of range) and `sim/match.ts` (`openChest`, `answerChest`, `discardAnswer`, timeouts checked at the end of every tick against the match-time deadline = open time + the question's own `seconds`, fallback 20 s). Every resolution (`correct | wrong | timeout | discarded`) consumes the chest, clears `answering`, appends `{questionIndex, outcome}` to the player's log and updates `questionsServed`/`questionsCorrect` (kept on the sim player for phase 5 results, not synced).
- Resolutions are queued on the match and returned as `StepEvents.chestResults` (or drained with `takeChestResults` after calls outside a tick); the room turns each into a private `chestResult` message sent with `afterNextPatch`, so the loot is already in the client's state when the message arrives.
- Discards: a knock-out (tick or leave), a disconnect (`onDrop`, even if the player reconnects within the grace period: they can't answer while away) and the match ending all discard the open question.
- Reconnect while answering: the `chestResult` sent while the player was dropped is lost (no server-side redelivery, by decision). The server state is already consistent (chest `opened`, `answering = false`), so the **client must close its question UI whenever `state.players[me].answering` turns false**, not only when a `chestResult` arrives.
- Seeds: spawn shuffle, question order and loot rolls mix a per-match server-side secret salt (16 random bytes from `crypto.randomBytes`, created in `createMatch`, never synced or sent) with the room id, so clients can't predict them. Tests pass an explicit `seedSalt` (createMatch option, room deps, transport overrides) for reproducibility. Chest positions stay seeded by the room id alone (they are public in the state anyway).
- Time limits: each question's `seconds` is clamped to `[minQuestionSeconds, maxQuestionSeconds]` = [3, 60] s (`balance.ts`), so a bad quiz value can't freeze a player for the whole match.
- Schema: `chests` map of `BrChest {id, x, y, state: uint8 0 closed / 1 locked / 2 opened}` filled at match start (static except `state`; ~2 KB once for 144 chests), plus `Player.answering` (boolean). Who holds a lock, the question, its choices and the correct index are never synced.
- `question.deadline` is in match time (the synced `timeMs` clock), not server epoch: clients' clocks are not synced with the server, while `timeMs` is.
- **Correct index after resolution (decision).** The correct index exists only in the room's private `quiz`, the sim's `questions`, and the `ChestResolution` events. It is never in the synced state, never in `question`, and never broadcast. After a question resolves, the private `chestResult` to that player includes `correctIndex` as learning feedback (children see the right answer after a wrong one or a timeout). This leaks nothing useful: that question is closed, and the chest is consumed. Trade-off: a player who sees the same question again later (after the pool reshuffles) knows its answer, which is the intended learning effect.

### 5. Loot
Data table `{ id, category, weight, params }` with exactly three categories: `ammo` (+6 mudballs, capped), `health` (+40 HP, capped), `speed` (×1.4 for 8 s). No firearms or realistic weapons: the game is for children, so UI copy says "knocked out", never "dead/killed". Roll uses the room's seeded RNG (Colyseus room id as seed + counter) so matches are reproducible in tests. Items apply immediately on loot (no inventory UI) to avoid an inventory system; the HUD shows hearts, mudball count and a boost timer.
Implementation: `sim/loot.ts` builds the table `{kind, weight, amount}` from `balance.ts` (`lootWeights`, `ammoLoot`, `healthLoot`, `speedBoostMs`), so tuning is data only; the roll uses the match's loot RNG (seed `loot:{salt}:{roomId}`, one stream per match) and skips non-positive weights; effects go through `applyAmmo`/`applyHealth`/`applyBoost` (caps and non-stacking boost). The `chestResult` reports `loot.amount` as what was actually added after the caps (omitted for speed).

**Placements (ranking).** Players knocked out together on one tick share the best placement of the tie group (standard competition ranking): players still in the match after that tick + 1. A single knock-out is therefore "players left before it"; a simultaneous final knock-out (nobody left) is a draw with that batch sharing first place.

### 6. Results and match history
On match end the room builds a `MatchResult` (quiz id/title, creator, per-player placement, kills, survival ms, questions served/correct) and calls `ctx.platform.matches.persist`. This requires a migration: `matches.game_id text not null default 'jumper'` and `match_players.stats jsonb null`; Jumper's existing columns stay, BR leaves them null (so `final_height`/`final_placement` constraints must be checked for NOT NULL and relaxed if needed, **verify against existing migrations**). `PlatformServices.matches.persist`'s `MatchResult` is widened additively. The My Matches API/UI shows the game and hides climb height for non-Jumper rows.

### 7. Client
`client/src/app/games/battle-royale/` lazy-loaded at the registry route, with `@colyseus/sdk` (the 0.18 client; `colyseus.js` is stuck at 0.16 and incompatible with the 0.18 server) and a Phaser scene (tilemap-free: rectangles/sprites from placeholder assets). Chest question UI reuses pixel-ui components (`PixelPanel`, `PixelChoiceRow`). Registry entry: `{ id: 'battle-royale', name, minPlayers: 2, maxPlayers: 30, route }`. The waiting room must handle up to 30 names.

### 8. Shared types
`shared/games/battle-royale/` holds message payload types (`openChest`, `question`, `answer`, result stats). Schema classes stay server-side; the client uses Colyseus' state sync with `getStateCallbacks` typed from a shared interface (verify the chosen `@colyseus/sdk`/`@colyseus/schema` version's typing story at implementation time). Server state uses the decorator-free `schema()` builder, so no tsconfig changes (`experimentalDecorators`) are needed.

### 9. Assets and pixel-art consistency
What Jumper does today (inspected): Phaser boots with `pixelArt: true`; the player is a set of individual **1024×1024 PNG frames** (`idle1-4`, `walk1-4`, `jump1-4`) in `client/public/sprites`, downscaled at runtime with `setScale`; platforms and the starfield are drawn procedurally with Phaser graphics; UI is the pixel-ui kit (Press Start 2P / VT323, UCAB palette, `PixelIcon` SVGs drawn on a grid, square corners, hard shadows); audio lives in `client/public/sound` behind `AudioService`.

Decisions for the battle royale:
- **UI/HUD reuses the existing kit and design system** (`PixelPanel`, `PixelChoiceRow`, fonts, palette). New HUD icons (heart, mudball, speed boost, chest) are added to `PixelIcon` following its grid rule; no emoji or icon fonts.
- **In-canvas art needs a new top-down set**; Jumper's front-facing side-view frames cannot be reused as-is. Needed: player (walk in 4 directions + idle + throw + knocked-out), mudball, chest (closed/open), ground tiles, obstacles (bushes/trees/rocks, optional mud puddles), zone edge overlay. Keep the same look: 1px dark outline, limited UCAB-derived palette, `pixelArt: true`.
- **Small native resolution, integer scaling.** Do not repeat 1024 px sources: author at a small grid (proposed 32×32 characters, 16 or 32 px tiles) and scale by integers in-game. 30 players with 1024 px frames would waste texture memory and bandwidth. Pack into one atlas/spritesheet per game (not one PNG per frame) to keep draw calls low.
- **Mechanics use shapes; the map uses Kenney's "Top-down Shooter" pack (CC0).** Players, mudballs and chests are graphics-generated shapes (colored circles/squares, like Jumper's platforms) behind a single `assets.ts` manifest. Only the **map** uses the pack, and only its **tiles**: grass/dirt/stone ground, bushes, trees, rocks, crates and building walls/floors from `Tilesheet`/`Spritesheet_tiles`. The pack's **characters/weapons are not used** (firearm imagery and blood-splat tiles do not belong in a children's game), and nothing from the pack mixes with the Jumper mascot.
  - The pack is flat, smooth vector-style art (64 px tiles), not pixel art, and has no snow variants. Accepted for the demo; the HUD stays in the pixel-ui kit. If the mismatch bothers playtesters, run a pixelation/palette pass (UCAB palette) over the tiles as a later task instead of redrawing.
  - Map scale note: at 24,000 px a full tile layer would be ~375×375 tiles, so the ground is a single repeating `TileSprite` (grass) and obstacles (bushes, trees, rocks, crates) are sprites placed from the room seed; hand-built tilemaps are limited to small landmark areas (e.g. a building) if wanted.
  - Crate sprites can serve as chest art; a closed/open pair is a small custom addition.
- **Character identity.** One shared base character with palette-swapped tints per player (30 players need to be distinguishable): a tint or hat-color layer plus the name tag, instead of 30 unique sprites.
- **Audio.** Reuse `success-sound`/`error-sound` for correct/wrong chest answers and `lobby-song`/`game-song` where suitable; new cues needed: mudball throw, hit, chest open, boost pickup, zone warning. All wired through the existing `AudioService`/`SoundKey` convention.
- **Licensing and repo hygiene.** The Kenney Top-down Shooter pack is CC0 (its `License.txt` allows personal and commercial use). Do not commit the downloaded `.zip` files; copy only the tiles actually used into `client/public/games/battle-royale/` and keep the pack's `License.txt` plus a short credit in `client/public/ATTRIBUTION.md`. The previously downloaded "Retro Textures: Liminal" pack is not used (interior/backrooms textures, wrong tone and view).

## Risks / Trade-offs

- **Two realtime stacks in one process** (Socket.IO + Colyseus): accepted; isolated per game. Verify upgrade-path coexistence early (task 1) before building gameplay.
- **Colyseus version/API drift**: pin versions after a spike; the design avoids version-specific APIs outside `room.ts`/`index.ts`.
- **Hitscan and no prediction** will feel laggy under high latency: acceptable for a demo; revisit with prediction later.
- **Answer-while-vulnerable** is a gameplay bet that may feel punishing; it is a data constant (can be disabled) and should be playtested.
- **Match-history migration** touches shared tables; it is additive with defaults and must keep Jumper history intact (test with existing rows).
- **Guests in BR**: parity with Jumper; guests have no history, same as today.
- **Win by default while disconnected** (known, not fixed): if the last opponent leaves while the only other player is disconnected (in the reconnection grace period), that player wins the match without being connected.
- **No idle expiry or creation rate limit** (known, not fixed): lobbies and ended rooms with connected but idle clients never expire, and room creation is not rate-limited; this is a platform-level concern to address there.

## Migration Plan

1. Apply `restructure-eduquest-platform`.
2. Spike: Colyseus + Socket.IO on one `http.Server`, empty room joinable via directory code.
3. Server sim and chest flow with unit tests on pure `sim/` functions.
4. Client scene and UI; end-to-end with 2 browser clients.
5. Migration + results persistence + match-history UI game indicator.
Rollback: remove the game from both registries; the migration is additive and can stay.

## Open Questions

- RESOLVED: loot is ammo (mudballs), health or speed boost; questions come from a PDF-generated quiz made beforehand with the existing AI feature.
- Playtest-tunable numbers (balance table above, zone timing, map crossing time, default 120 s for 30 players). Answer time uses each question's own `seconds`.
- Should answering lock movement (assumed yes) and should wrong answers burn the chest (assumed yes, to prevent guess-spamming)?
- RESOLVED: sessions support up to 30 players (min 2). Open: whether one Node instance sustains 30 players at 20 Hz on the target host (measure in the spike). The map now scales with the actual player count at match start. The quiz running out mid-match is handled by reshuffle.
