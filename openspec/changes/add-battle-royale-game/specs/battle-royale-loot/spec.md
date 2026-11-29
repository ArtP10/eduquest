## ADDED Requirements

### Requirement: Loot categories
A correct chest answer SHALL yield exactly one of three loot categories: mudball ammo, health, or a speed boost. The game SHALL NOT include firearms or other realistic weapons. Loot definitions SHALL be data-driven rather than hardcoded in the simulation.

#### Scenario: Loot definitions are data-driven
- **WHEN** the weights or amounts of a loot category are changed in the loot table data
- **THEN** the new values apply without changing simulation code

### Requirement: Server-side loot roll
Loot SHALL be rolled by the server from a weighted table when a chest answer is correct; clients SHALL NOT influence the roll.

#### Scenario: Weighted roll
- **WHEN** a correct answer triggers a roll
- **THEN** one category is chosen according to the table's weights and delivered to the player

### Requirement: Mudball ammo
Players SHALL attack by throwing mudballs and SHALL start the match with a limited number of mudballs. Ammo loot SHALL add mudballs up to a maximum carry limit; a player with no mudballs SHALL be unable to attack.

#### Scenario: Ammo loot adds mudballs
- **WHEN** a player receives ammo loot
- **THEN** their mudball count increases by the loot amount, capped at the maximum carry limit

#### Scenario: Out of ammo
- **WHEN** a player with zero mudballs attempts to attack
- **THEN** no mudball is thrown

### Requirement: Health
Players SHALL have a health pool such that five mudball hits knock a player out from full health. Health loot SHALL restore health up to the maximum. Health SHALL be shown to players as five hearts.

#### Scenario: Five hits to knock out
- **WHEN** a full-health player is hit by five mudballs with no healing in between
- **THEN** the player is knocked out on the fifth hit

#### Scenario: Heal capped at maximum
- **WHEN** a player receives health loot that would exceed maximum health
- **THEN** health is set to the maximum

### Requirement: Speed boost
A speed boost SHALL temporarily increase the player's movement speed for a fixed duration, after which speed returns to normal; receiving a boost while one is active SHALL refresh the duration without stacking.

#### Scenario: Boost expires
- **WHEN** the boost duration elapses
- **THEN** the player's speed returns to its base value

#### Scenario: Boost does not stack
- **WHEN** a player receives a second boost while one is active
- **THEN** the duration is refreshed and speed does not exceed the single-boost value
