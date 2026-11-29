## Why

Eduquest is becoming a suite of gamified learning games, but only Jumper exists. A 2D battle royale where players earn loot by answering the teacher's quiz questions is the second game and the real test of the multi-game platform: it needs a real-time authoritative simulation (Colyseus), a per-player question flow instead of Jumper's synchronized phases, and a game-specific results shape. The goal now is a small, playable demo that proves the loop (explore → open chest → answer → loot → fight → last one standing) on top of the platform.

## What Changes

- **New game `battle-royale`** registered in the client and server game registries (depends on `restructure-eduquest-platform`; see Impact).
- **Server**: a Colyseus server attached to the shared Node HTTP server through `GameDefinition.attach`, plus a `BattleRoyaleRoom` with schema state, a fixed-tick authoritative simulation (movement, combat, shrinking safe zone, eliminations, win condition) living under `server/src/games/battle-royale`. Colyseus is installed in this change (not in the restructure).
- **Chest → question → loot loop**: players open chests on the map; the server sends that player a quiz question privately; a correct answer within the time limit rolls loot, a wrong answer or timeout gives **no loot** (the chest is consumed).
- **Loot system** (data-driven, child-friendly): only three outcomes, rolled server-side: mudball ammo (the only weapon), health, or a speed boost. Five mudball hits knock a player out; health shown as five hearts.
- **Quiz source**: the room uses an existing Eduquest quiz (library/builder). Teachers already generate quizzes from a PDF through the existing AI generation; no changes to that feature or the question format.
- **Client**: a lazy-loaded `games/battle-royale` module (Phaser scene + `@colyseus/sdk`), reusing the platform lobby shell and waiting-room component; room join resolves through `GET /rooms/:code`.
- **Match results**: BR results are persisted through `ctx.platform.matches.persist`; this requires a new migration adding `game_id` and a game-neutral `stats` column to match history (additive, Jumper rows default to `jumper`).
- **Demo scope**: one hand-built map, 2–30 players per session, mudball throwing, health and speed-boost loot, shrinking zone, last player standing wins; map sized by a traversal-time constant (default 120 s edge to edge). No bots, matchmaking, cosmetics or persistence of inventory.

Out of scope: Jumper changes, changes to the quiz format, quiz builder behavior or the AI prompt, per-game quiz settings, any generation of loot/maps from the PDF, client-side prediction/lag compensation beyond interpolation, deploy/scaling work for multiple server instances.

## Capabilities

### New Capabilities
- `battle-royale-gameplay`: Arena session lifecycle, authoritative movement and combat, shrinking safe zone, eliminations and win condition.
- `battle-royale-chests`: Chest interaction and the private question flow that gates loot (correct → loot, wrong/timeout → none).
- `battle-royale-loot`: Loot categories (weapons, healing, boosters), loot table, inventory and effects.

### Modified Capabilities
- `match-history`: Matches record which game they belong to and can store game-specific stats, so battle royale matches are listed and viewable without breaking Jumper history.

## Impact

- **Prerequisite**: `restructure-eduquest-platform` must be applied first (game registry, `GameContext`/`PlatformServices`, room directory, `GET /rooms/:code`, lazy game routes). Any gap found here is folded back into that change with `/opsx:update`, not patched in this one.
- **New code**: `server/src/games/battle-royale/**`, `client/src/app/games/battle-royale/**`, `shared/games/battle-royale/**`.
- **Dependencies**: server `@colyseus/core`, `@colyseus/ws-transport`, `@colyseus/schema`; client `@colyseus/sdk` (pinned: core 0.18.30, ws-transport 0.18.5, schema 5.0.52, sdk 0.18.10; the older `colyseus.js` 0.16 does not work with the 0.18 server).
- **Database**: one new migration for `matches.game_id` (default `'jumper'`) and a game-neutral `stats` JSON column; `match_players` stats for BR (kills, placement, survival time) go into `stats`.
- **Existing behavior**: Jumper and platform pages unchanged; the match-history API gains optional game fields only.
- **Open questions**: see `design.md`.
