## ADDED Requirements

### Requirement: Battle royale room lifecycle
A battle royale room SHALL be created for a chosen quiz, registered in the platform room directory under game id `battle-royale` with a room code and invite link, and SHALL move through `lobby`, `playing` and `ended`. Only the host SHALL be able to start, and only when at least the minimum number of players (2) is present. A room SHALL accept up to 30 players and SHALL reject joins beyond that.

#### Scenario: Room is full
- **WHEN** a 31st client tries to join a room that already has 30 players
- **THEN** the join is rejected with an error indicating the room is full

#### Scenario: Create and join
- **WHEN** a client creates a battle royale room and others join with the room code or invite link
- **THEN** all players appear in the waiting room and the host can start the match

#### Scenario: Start below minimum players
- **WHEN** the host tries to start with fewer than 2 players
- **THEN** the server rejects the start and the room stays in `lobby`

#### Scenario: Join after start
- **WHEN** a client tries to join a room whose status is not `lobby`
- **THEN** the join is rejected

### Requirement: Authoritative simulation
The server SHALL run the match simulation at a fixed tick rate and SHALL be the only authority over positions, health, inventory, chests, loot and eliminations. Clients SHALL send inputs only and render server state.

#### Scenario: Client cannot set its own state
- **WHEN** a client sends a position, health or inventory value instead of an input
- **THEN** the server ignores it and state changes only through validated inputs

#### Scenario: Movement is bounded
- **WHEN** a player sends movement input
- **THEN** the server moves the player at no more than its current speed and keeps it inside the map and out of solid obstacles

### Requirement: Mudball combat
Players SHALL attack by throwing mudballs in their aiming direction. Mudballs SHALL be projectiles simulated by the server that travel at a fixed speed up to a maximum range, are blocked by obstacles, and damage the first other living player they touch. Each throw SHALL consume one mudball and respect a cooldown. A player whose health reaches zero SHALL be knocked out.

#### Scenario: Mudball hits
- **WHEN** a mudball touches another living player
- **THEN** the mudball is removed and the target loses one hit of health, and the thrower is credited if the target is knocked out

#### Scenario: Mudball misses
- **WHEN** a mudball reaches its maximum range or hits an obstacle
- **THEN** it is removed with no damage

#### Scenario: Knocked out
- **WHEN** a player's health reaches zero
- **THEN** the player is knocked out and can no longer act or be targeted

#### Scenario: Child-friendly presentation
- **WHEN** a player is knocked out
- **THEN** the game presents it as being knocked out of the match, with no violent imagery or wording

### Requirement: Map scale
The map size SHALL be defined by traversal time: the time to run from one edge to the opposite edge at base speed SHALL be a single configuration constant, and the map dimensions SHALL be derived from it and the base movement speed.

#### Scenario: Changing the crossing time
- **WHEN** the crossing-time constant is changed
- **THEN** the map dimensions derived from it change accordingly with no other simulation changes

### Requirement: Shrinking safe zone
The arena SHALL have a safe zone that shrinks over time in defined stages; players outside it SHALL take periodic damage.

#### Scenario: Player outside the zone
- **WHEN** a player is outside the current safe zone
- **THEN** the player takes zone damage each damage interval until back inside or eliminated

### Requirement: Win condition and results
The match SHALL end when one player (or no player) remains alive, and the system SHALL record placements, kills and survival time and persist the match through the platform match service.

#### Scenario: Last player standing
- **WHEN** exactly one living player remains
- **THEN** the match ends, that player is placed first, and results are persisted and shown to all players

#### Scenario: Simultaneous knock-outs share the best placement
- **WHEN** several players are knocked out on the same tick and at least one player is still in the match after it
- **THEN** they all share the best placement of the tie group, which is the number of players still in the match after that tick plus one (for example, out of 3 players with 2 knocked out together, the survivor is first and both are second; out of 4 with 2 knocked out together, both are third)

#### Scenario: Simultaneous final knock-out
- **WHEN** every player still in the match is knocked out on the same tick
- **THEN** the match ends as a draw with no winner and all of those players share first place

### Requirement: Disconnection handling
A player who disconnects during a match SHALL be treated as eliminated after a short grace period unless they reconnect.

#### Scenario: Disconnect and no return
- **WHEN** a player disconnects and does not reconnect within the grace period
- **THEN** the player is eliminated and placed accordingly
