import { ChangeDetectionStrategy, Component, computed, input, output } from '@angular/core';
import { PixelPanel } from '../../../shared/pixel-ui/pixel-panel/pixel-panel';
import { PixelButton } from '../../../shared/pixel-ui/pixel-button/pixel-button';
import { PixelIcon } from '../../../shared/pixel-icon';
import type { ChestFeedback, OpenQuestion } from '../battle-royale-client';

/**
 * Chest question (while open) or its result (for a moment after it
 * resolves). Built from the pixel-ui kit; the choices are PixelButtons, since
 * PixelChoiceRow is the quiz editor's text-input row.
 */
@Component({
  selector: 'app-br-question-panel',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [PixelPanel, PixelButton, PixelIcon],
  template: `
    @if (question(); as q) {
      <app-pixel-panel [title]="'Cofre'">
        <p class="timer" [class.low]="secondsLeft() <= 5">
          <app-pixel-icon name="timer" [size]="14" /> {{ secondsLeft() }}s
        </p>
        <p class="text">{{ q.text }}</p>
        <div class="choices">
          @for (choice of q.choices; track $index) {
            <span class="choice" [class.chosen]="q.chosenIndex === $index">
              <app-pixel-button
                [variant]="q.chosenIndex === $index ? 'primary' : 'secondary'"
                [disabled]="q.chosenIndex !== null"
                (click)="pick($index)"
              >
                {{ $index + 1 }}. {{ choice }}
              </app-pixel-button>
            </span>
          }
        </div>
        @if (q.chosenIndex !== null) {
          <p class="hint">Respuesta enviada&hellip;</p>
        } @else {
          <p class="hint">Mientras respondés no podés moverte, ¡pero te pueden alcanzar!</p>
        }
      </app-pixel-panel>
    } @else if (feedback(); as f) {
      <app-pixel-panel [title]="title()">
        <p class="outcome" [class.good]="f.result.outcome === 'correct'">
          <app-pixel-icon [name]="f.result.outcome === 'correct' ? 'correct' : 'incorrect'" [size]="16" />
          {{ lootText() }}
        </p>
        @if (f.question && f.result.outcome !== 'correct') {
          <p class="answer">Respuesta correcta: {{ f.question.choices[f.result.correctIndex] }}</p>
        }
      </app-pixel-panel>
    }
  `,
  styles: `
    :host {
      display: block;
      width: min(440px, 92%);
    }
    p {
      margin: 0;
    }
    .timer {
      display: inline-flex;
      align-items: center;
      gap: 0.4rem;
      font-family: var(--font-data);
      font-size: 1.3rem;
      color: var(--ucab-gold);
      &.low {
        color: var(--danger);
      }
    }
    .text {
      font-weight: 700;
      color: var(--ucab-paper);
    }
    .choices {
      display: grid;
      grid-template-columns: 1fr 1fr;
      gap: 0.6rem;
    }
    .choice ::ng-deep .pixel-button {
      width: 100%;
      height: 100%;
      text-transform: none;
      overflow-wrap: break-word;
    }
    .hint {
      font-size: 0.8rem;
      color: var(--ucab-paper-dim);
    }
    .outcome {
      display: inline-flex;
      align-items: center;
      gap: 0.5rem;
      font-weight: 700;
      color: var(--danger);
      &.good {
        color: var(--ucab-green);
      }
    }
    .answer {
      color: var(--ucab-paper);
    }
  `
})
export class BrQuestionPanel {
  readonly question = input<OpenQuestion | null>(null);
  readonly feedback = input<ChestFeedback | null>(null);
  readonly secondsLeft = input(0);
  /** HP per heart (max health / 5), to phrase health loot in hearts. */
  readonly heartHp = input(20);
  readonly choose = output<0 | 1 | 2 | 3>();

  protected readonly title = computed(() => {
    switch (this.feedback()?.result.outcome) {
      case 'correct':
        return '¡Correcto!';
      case 'wrong':
        return 'Incorrecto';
      case 'timeout':
        return 'Se acabó el tiempo';
      default:
        return 'Pregunta descartada';
    }
  });

  protected readonly lootText = computed(() => {
    const result = this.feedback()?.result;
    if (!result || result.outcome !== 'correct' || !result.loot) return 'Sin botín';
    const { kind, amount } = result.loot;
    if (kind === 'ammo') return amount ? `+${amount} bolas de barro` : 'Bolas de barro al máximo';
    if (kind === 'health') {
      if (!amount) return 'Vida al máximo';
      const hearts = amount / this.heartHp();
      if (!Number.isInteger(hearts)) return `+${amount} de vida`;
      return `+${hearts} ${hearts === 1 ? 'corazón' : 'corazones'}`;
    }
    return '¡Velocidad extra!';
  });

  protected pick(index: number): void {
    if (this.question()?.chosenIndex !== null) return;
    this.choose.emit(index as 0 | 1 | 2 | 3);
  }
}
