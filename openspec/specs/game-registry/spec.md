# game-registry Specification

## Purpose

Defines how Eduquest hosts multiple games: client and server game registries, lazy-loaded game modules, a transport-agnostic server contract with platform services, and a thin platform room directory that maps a room code to a game and a game-owned session.

## Requirements

### Requirement: Client game registry
The client SHALL expose a registry of available games, each entry declaring `id`, `name`, `minPlayers`, `maxPlayers` and `route`. Only the `jumper` game SHALL be registered in this change.

#### Scenario: Registry contents
- **WHEN** the client reads the game registry
- **THEN** it contains exactly one entry with id `jumper`, a display name, its player limits, and a route that lazy-loads the Jumper client module

#### Scenario: Lobby selects a game from the registry
- **WHEN** the user creates a room from the lobby
- **THEN** the lobby offers the games listed in the registry and creates the room for the selected game id
- **AND** the lobby code does not reference any game-specific module directly

### Requirement: Lazy-loaded game modules
Each game's client code SHALL live under `client/src/app/games/<id>` and be loaded lazily through its registry `route`, so platform pages do not bundle game engines (e.g. Phaser).

#### Scenario: Platform pages load without the game
- **WHEN** a user visits a platform page (home, library, quiz builder, match history)
- **THEN** the Jumper module and Phaser are not loaded until a Jumper room is entered

### Requirement: Server game registry with transport-agnostic contract
The server SHALL expose a registry of games, each entry declaring an `id` and a game-provided session/transport handler. The contract SHALL NOT assume Socket.IO: the handler receives the shared Node HTTP server and the platform room directory and attaches whatever transport it needs.

#### Scenario: Jumper is registered
- **WHEN** the server boots
- **THEN** the registry contains `jumper`, and its handler attaches a Socket.IO server namespace `/jumper` to the shared HTTP server

#### Scenario: Platform is transport-neutral
- **WHEN** the platform bootstrap code runs
- **THEN** it creates no Socket.IO server itself and imports no game-specific module except through the registry

#### Scenario: Another transport can be added
- **WHEN** a future game registers a handler that attaches a different transport (e.g. Colyseus) to the same HTTP server
- **THEN** no change to the registry contract, room service or platform bootstrap is required

### Requirement: Platform services exposed to games
The server SHALL give each game, through its attach context, transport-neutral platform services for verifying an auth token, loading a quiz for play, and persisting a match result. Games SHALL reach platform capabilities only through these services.

#### Scenario: Game authenticates a user without a specific transport
- **WHEN** a game receives an auth token from its transport (Socket.IO handshake or another transport's auth hook)
- **THEN** it verifies the token through the platform auth service and receives the user or a rejection

#### Scenario: Game persists a finished match
- **WHEN** a game finishes a match
- **THEN** it persists the result through the platform matches service without importing platform persistence modules

### Requirement: Platform room directory with game-owned room state
The platform SHALL keep, per room, only its code, invite link, game id and a game-defined session reference. Players, host, lobby status, quiz, answers and match state SHALL be owned by the game that the room belongs to. Games SHALL NOT import or depend on another game's room logic, and platform code SHALL NOT read game room contents.

#### Scenario: Jumper room state is game-owned
- **WHEN** a Jumper room is created and a match runs
- **THEN** players, host, status, platform seed, positions, modifiers and timers are held by `games/jumper`, and the platform directory holds only code, invite link, `gameId: 'jumper'` and the session reference

#### Scenario: Games are isolated
- **WHEN** a second game is added
- **THEN** it implements its own room model and flows without importing from `games/jumper`, sharing only the platform directory and its code/invite helpers
