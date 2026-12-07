import { ChangeDetectionStrategy, Component, HostListener, computed, inject, signal } from '@angular/core';
import { RoomSession } from '../../../core/room-session.service';
import { BattleRoyaleClient } from '../battle-royale-client';
import { questionSecondsLeft } from '../br-view';
import { BrBoard } from './br-board';
import { BrHud } from './br-hud';
import { BrQuestionPanel } from './br-question-panel';
import { BrResults } from './br-results';

/** The running (or finished) match: canvas, HUD and the overlays on top of it. */
@Component({
  selector: 'app-br-match',
  changeDetection: ChangeDetectionStrategy.OnPush,
  imports: [BrBoard, BrHud, BrQuestionPanel, BrResults],
  templateUrl: './br-match.html',
  styleUrl: './br-match.scss'
})
export class BrMatch {
  protected readonly client = inject(BattleRoyaleClient);
  private readonly session = inject(RoomSession);

  protected readonly nearestChest = signal<string | null>(null);
  protected readonly spectating = signal<string | null>(null);

  protected readonly secondsLeft = computed(() => {
    const question = this.client.question();
    return question ? questionSecondsLeft(question.deadline, this.client.timeMs()) : 0;
  });
  protected readonly heartHp = computed(() => (this.client.hud()?.maxHealth ?? 100) / 5);
  protected readonly knockedOut = computed(() => {
    const hud = this.client.hud();
    return this.client.phase() === 'playing' && !!hud && !hud.alive;
  });

  /** Keys 1-4 answer the open question (mouse works too). */
  @HostListener('window:keydown', ['$event'])
  protected onKey(event: KeyboardEvent): void {
    if (!this.client.question()) return;
    const index = ['1', '2', '3', '4'].indexOf(event.key);
    if (index >= 0) this.client.answer(index as 0 | 1 | 2 | 3);
  }

  protected leave(): void {
    this.session.leaveRoom();
  }
}
