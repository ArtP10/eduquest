import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PixelPanel } from '../../../shared/pixel-ui/pixel-panel/pixel-panel';
import { PixelButton } from '../../../shared/pixel-ui/pixel-button/pixel-button';
import { PixelIcon } from '../../../shared/pixel-icon';
import type { BrStanding } from '../br-view';

/**
 * End-of-match standings, and the smaller "fuera de juego" card shown while
 * a knocked-out player keeps watching the match. Child-friendly copy: players
 * are knocked out ("fuera de juego"), never killed.
 */
@Component({
  selector: 'app-br-results',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PixelPanel, PixelButton, PixelIcon],
  template: `
    @if (mode() === 'knocked-out') {
      <app-pixel-panel [title]="'¡Quedaste fuera de juego!'">
        <p>Puesto <strong>#{{ myPlacement() }}</strong> de {{ standings().length }} &middot; {{ myKnockOuts() }} {{ myKnockOuts() === 1 ? 'noqueo' : 'noqueos' }}</p>
        @if (spectating(); as name) {
          <p class="dim">Mirando a {{ name }}&hellip;</p>
        }
        <app-pixel-button variant="secondary" size="compact" (click)="leave.emit()">Volver al inicio</app-pixel-button>
      </app-pixel-panel>
    } @else {
      <app-pixel-panel [title]="headline()">
        @if (quizTitle()) {
          <p class="dim">{{ quizTitle() }}</p>
        }
        <p>
          Tu puesto: <strong>#{{ myPlacement() }}</strong> &middot; {{ myKnockOuts() }}
          {{ myKnockOuts() === 1 ? 'noqueo' : 'noqueos' }} &middot; preguntas correctas: {{ questionsCorrect() }}/{{ questionsServed() }}
        </p>
        <ol class="standings">
          @for (row of standings(); track row.playerId) {
            <li [class.me]="row.isMe">
              <span class="place">#{{ row.placement || 1 }}</span>
              @if (row.isWinner) {
                <app-pixel-icon name="trophy" [size]="14" />
              }
              <span class="name">{{ row.name }}</span>
              <span class="kills">{{ row.kills }} <app-pixel-icon name="mudball" [size]="12" /></span>
            </li>
          }
        </ol>
        <app-pixel-button (click)="leave.emit()">Volver al inicio</app-pixel-button>
      </app-pixel-panel>
    }
  `,
  styles: `
    :host {
      display: block;
      width: min(460px, 92%);
    }
    p {
      margin: 0;
      color: var(--ucab-paper);
    }
    .dim {
      color: var(--ucab-paper-dim);
      font-size: 0.85rem;
    }
    .standings {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 0.3rem;
      max-height: 260px;
      overflow-y: auto;
      li {
        display: flex;
        align-items: center;
        gap: 0.5rem;
        padding: 0.35rem 0.6rem;
        background: var(--ucab-ink-3);
        color: var(--ucab-paper);
        font-size: 0.9rem;
        &.me {
          outline: 2px solid var(--ucab-gold);
        }
      }
    }
    .place {
      font-family: var(--font-data);
      font-size: 1.1rem;
      color: var(--ucab-gold);
      min-width: 2.2rem;
    }
    .name {
      flex: 1;
      min-width: 0;
      overflow-wrap: anywhere;
    }
    .kills {
      display: inline-flex;
      align-items: center;
      gap: 0.25rem;
      color: var(--ucab-paper-dim);
    }
  `
})
export class BrResults {
  readonly mode = input<'knocked-out' | 'ended'>('ended');
  readonly standings = input<BrStanding[]>([]);
  readonly quizTitle = input('');
  readonly questionsServed = input(0);
  readonly questionsCorrect = input(0);
  readonly spectating = input<string | null>(null);
  readonly leave = output<void>();

  private readonly me = computed(() => this.standings().find((row) => row.isMe));
  protected readonly myPlacement = computed(() => this.me()?.placement || 1);
  protected readonly myKnockOuts = computed(() => this.me()?.kills ?? 0);

  protected readonly headline = computed(() => {
    const winner = this.standings().find((row) => row.isWinner);
    if (!winner) return '¡Empate! Nadie quedó en pie';
    return winner.isMe ? '¡Ganaste la partida!' : `¡Ganó ${winner.name}!`;
  });
}
