## MODIFIED Requirements

### Requirement: Socket.IO Room Scoping
The system SHALL serve Jumper realtime traffic on the Socket.IO namespace `/jumper` and scope connections per game room, such that server broadcasts for a room are delivered only to clients that have joined that room.

#### Scenario: Broadcast reaches only room members
- **WHEN** the server emits an event to a specific room
- **THEN** only clients currently joined to that room receive the event, and clients in other rooms do not

#### Scenario: Jumper clients use the /jumper namespace
- **WHEN** a Jumper client connects to the server
- **THEN** it connects to the `/jumper` namespace and all Jumper events (`room:*`, `answer:submit`, `climb:progress`, `player:move`, `lobby:update`, `match:*`, `leaderboard:update`, `players:positions`) keep their existing names and payloads on that namespace
