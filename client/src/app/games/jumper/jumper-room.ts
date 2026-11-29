import { Component, effect, inject, signal } from '@angular/core';
import { RoomSession } from '../../core/room-session.service';
import { Lobby } from '../../lobby/lobby';
import { Leaderboard } from '../../leaderboard/leaderboard';
import { VictorySequence } from '../../room/victory-sequence/victory-sequence';
import { MatchEndStats } from '../../room/match-end-stats/match-end-stats';
import { Match } from './match/match';

/**
 * Jumper's in-room shell (lazy route `/games/jumper`): the platform waiting
 * room, the Phaser match with the live leaderboard, then the platform
 * victory sequence and end-stats panel — the same state switch Home used to
 * render at `/`.
 */
@Component({
  selector: 'app-jumper-room',
  imports: [Lobby, Match, Leaderboard, VictorySequence, MatchEndStats],
  templateUrl: './jumper-room.html',
  styleUrl: './jumper-room.scss'
})
export class JumperRoom {
  protected readonly session = inject(RoomSession);

  // Gates the stats panel behind the victory interstitial — see
  // openspec/changes/add-match-victory-sequence.
  protected readonly victoryRevealed = signal(false);

  constructor() {
    // A fresh match (or leaving the room) gets a fresh matchId — replay the
    // victory interstitial for it.
    effect(() => {
      this.session.matchId();
      this.victoryRevealed.set(false);
    });
  }
}
