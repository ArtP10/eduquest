## MODIFIED Requirements

### Requirement: Room Creation
The system SHALL allow a client to create a new room for a chosen game, becoming that room's host, and receive a unique room code and a shareable invite link that both resolve to the same room. The room SHALL record its game id and a game-owned session reference.

#### Scenario: Client creates a room
- **WHEN** a client requests to create a room for a registered game
- **THEN** the server creates a new room in `lobby` status, records the game id and a session reference, assigns it a unique room code, designates the creating client as host, and returns the room code and invite link to the client

#### Scenario: Room code and invite link resolve to the same room
- **WHEN** one client joins using the room code and another client joins using the invite link generated for the same room
- **THEN** both clients end up in the same room

#### Scenario: Unknown game id
- **WHEN** a client requests a room for a game id that is not registered
- **THEN** the server rejects the request with an error and creates no room

## ADDED Requirements

### Requirement: Room lookup by code
The system SHALL provide a game-agnostic way to resolve a room code to its game id and status without joining, so clients can pick the right game route and transport from a room code or invite link.

#### Scenario: Existing room
- **WHEN** a client looks up an existing room code
- **THEN** the server returns the room's code, game id and status

#### Scenario: Nonexistent room
- **WHEN** a client looks up a code that matches no active room
- **THEN** the server responds that the room was not found
