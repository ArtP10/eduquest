# platform-workspace Specification

## Purpose

Defines the workspace rules of the Eduquest monorepo: package naming, shared types split by platform and game ownership, behavior-preserving restructuring, and working migration scripts.

## Requirements

### Requirement: Eduquest package names
The workspace packages SHALL be named `eduquest` (root), `@eduquest/server`, `@eduquest/shared` and the existing client package, with all imports of the former `@quizjumper/shared` updated. The workspace folders `client`, `server` and `shared` SHALL remain.

#### Scenario: No stale package references
- **WHEN** the repo is searched for `@quizjumper` (excluding archived OpenSpec changes and lockfile history)
- **THEN** no import or dependency references it

#### Scenario: Clean install and build
- **WHEN** `npm install` then `npm run build` run from the repo root
- **THEN** both server and client build successfully

### Requirement: Shared types split by ownership
`shared/` SHALL separate platform types (`Quiz`, `QuizQuestion`, room, lobby, leaderboard and end-of-match types) from game-specific types (Jumper climb/freeze/results events, modifiers, positions, platform seed, PRNG) under `shared/platform` and `shared/games/jumper`, each reachable through a package `exports` entry.

#### Scenario: Platform code does not import game types
- **WHEN** platform server or client code imports from `@eduquest/shared`
- **THEN** it imports only `platform` entries, never `games/*`

### Requirement: Behavior-preserving restructure
The restructure SHALL NOT change gameplay, socket event names or payload shapes, question format, quiz builder behavior, the AI prompt, or visuals.

#### Scenario: Two-client Jumper match
- **WHEN** two clients create/join a room and play a full Jumper match after the restructure
- **THEN** phases, timing, scoring, ghost positions, results and match history behave identically to before

### Requirement: Working migration scripts
The server `migrate`, `migrate:up` and `migrate:down` scripts SHALL run from the workspace regardless of where `node-pg-migrate` is hoisted.

#### Scenario: Run migrations with hoisted dependency
- **WHEN** `npm run migrate:up -w server` is executed and `node-pg-migrate` exists only in the root `node_modules`
- **THEN** migrations run (given a valid `DATABASE_URL`) without a module-not-found error
