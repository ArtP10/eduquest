import { Component, computed, inject, signal } from '@angular/core';
import { FormsModule } from '@angular/forms';
import { RoomSession } from '../core/room-session.service';
import { DEFAULT_GAME_ID, GAME_REGISTRY, findGame } from '../core/games';
import { PixelIcon } from '../shared/pixel-icon';
import { PixelButton } from '../shared/pixel-ui/pixel-button/pixel-button';
import { RoomCreationState } from '../quiz-library/room-creation-state';

@Component({
  selector: 'app-lobby',
  imports: [FormsModule, PixelIcon, PixelButton],
  templateUrl: './lobby.html',
  styleUrl: './lobby.scss'
})
export class Lobby {
  protected readonly session = inject(RoomSession);
  private readonly roomCreationState = inject(RoomCreationState);

  protected readonly displayName = signal('');
  protected readonly joinCode = signal(this.codeFromInviteUrl());
  protected readonly busy = signal(false);

  /** Registered games, for the picker (shown only when there is more than one). */
  protected readonly games = GAME_REGISTRY;
  protected readonly selectedGameId = signal(DEFAULT_GAME_ID);
  /** The current room's game minimum (Jumper: 1), so the Start button follows the registry. */
  protected readonly minPlayers = computed(() => findGame(this.session.gameId())?.minPlayers ?? 1);

  private codeFromInviteUrl(): string {
    const match = window.location.pathname.match(/\/join\/([A-Za-z0-9]{6})/);
    return match ? match[1].toUpperCase() : '';
  }

  /**
   * Carries the display name (and the chosen game) into the Quiz Library —
   * room creation itself happens there once a card is picked (see
   * RoomCreationState). The picker starts on the registry's default game, so
   * not touching it keeps the single-game behavior.
   */
  protected createRoom(): void {
    if (!this.displayName().trim()) return;
    this.roomCreationState.startCreatingRoom(this.displayName().trim(), this.selectedGameId());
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
