import { Component, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RoomSession } from '../core/room-session.service';
import { DEFAULT_GAME_ID } from '../core/games';
import { PixelIcon } from '../shared/pixel-icon';
import { RoomCreationState } from '../quiz-library/room-creation-state';

@Component({
  selector: 'app-lobby',
  imports: [FormsModule, PixelIcon],
  templateUrl: './lobby.html',
  styleUrl: './lobby.scss'
})
export class Lobby {
  protected readonly session = inject(RoomSession);
  private readonly roomCreationState = inject(RoomCreationState);

  protected readonly displayName = signal('');
  protected readonly joinCode = signal(this.codeFromInviteUrl());
  protected readonly busy = signal(false);

  private codeFromInviteUrl(): string {
    const match = window.location.pathname.match(/\/join\/([A-Za-z0-9]{6})/);
    return match ? match[1].toUpperCase() : '';
  }

  /**
   * Carries the display name (and the chosen game) into the Quiz Library —
   * room creation itself happens there once a card is picked (see
   * RoomCreationState). With a single registered game there is no picker:
   * the registry's only game is used.
   */
  protected createRoom(): void {
    if (!this.displayName().trim()) return;
    this.roomCreationState.startCreatingRoom(this.displayName().trim(), DEFAULT_GAME_ID);
  }

  /** The room's game is resolved from its code (GET /rooms/:code) before joining through that game's transport. */
  protected async joinRoom(): Promise<void> {
    if (!this.displayName().trim() || !this.joinCode().trim()) return;
    this.busy.set(true);
    await this.session.joinRoom(this.joinCode().trim().toUpperCase(), this.displayName().trim());
    this.busy.set(false);
  }

  protected async startMatch(): Promise<void> {
    this.busy.set(true);
    await this.session.startMatch();
    this.busy.set(false);
  }
}
