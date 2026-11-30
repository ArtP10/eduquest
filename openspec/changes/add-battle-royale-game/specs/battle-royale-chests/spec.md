## ADDED Requirements

### Requirement: Chests on the map
The arena SHALL contain chests at predefined positions, each openable once during a match.

#### Scenario: Chest placement
- **WHEN** a match starts
- **THEN** every chest of the map is present and closed

### Requirement: Opening a chest asks a question
Questions SHALL come from the room's quiz, which is created beforehand (including quizzes generated from a teacher's PDF through the existing AI generation); no question generation happens during a match. When a living player is within interaction range of a closed chest and requests to open it, the server SHALL send that player, and only that player, a question from that quiz, drawn without repeating questions already served to that player until the pool is exhausted.

#### Scenario: Player opens a chest
- **WHEN** a player in range requests to open a closed chest
- **THEN** the chest becomes locked to that player and the server sends them a question (text, choices, time limit) without revealing the correct answer

#### Scenario: Out of range or already taken
- **WHEN** a player requests to open a chest that is out of range, already opened, or locked by another player
- **THEN** the server rejects the request and sends no question

#### Scenario: Question pool exhausted
- **WHEN** a player has been served every question of the quiz
- **THEN** the server starts reusing questions in a new shuffled order

### Requirement: Answer resolution gates loot
The server SHALL validate the answer. A correct answer within the time limit SHALL grant a loot roll. A wrong answer or a timeout SHALL grant **no loot**, and the chest SHALL be consumed either way.

#### Scenario: Correct answer
- **WHEN** the player submits the correct choice before the time limit
- **THEN** the server rolls loot, applies it to the player, and the chest is consumed

#### Scenario: Wrong answer
- **WHEN** the player submits a wrong choice
- **THEN** the player receives no loot and the chest is consumed

#### Scenario: Timeout or disconnect
- **WHEN** the time limit elapses without an answer or the player disconnects
- **THEN** the player receives no loot and the chest is consumed

#### Scenario: Only the first answer counts
- **WHEN** the player submits more than one answer for the same chest question
- **THEN** only the first is evaluated

#### Scenario: Feedback after resolution
- **WHEN** a chest question resolves (correct, wrong, timeout or discarded)
- **THEN** the server tells only that player the outcome, any loot received and the correct choice, and the correct choice is never sent to any client before the question resolves

### Requirement: Answering has a risk
While a player has an open chest question they SHALL be unable to move or attack and SHALL remain vulnerable to damage; an eliminated player's open question SHALL be discarded with no loot.

#### Scenario: No moving or attacking while answering
- **WHEN** a player with an open question sends movement or attack input
- **THEN** the server ignores it until the question resolves

#### Scenario: Attacked while answering
- **WHEN** another player damages a player who has an open question
- **THEN** damage applies normally and, if the player is eliminated, the question is discarded

### Requirement: Answers are recorded for history
The system SHALL record, per player, each chest question served and whether it was answered correctly, so that match results can show quiz performance.

#### Scenario: Results include quiz performance
- **WHEN** a match ends
- **THEN** each player's result includes the number of questions served and answered correctly
