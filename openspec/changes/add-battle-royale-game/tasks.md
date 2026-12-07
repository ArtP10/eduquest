## 1. Spike: Colyseus on the shared HTTP server

- [x] 1.1 Confirm `restructure-eduquest-platform` is applied (registry, `GameContext`, `PlatformServices`, room directory, lazy game routes)
- [x] 1.2 Install `@colyseus/core`, `@colyseus/ws-transport`, `@colyseus/schema` (server) and `@colyseus/sdk` (client; replaces `colyseus.js`, incompatible with the 0.18 server); pin versions compatible with the repo's Node/TypeScript
- [x] 1.3 Register a stub `battle-royale` game whose `attach` starts Colyseus on `ctx.httpServer`; verify Socket.IO `/jumper` and Colyseus both connect on the same port and CORS works
- [x] 1.4 Create an empty Colyseus room, register `{gameId, sessionRef}` in the directory, join it from a stub client via room code
- [x] 1.5 Load test: 30 simulated clients at 20 Hz with moving entities and projectiles; measure CPU and per-client bandwidth, and decide whether `StateView`/area-of-interest filtering is needed
  - Result (`server/scripts/br-load-test.ts`, real room, default 24,000 px map, 30 clients moving and throwing, server in a forked process): ~5.7 KB/s received per client with default ammo, ~11.8 KB/s with ~42 mudballs always in flight (`--ammo 200`); server ~8-10% of one core, RSS ~117 MB. `StateView`/area-of-interest is not needed for the demo. If bandwidth matters later, the first lever is to stop syncing mudball x/y every tick (clients extrapolate from spawn + velocity).

## 2. Shared types

- [x] 2.1 Add `shared/games/battle-royale/` with message payload types (`openChest`, `question`, `answer`, input messages) and result stats types; export via package `exports`

## 3. Server simulation

- [x] 3.1 Define schema state (`Player`, `Chest`, zone) and `BattleRoyaleRoom` lifecycle (`lobby` → `playing` → `ended`), host start, min 2 / max 30 players, reject late joins and joins to a full room; at least 30 spawn points
- [x] 3.2 `onAuth` with `ctx.platform.auth.verifyToken` (token optional; guests allowed with display name)
- [x] 3.3 Pure `sim/` modules with unit tests: movement + collisions, mudball projectiles (flight, range, obstacle block, hit), ammo and cooldowns, 5-hits-to-knock-out health, zone shrink + damage, win condition
- [x] 3.3b `balance.ts` with all tunable constants (health, damage, ammo, boost, speeds, zone, loot weights, `MAP_CROSSING_SECONDS`) and map size derived from `BASE_SPEED × MAP_CROSSING_SECONDS`
- [x] 3.4 Wire fixed-tick loop and input handling; ignore any client-provided state
- [x] 3.5 Disconnect grace period and elimination

## 4. Chests and loot

- [x] 4.1 Arena definition: hand-authored spawn points and obstacles; seeded procedural chest scatter with minimum spacing and no placement in obstacles
- [x] 4.2 Load quiz via `ctx.platform.quizzes.getForPlay`; per-player shuffled question queue with reshuffle on exhaustion
- [x] 4.3 Chest flow: `openChest` validation, lock, private `question` message (no correct index), answer/timeout resolution, chest consumed, per-player answer log
- [x] 4.4 Answering state: no move/attack, still damageable, discard on elimination/disconnect
- [x] 4.5 Data-driven loot table (ammo, health, speed) with seeded weighted roll; apply effects (capped ammo, capped heal, non-stacking boost); unit tests

## 5. Results and match history

- [ ] 5.1 New migration: `matches.game_id` (default `'jumper'`) and `match_players.stats jsonb`; relax Jumper-only NOT NULL columns if required (check existing migrations); test against existing rows
- [ ] 5.2 Widen `MatchResult`/`matches.persist` additively; persist BR results (placement, kills, survival, questions served/correct)
- [ ] 5.3 Match history API/UI: expose game, show climb height only for Jumper

## 6. Client

- [x] 6.1 Register `battle-royale` in the client registry (`minPlayers: 2`, `maxPlayers: 30`) with lazy route `games/battle-royale`
- [x] 6.2 Room create/join flow via `GET /rooms/:code` and the BR room resolver; waiting room using the shared presentational component
  - `BattleRoyaleClient` (`GameRoomClient` on `@colyseus/sdk`) writes code, invite link, host, lobby players and status into `RoomSession`; the platform lobby got a registry-driven game picker (default Jumper) and takes the Start minimum from the registry. Logic is unit-tested with a fake Colyseus room; the real browser connection is in the manual checklist.
- [ ] 6.3 Phaser scene: render arena, players, chests, zone; input handling; interpolation of remote entities
  - Implemented (`match/br-scene.ts`); needs a manual browser check. Server now syncs the static obstacles, the invite link and the balance values the client draws with (`playerRadius`, `mudballRadius`, `chestRange`, `maxHealth`, `maxAmmo`); `shared/games/battle-royale/state.ts` is the client's typed view of the state, checked against the schema at server compile time.
  - Minimap added (`match/br-minimap.ts`, math in `match/minimap-math.ts`, switches in `match/minimap-config.ts`): bottom-right 200 px panel, zone/next-zone circles, danger tint, camera rectangle, local marker, other players behind the testing flag `MINIMAP_SHOW_OTHER_PLAYERS` (remove or gate before release), `M` toggles it, hidden while a question is open. Server testing knob `BR_MAP_CROSSING_SECONDS` (clamped 25..600) shrinks the map. Needs a manual browser check (remote players were not seen at first only because spawns are at least ~2,200 px apart, typically several thousand, vs a 960x600 view).
- [ ] 6.4 Chest question UI with pixel-ui components and countdown; feedback for no-loot vs loot; HUD with five hearts, mudball count and boost timer; child-friendly "knocked out" copy
  - Implemented; question open/close logic and HUD mapping are unit-tested, the rendering needs a manual browser check. Choices use `PixelButton` (`PixelChoiceRow` is the editor's text-input row).
  - Note: close the question UI whenever `state.players[me].answering` turns false (a `chestResult` sent while the player was dropped is lost; see design.md §4)
- [ ] 6.5 Match end screen with placements and quiz performance
  - Implemented; needs a manual browser check. Quiz performance is the local player's own count (questions received / correct results); per-player served/correct stays server-side until phase 5.
- [ ] 6.6 `assets.ts` manifest with graphics-generated placeholders for every in-canvas asset (player, mudball, chest, tiles, obstacles, zone overlay); Phaser configured with `pixelArt: true` and integer scaling
  - Implemented (pixel grids x4, zone overlay drawn by the scene); needs a manual browser check.
- [x] 6.7 Add `heart`, `mudball`, `speed` and `chest` icons to `PixelIcon` on the existing grid (no emoji)
- [ ] 6.8 Per-player tint/hat-color variation plus name tags so 30 players are distinguishable
  - Implemented; 30 distinct, client-independent tints are unit-tested, the rendering needs a manual browser check.
- [ ] 6.9 Map art from Kenney Top-down Shooter (tiles only, no characters/weapons): copy the used tiles into `client/public/games/battle-royale/`, build a packed atlas, render ground as a `TileSprite` and obstacles as seeded sprites; use crate art for chests; add `License.txt` + credit in `client/public/ATTRIBUTION.md`; do not commit the zips
- [ ] 6.9b (optional, after playtest) Pixelation/UCAB-palette pass over the map tiles if the vector look clashes with the pixel HUD
- [ ] 6.10 Audio: reuse `success-sound`/`error-sound`/songs; add throw, hit, chest-open, boost and zone-warning cues via `AudioService`

## 7. Verification

- [ ] 7.1 Unit tests for `sim/` and loot pass; `npm run build` passes
- [ ] 7.2 End-to-end with 2 browser clients (plus a 30-client headless load run from 1.5): create/join by code and invite, open chest, correct answer yields loot, wrong/timeout yields none, combat, zone, winner, results persisted and visible in My Matches
- [ ] 7.3 Regression: a 2-client Jumper match still works identically and old match history still loads
