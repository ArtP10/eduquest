import { Injectable, inject, signal } from '@angular/core';
import { Router } from '@angular/router';
import { RoomSession } from '../core/room-session.service';
import { DEFAULT_GAME_ID } from '../core/games';

/**
 * Carries the display name (and the game chosen from the registry) entered
 * in the Lobby across the navigation into `/library`, and performs the actual
 * room-creation call once a card is picked there. A small injectable service
 * is simpler than routing a free-text display name through the URL and
 * doesn't need a heavier state-management dependency (see design.md
 * decision 6).
 */
@Injectable({ providedIn: 'root' })
export class RoomCreationState {
  private readonly session = inject(RoomSession);
  private readonly router = inject(Router);

  readonly pendingDisplayName = signal('');
  readonly pendingGameId = signal(DEFAULT_GAME_ID);

  startCreatingRoom(displayName: string, gameId: string = DEFAULT_GAME_ID): void {
    this.pendingDisplayName.set(displayName);
    this.pendingGameId.set(gameId);
    void this.router.navigate(['/library']);
  }

  /** On success the session enters the game's route; on failure the user is sent back to the lobby, where the error is shown. */
  async createRoomWithQuiz(quizId: string | undefined): Promise<void> {
    const displayName = this.pendingDisplayName().trim();
    if (!displayName) {
      void this.router.navigate(['/']);
      return;
    }
    const res = await this.session.createRoom(this.pendingGameId(), displayName, quizId);
    if (!res.ok) void this.router.navigate(['/']);
  }
}
