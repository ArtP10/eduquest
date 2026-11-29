## ADDED Requirements

### Requirement: Matches record their game
Every persisted match SHALL record the id of the game it was played in. Matches persisted before this change SHALL be treated as game `jumper`.

#### Scenario: Battle royale match persisted
- **WHEN** a battle royale match ends and is persisted
- **THEN** the match record has game id `battle-royale`

#### Scenario: Existing matches
- **WHEN** a match persisted before this change is listed or viewed
- **THEN** it is reported as game `jumper` and its content is unchanged

### Requirement: Game-specific participant stats
Participant records SHALL be able to carry game-specific stats without requiring Jumper-only columns, so a game can store its own results (for battle royale: placement, kills, survival time, questions served and answered correctly).

#### Scenario: Battle royale stats stored
- **WHEN** a battle royale match is persisted
- **THEN** each participant's placement, kills, survival time and quiz performance are stored and returned in the match detail

### Requirement: My Matches shows the game
The My Matches list and match detail SHALL indicate each match's game, and SHALL display Jumper-specific fields (e.g. climb height) only for Jumper matches.

#### Scenario: Mixed history
- **WHEN** a user who played both games opens My Matches
- **THEN** each entry shows its game, and Jumper entries still show their climb height
