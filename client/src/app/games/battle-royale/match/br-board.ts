import { AfterViewInit, Component, ElementRef, OnDestroy, inject, output, viewChild } from '@angular/core';
import Phaser from 'phaser';
import { BattleRoyaleClient } from '../battle-royale-client';
import { BrScene, CANVAS_HEIGHT, CANVAS_WIDTH, type BrSceneBridge } from './br-scene';

/** Hosts the Phaser game and bridges the scene to the battle royale client. */
@Component({
  selector: 'app-br-board',
  template: `<div class="phaser-host" #host></div>`,
  styles: `
    .phaser-host {
      display: flex;
      justify-content: center;
      line-height: 0;
    }
  `
})
export class BrBoard implements AfterViewInit, OnDestroy {
  private readonly client = inject(BattleRoyaleClient);
  private readonly hostRef = viewChild.required<ElementRef<HTMLDivElement>>('host');

  /** Id of the closest chest in range (null when none). */
  readonly nearestChest = output<string | null>();
  /** Name of the spectated player after a knock-out (null while playing). */
  readonly spectating = output<string | null>();

  private game: Phaser.Game | null = null;

  ngAfterViewInit(): void {
    const client = this.client;
    const bridge: BrSceneBridge = {
      get sessionId() {
        return client.sessionId;
      },
      state: () => client.state,
      onPatch: (listener) => client.onPatch(listener),
      inputLocked: () => client.question() !== null || client.phase() !== 'playing',
      sendMove: (x, y) => client.sendMove(x, y),
      sendAttack: (x, y) => client.sendAttack(x, y),
      openChest: (id) => client.openChest(id),
      nearestChestChanged: (id) => this.nearestChest.emit(id),
      spectatingChanged: (name) => this.spectating.emit(name)
    };
    const scene = new BrScene();
    scene.setBridge(bridge);

    this.game = new Phaser.Game({
      type: Phaser.AUTO,
      width: CANVAS_WIDTH,
      height: CANVAS_HEIGHT,
      parent: this.hostRef().nativeElement,
      backgroundColor: '#0b1b24',
      pixelArt: true,
      scene
    });
  }

  ngOnDestroy(): void {
    this.game?.destroy(true);
    this.game = null;
  }
}
