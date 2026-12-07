import { ChangeDetectionStrategy, Component, inject } from '@angular/core';
import { RoomSession } from '../../core/room-session.service';
import { Lobby } from '../../lobby/lobby';
import { PixelPanel } from '../../shared/pixel-ui/pixel-panel/pixel-panel';
import { PixelButton } from '../../shared/pixel-ui/pixel-button/pixel-button';
import { BattleRoyaleClient } from './battle-royale-client';
import { BrMatch } from './match/br-match';

/**
 * Battle royale in-room shell (lazy route `/games/battle-royale`): the
 * platform waiting room fed from `RoomSession`, then the match, which keeps
 * rendering under the end-of-match standings.
 */
@Component({
  selector: 'app-battle-royale-room',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [Lobby, BrMatch, PixelPanel, PixelButton],
  template: `
    @if (client.connectionLost()) {
      <div class="lost">
        <app-pixel-panel [title]="'Sin conexión'">
          <p>Se perdió la conexión con la sala.</p>
          <app-pixel-button (click)="session.leaveRoom()">Volver al inicio</app-pixel-button>
        </app-pixel-panel>
      </div>
    } @else if (!session.roomCode() || session.status() === 'lobby') {
      <app-lobby />
    } @else {
      <app-br-match />
    }
  `,
  styles: `
    // Same stacking context as the Jumper room (see jumper-room.scss).
    :host {
      position: relative;
      z-index: 1;
    }
    .lost {
      width: min(380px, 92vw);
      p {
        margin: 0;
        color: var(--ucab-paper);
      }
    }
  `
})
export class BattleRoyaleRoom {
  protected readonly session = inject(RoomSession);
  protected readonly client = inject(BattleRoyaleClient);
}
