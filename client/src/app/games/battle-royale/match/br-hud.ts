import { ChangeDetectionStrategy, Component, computed, input } from '@angular/core';
import { PixelIcon } from '../../../shared/pixel-icon';
import { heartsFor, type BrHud as BrHudState } from '../br-view';

/** Top bar of the match: hearts, mudballs, boost, players left and zone timer. */
@Component({
  selector: 'app-br-hud',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PixelIcon],
  template: `
    @if (hud(); as h) {
      <div class="hud pixel-panel">
        <span class="hearts" [attr.aria-label]="'Vida: ' + h.health + ' de ' + h.maxHealth">
          @for (fill of hearts(); track $index) {
            <span class="heart" [class.empty]="fill === 'empty'" [class.half]="fill === 'half'">
              <app-pixel-icon name="heart" [size]="18" />
              @if (fill === 'half') {
                <span class="half-fill"><app-pixel-icon name="heart" [size]="18" /></span>
              }
            </span>
          }
        </span>
        <span class="stat" title="Bolas de barro">
          <app-pixel-icon name="mudball" [size]="16" />{{ h.ammo }}<span class="dim">/{{ h.maxAmmo }}</span>
        </span>
        @if (h.boostSeconds > 0) {
          <span class="stat boost" title="Velocidad extra">
            <app-pixel-icon name="speed" [size]="16" />{{ h.boostSeconds }}s
          </span>
        }
        <span class="stat" title="Jugadores en juego">
          <app-pixel-icon name="player" [size]="16" />{{ h.aliveCount }}<span class="dim">/{{ h.playerCount }}</span>
        </span>
        @if (h.zoneStage > 0) {
          <span class="stat zone" [class.shrinking]="h.zoneShrinking">
            <app-pixel-icon name="timer" [size]="16" />
            @if (h.zoneSeconds > 0) {
              {{ h.zoneShrinking ? 'La zona se achica' : 'Zona ' + h.zoneStage + ' en' }} {{ h.zoneSeconds }}s
            } @else {
              Zona final
            }
          </span>
        }
      </div>
    }
  `,
  styles: `
    .hud {
      display: flex;
      align-items: center;
      gap: 1.25rem;
      flex-wrap: wrap;
      padding: 0.4rem 1rem;
      font-family: var(--font-data);
      font-size: 1.2rem;
      color: var(--ucab-paper);
    }
    .hearts {
      display: inline-flex;
      gap: 0.2rem;
    }
    .heart {
      position: relative;
      display: inline-flex;
      color: var(--danger);
      &.empty,
      &.half {
        color: var(--ucab-ink-3);
      }
    }
    // Left half of a red heart over the dim one.
    .half-fill {
      position: absolute;
      inset: 0;
      display: inline-flex;
      color: var(--danger);
      clip-path: inset(0 50% 0 0);
    }
    .stat {
      display: inline-flex;
      align-items: center;
      gap: 0.35rem;
    }
    .dim {
      color: var(--ucab-paper-dim);
    }
    .boost {
      color: var(--ucab-blue);
    }
    .zone {
      margin-left: auto;
      color: var(--ucab-gold);
      &.shrinking {
        color: var(--danger);
      }
    }
  `
})
export class BrHud {
  readonly hud = input<BrHudState | null>(null);

  protected readonly hearts = computed(() => {
    const h = this.hud();
    return h ? heartsFor(h.health, h.maxHealth / 5) : [];
  });
}
