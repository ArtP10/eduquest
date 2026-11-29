import {
  AfterViewInit,
  Component,
  ElementRef,
  OnDestroy,
  effect,
  inject,
  viewChild
} from '@angular/core';
import Phaser from 'phaser';
import { JumperSocketService } from '../jumper-socket.service';
import { RoomSession } from '../../../core/room-session.service';
import { JumperScene, WORLD_WIDTH, CANVAS_HEIGHT } from './jumper-scene';

const PROGRESS_REPORT_INTERVAL_MS = 150;

@Component({
  selector: 'app-phaser-board',
  template: `<div class="phaser-host" #host></div>`,
  styleUrl: './phaser-board.scss'
})
export class PhaserBoard implements AfterViewInit, OnDestroy {
  private readonly socketService = inject(JumperSocketService);
  private readonly session = inject(RoomSession);
  private readonly hostRef = viewChild.required<ElementRef<HTMLDivElement>>('host');

  private game: Phaser.Game | null = null;
  private scene: JumperScene | null = null;
  private latestProgress = 0;
  private progressTimer: ReturnType<typeof setInterval> | null = null;

  constructor() {
    effect(() => {
      const phase = this.socketService.matchPhase();
      this.scene?.setFrozen(phase !== 'climbing');
    });

    effect(() => {
      const modifier = this.socketService.myModifier();
      const phase = this.socketService.matchPhase();
      if (phase === 'climbing') {
        this.scene?.setModifier(modifier);
      }
    });

    effect(() => {
      const players = this.session.lobbyPlayers();
      this.scene?.setPlayerNames(
        Object.fromEntries(players.map((p) => [p.playerId, p.displayName]))
      );
    });

    effect(() => {
      const positions = this.socketService.playerPositions();
      this.scene?.applyPlayerPositions(positions);
    });
  }

  ngAfterViewInit(): void {
    const scene = new JumperScene();
    scene.onProgress = (progress) => {
      this.latestProgress = progress;
    };
    // Already throttled by the scene (only fires on meaningful movement or a
    // facing/animation change), so unlike progress it doesn't need a timer.
    scene.onPosition = (position) => {
      this.socketService.reportPlayerPosition(position);
    };
    // The `effect`s above may have already fired once with `this.scene`
    // still null (they run as soon as the component is constructed, which
    // happens before this lifecycle hook creates the scene) — so sync the
    // scene with the current signal values now, or it starts frozen and
    // never receives the phase it missed.
    scene.setFrozen(this.socketService.matchPhase() !== 'climbing');
    scene.setModifier(this.socketService.myModifier());
    // Must land before Phaser.Game boots the scene below — create() reads the
    // seed once and the tower is generated from there on.
    const seed = this.socketService.platformSeed();
    if (seed !== null) scene.setPlatformSeed(seed);
    scene.setPlayerNames(
      Object.fromEntries(this.session.lobbyPlayers().map((p) => [p.playerId, p.displayName]))
    );
    this.scene = scene;

    this.game = new Phaser.Game({
      type: Phaser.AUTO,
      width: WORLD_WIDTH,
      height: CANVAS_HEIGHT,
      parent: this.hostRef().nativeElement,
      backgroundColor: '#0b1b24',
      pixelArt: true,
      physics: {
        default: 'arcade',
        arcade: { gravity: { x: 0, y: 0 }, debug: false }
      },
      scene
    });

    this.progressTimer = setInterval(() => {
      this.socketService.reportClimbProgress(this.latestProgress);
    }, PROGRESS_REPORT_INTERVAL_MS);
  }

  ngOnDestroy(): void {
    if (this.progressTimer) clearInterval(this.progressTimer);
    this.game?.destroy(true);
    this.game = null;
  }
}
