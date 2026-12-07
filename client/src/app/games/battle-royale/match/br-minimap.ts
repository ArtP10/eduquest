import Phaser from 'phaser';
import { BR_CHEST_STATE, type BrSyncedState } from '@eduquest/shared/games/battle-royale/state';
import { BR_COLORS } from '../assets';
import {
  MINIMAP_MARGIN,
  MINIMAP_SHOW_CHESTS,
  MINIMAP_SHOW_OTHER_PLAYERS,
  MINIMAP_SIZE
} from './minimap-config';
import { circleInsidePanel, circleToMinimap, viewportToMinimap, worldToMinimap, type Circle } from './minimap-math';

/** Above every world object (the highest world depth is the name tag, 8). */
const MINIMAP_DEPTH = 100;
const BORDER = 3;
const MARKER = 4;
const LOCAL_MARKER = 7;
const GRAY = 0x8b8f94;

/** Where the scene says a player is drawn (smoothed position) and its tint. */
export interface MinimapPlayer {
  id: string;
  x: number;
  y: number;
  tint: number;
  alive: boolean;
  connected: boolean;
}

export interface MinimapFrame {
  state: BrSyncedState;
  players: readonly MinimapPlayer[];
  localId: string;
  /** What the main camera sees, world px. */
  view: { x: number; y: number; width: number; height: number };
  /** False while a question is open (it would overlap the panel). */
  visible: boolean;
}

/** Phaser types point lists as `Vector2[]`; plain `{ x, y }` objects are all it reads. */
function polygon(circle: Circle, size: number): Phaser.Math.Vector2[] {
  return circleInsidePanel(circle, size) as unknown as Phaser.Math.Vector2[];
}

/**
 * Fixed-position overlay of the whole map in the bottom-right corner of the
 * canvas (design §7). Drawn on one non-interactive Graphics object with
 * scroll factor 0, so it neither moves with the camera nor takes clicks.
 */
export class BrMinimap {
  private readonly graphics: Phaser.GameObjects.Graphics;
  private enabled = true;

  constructor(
    scene: Phaser.Scene,
    private readonly canvasWidth: number,
    private readonly canvasHeight: number
  ) {
    this.graphics = scene.add.graphics().setScrollFactor(0).setDepth(MINIMAP_DEPTH);
  }

  /** The `M` key: show or hide the whole minimap. */
  toggle(): void {
    this.enabled = !this.enabled;
  }

  get isEnabled(): boolean {
    return this.enabled;
  }

  render(frame: MinimapFrame): void {
    const g = this.graphics;
    g.clear();
    const { state } = frame;
    const mapSize = state.mapSize;
    if (!this.enabled || !frame.visible || !mapSize) return;

    const size = MINIMAP_SIZE;
    const left = this.canvasWidth - MINIMAP_MARGIN - size;
    const top = this.canvasHeight - MINIMAP_MARGIN - size;
    g.setPosition(left, top);

    // Panel: dark base, then the danger tint everywhere, then the safe
    // circle painted back in the base color (so only the outside is tinted).
    g.fillStyle(BR_COLORS.ink, 0.9);
    g.fillRect(0, 0, size, size);

    const zone = state.zone;
    const zoneActive = !!zone && state.phase !== 'lobby' && zone.stage > 0;
    if (zoneActive) {
      g.fillStyle(BR_COLORS.danger, 0.3);
      g.fillRect(0, 0, size, size);
      const safe = circleToMinimap(zone.x, zone.y, zone.radius, mapSize, size);
      if (safe.r > 0) {
        g.fillStyle(BR_COLORS.ink, 0.95);
        g.fillPoints(polygon(safe, size), true, true);
      }
    }

    if (MINIMAP_SHOW_CHESTS) {
      g.fillStyle(BR_COLORS.gold, 0.9);
      state.chests.forEach((chest) => {
        if (chest.state !== BR_CHEST_STATE.closed) return;
        const p = worldToMinimap(chest.x, chest.y, mapSize, size);
        g.fillRect(Math.round(p.x), Math.round(p.y), 1, 1);
      });
    }

    if (zoneActive) {
      const edge = circleToMinimap(zone.x, zone.y, zone.radius, mapSize, size);
      if (edge.r > 0) {
        g.lineStyle(1, BR_COLORS.paper, 0.9);
        g.strokePoints(polygon(edge, size), true, true);
      }
      if (zone.targetRadius < zone.radius) {
        const next = circleToMinimap(zone.x, zone.y, zone.targetRadius, mapSize, size);
        if (next.r > 0) {
          g.lineStyle(1, BR_COLORS.blue, 0.9);
          g.strokePoints(polygon(next, size), true, true);
        }
      }
    }

    let local: MinimapPlayer | undefined;
    for (const player of frame.players) {
      if (player.id === frame.localId) {
        local = player;
        continue;
      }
      if (MINIMAP_SHOW_OTHER_PLAYERS) this.drawOther(player, mapSize, size);
    }

    if (local) {
      // The camera view rectangle, then the bright local marker on top.
      const view = viewportToMinimap({ x: frame.view.x, y: frame.view.y, w: frame.view.width, h: frame.view.height }, mapSize, size);
      g.lineStyle(1, BR_COLORS.paper, 0.8);
      g.strokeRect(Math.round(view.x), Math.round(view.y), Math.max(2, Math.round(view.w)), Math.max(2, Math.round(view.h)));
      const p = worldToMinimap(local.x, local.y, mapSize, size);
      const half = LOCAL_MARKER / 2;
      g.fillStyle(BR_COLORS.ink, 1);
      g.fillRect(Math.round(p.x - half) - 1, Math.round(p.y - half) - 1, LOCAL_MARKER + 2, LOCAL_MARKER + 2);
      g.fillStyle(BR_COLORS.gold, local.alive ? 1 : 0.5);
      g.fillRect(Math.round(p.x - half), Math.round(p.y - half), LOCAL_MARKER, LOCAL_MARKER);
    }

    // Pixel-art border in the UCAB blue, drawn last so markers never cover it.
    g.lineStyle(BORDER, BR_COLORS.blue, 1);
    g.strokeRect(-BORDER / 2, -BORDER / 2, size + BORDER, size + BORDER);
  }

  private drawOther(player: MinimapPlayer, mapSize: number, size: number): void {
    const g = this.graphics;
    const p = worldToMinimap(player.x, player.y, mapSize, size);
    const x = Math.round(p.x - MARKER / 2);
    const y = Math.round(p.y - MARKER / 2);
    if (!player.alive) {
      // Knocked out: hollow gray square.
      g.lineStyle(1, GRAY, 0.8);
      g.strokeRect(x, y, MARKER, MARKER);
      return;
    }
    g.fillStyle(player.tint, player.connected ? 1 : 0.4);
    g.fillRect(x, y, MARKER, MARKER);
  }

  destroy(): void {
    this.graphics.destroy();
  }
}
