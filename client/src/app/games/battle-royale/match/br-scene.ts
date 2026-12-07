import Phaser from 'phaser';
import { BR_CHEST_STATE, type BrPlayerView, type BrSyncedState } from '@eduquest/shared/games/battle-royale/state';
import { BR_COLORS, BR_TEXTURE, generateBrTextures, obstacleTexture } from '../assets';
import { nearestOpenableChest, tintsFor } from '../br-view';
import { BrMinimap, type MinimapPlayer } from './br-minimap';
import { INTERPOLATION_DELAY_MS, SnapshotBuffer, smoothToward } from './interpolation';

export const CANVAS_WIDTH = 960;
export const CANVAS_HEIGHT = 600;

/** Re-sends an unchanged movement direction at this interval (cheap keep-alive after reconnects). */
const MOVE_RESEND_MS = 1000;
/** Extra world margin around the camera view inside which chests stay visible (culling). */
const CULL_MARGIN = 120;
/** Visible strip of "outside the map" the camera may show past each edge. */
const CAMERA_EDGE_MARGIN = 240;
/** Segments of the safe-zone circle (chord error < 1 px at a 12,000 px radius). */
const ZONE_SEGMENTS = 360;

const DEPTH = {
  ground: 0,
  outside: 1,
  chest: 2,
  zone: 3,
  obstacle: 4,
  mudball: 5,
  player: 6,
  localPlayer: 7,
  tag: 8
} as const;

/** What the scene needs from the Angular side (implemented by `BrBoard`). */
export interface BrSceneBridge {
  readonly sessionId: string;
  state(): BrSyncedState | undefined;
  onPatch(listener: (state: BrSyncedState) => void): () => void;
  /** True while game input must be ignored (question open, not playing). */
  inputLocked(): boolean;
  sendMove(x: number, y: number): void;
  sendAttack(aimX: number, aimY: number): void;
  openChest(chestId: string): void;
  /** Closest chest in range (null when none), reported only when it changes. */
  nearestChestChanged(chestId: string | null): void;
  /** Name of the player being spectated after a knock-out (null while playing yourself). */
  spectatingChanged(name: string | null): void;
}

interface PlayerSprite {
  body: Phaser.GameObjects.Image;
  hand: Phaser.GameObjects.Image;
  tag: Phaser.GameObjects.Text;
  buffer: SnapshotBuffer;
  tagText: string;
}

interface MudballSprite {
  image: Phaser.GameObjects.Image;
  buffer: SnapshotBuffer;
  /** Client time it left the state; destroyed once the delayed render time passes it. */
  removedAt: number | null;
}

/**
 * Top-down battle royale renderer (design §7). Renders the synced server
 * state only: remote players and mudballs are interpolated between patches,
 * the local player is smoothed toward its server position (no prediction).
 * Inputs go out through the bridge; nothing here writes game state.
 */
export class BrScene extends Phaser.Scene {
  private bridge: BrSceneBridge | null = null;
  private unsubscribe: (() => void) | null = null;

  private ground!: Phaser.GameObjects.TileSprite;
  private zoneGraphics!: Phaser.GameObjects.Graphics;
  private outside: Phaser.GameObjects.Graphics | null = null;
  private obstacleImages: Phaser.GameObjects.Image[] = [];
  /** What the static map was last built from; a change (the match start resizes the map) rebuilds it. */
  private staticKey = '';
  private readonly chests = new Map<string, Phaser.GameObjects.Image>();
  private readonly players = new Map<string, PlayerSprite>();
  private readonly mudballs = new Map<string, MudballSprite>();
  private tints = new Map<string, number>();
  private tintKey = '';

  private keys: Record<'up' | 'down' | 'left' | 'right' | 'w' | 'a' | 's' | 'd' | 'e' | 'm', Phaser.Input.Keyboard.Key> | null = null;
  private minimap: BrMinimap | null = null;
  private lastMove = { x: 0, y: 0, at: 0 };
  private nearestChestId: string | null = null;
  private spectating: string | null = null;
  private localX: number | null = null;
  private localY: number | null = null;

  constructor() {
    super({ key: 'battle-royale' });
  }

  setBridge(bridge: BrSceneBridge): void {
    this.bridge = bridge;
  }

  create(): void {
    generateBrTextures(this);
    this.cameras.main.setBackgroundColor(BR_COLORS.outsideMap);
    this.cameras.main.setRoundPixels(true);

    // One screen-sized repeating tile that scrolls with the camera, instead
    // of a 24,000 px ground layer.
    this.ground = this.add
      .tileSprite(0, 0, CANVAS_WIDTH, CANVAS_HEIGHT, BR_TEXTURE.ground)
      .setOrigin(0, 0)
      .setScrollFactor(0)
      .setDepth(DEPTH.ground);
    this.zoneGraphics = this.add.graphics().setDepth(DEPTH.zone);

    const keyboard = this.input.keyboard;
    if (keyboard) {
      const K = Phaser.Input.Keyboard.KeyCodes;
      this.keys = {
        up: keyboard.addKey(K.UP),
        down: keyboard.addKey(K.DOWN),
        left: keyboard.addKey(K.LEFT),
        right: keyboard.addKey(K.RIGHT),
        w: keyboard.addKey(K.W),
        a: keyboard.addKey(K.A),
        s: keyboard.addKey(K.S),
        d: keyboard.addKey(K.D),
        e: keyboard.addKey(K.E),
        m: keyboard.addKey(K.M)
      };
    }
    this.minimap = new BrMinimap(this, CANVAS_WIDTH, CANVAS_HEIGHT);
    this.input.mouse?.disableContextMenu();
    this.input.on('pointerdown', (pointer: Phaser.Input.Pointer) => {
      if (pointer.leftButtonDown()) this.throwAt(pointer);
    });

    if (this.bridge) this.unsubscribe = this.bridge.onPatch((state) => this.recordPatch(state));
    this.events.once(Phaser.Scenes.Events.SHUTDOWN, () => this.unsubscribe?.());
    this.events.once(Phaser.Scenes.Events.DESTROY, () => this.unsubscribe?.());
  }

  override update(_time: number, delta: number): void {
    const bridge = this.bridge;
    const state = bridge?.state();
    if (!bridge || !state || !state.mapSize) return;

    this.buildStatic(state);
    this.refreshTints(state);
    const renderAt = performance.now() - INTERPOLATION_DELAY_MS;

    const me = state.players.get(bridge.sessionId);
    this.renderPlayers(state, renderAt, delta);
    this.renderMudballs(renderAt);

    const focus = this.cameraFocus(state, me);
    const cam = this.cameras.main;
    if (focus) cam.centerOn(Math.round(focus.x), Math.round(focus.y));
    this.ground.setTilePosition(cam.scrollX, cam.scrollY);

    this.renderChests(state);
    this.renderZone(state);
    this.handleInput(state, me);
    this.renderMinimap(state, bridge);
  }

  /** Feeds the minimap the smoothed positions used for rendering (not the raw synced ones). */
  private renderMinimap(state: BrSyncedState, bridge: BrSceneBridge): void {
    const minimap = this.minimap;
    if (!minimap) return;
    if (this.keys && Phaser.Input.Keyboard.JustDown(this.keys.m)) minimap.toggle();
    const players: MinimapPlayer[] = [];
    state.players.forEach((player, id) => {
      const sprite = this.players.get(id);
      players.push({
        id,
        x: sprite?.body.x ?? player.x,
        y: sprite?.body.y ?? player.y,
        tint: this.tints.get(id) ?? 0xffffff,
        alive: player.alive,
        connected: player.connected
      });
    });
    const view = this.cameras.main.worldView;
    minimap.render({
      state,
      players,
      localId: bridge.sessionId,
      view: { x: view.x, y: view.y, width: view.width, height: view.height },
      // Hidden while a question is open (the panel would overlap it) and outside the match.
      visible: state.phase === 'playing' && !bridge.inputLocked()
    });
  }

  /** Samples every remote position at patch arrival time for interpolation. */
  private recordPatch(state: BrSyncedState): void {
    const now = performance.now();
    state.players.forEach((player, id) => this.playerSprite(id, player).buffer.push(now, player.x, player.y));
    state.projectiles.forEach((projectile, id) => {
      let sprite = this.mudballs.get(id);
      if (!sprite) {
        const image = this.add.image(projectile.x, projectile.y, BR_TEXTURE.mudball).setDepth(DEPTH.mudball);
        sprite = { image, buffer: new SnapshotBuffer(), removedAt: null };
        this.mudballs.set(id, sprite);
      }
      sprite.buffer.push(now, projectile.x, projectile.y);
    });
    for (const [id, sprite] of this.mudballs) {
      if (sprite.removedAt === null && !state.projectiles.get(id)) sprite.removedAt = now;
    }
  }

  /**
   * The obstacles and the map border are static during a match, but the map
   * is resized when the match starts (its size depends on the player count),
   * so they are rebuilt whenever the synced map changes.
   */
  private buildStatic(state: BrSyncedState): void {
    const key = `${state.mapSize}:${state.obstacles.length}:${state.phase === 'lobby'}`;
    if (key === this.staticKey) return;
    this.staticKey = key;
    this.outside?.destroy();
    for (const image of this.obstacleImages) image.destroy();
    this.obstacleImages = [];

    const size = state.mapSize;
    const m = CAMERA_EDGE_MARGIN + CANVAS_WIDTH;
    const outside = this.add.graphics().setDepth(DEPTH.outside);
    outside.fillStyle(BR_COLORS.outsideMap, 1);
    outside.fillRect(-m, -m, size + 2 * m, m);
    outside.fillRect(-m, size, size + 2 * m, m);
    outside.fillRect(-m, 0, m, size);
    outside.fillRect(size, 0, m, size);
    outside.lineStyle(4, BR_COLORS.gold, 1);
    outside.strokeRect(0, 0, size, size);
    this.outside = outside;
    this.cameras.main.setBounds(-CAMERA_EDGE_MARGIN, -CAMERA_EDGE_MARGIN, size + 2 * CAMERA_EDGE_MARGIN, size + 2 * CAMERA_EDGE_MARGIN);
    state.obstacles.forEach((box) => {
      this.obstacleImages.push(
        this.add.image(box.x, box.y, obstacleTexture(box.kind)).setOrigin(0, 0).setDisplaySize(box.w, box.h).setDepth(DEPTH.obstacle)
      );
    });
  }

  private refreshTints(state: BrSyncedState): void {
    const ids: string[] = [];
    state.players.forEach((_p, id) => ids.push(id));
    const key = ids.join('|');
    if (key === this.tintKey) return;
    this.tintKey = key;
    this.tints = tintsFor(ids);
    for (const [id, sprite] of this.players) sprite.body.setTint(this.tints.get(id) ?? 0xffffff);
  }

  private playerSprite(id: string, player: BrPlayerView): PlayerSprite {
    let sprite = this.players.get(id);
    if (sprite) return sprite;
    const isMe = id === this.bridge?.sessionId;
    const body = this.add
      .image(player.x, player.y, BR_TEXTURE.player)
      .setDepth(isMe ? DEPTH.localPlayer : DEPTH.player)
      .setTint(this.tints.get(id) ?? 0xffffff);
    const hand = this.add.image(player.x, player.y, BR_TEXTURE.hand).setDepth(isMe ? DEPTH.localPlayer : DEPTH.player);
    const tag = this.add
      .text(player.x, player.y, player.name, {
        fontFamily: 'VT323, monospace',
        fontSize: '18px',
        color: isMe ? '#ffc526' : '#f4f1e8',
        stroke: '#0b1b24',
        strokeThickness: 4
      })
      .setOrigin(0.5, 1)
      .setDepth(DEPTH.tag);
    sprite = { body, hand, tag, buffer: new SnapshotBuffer(), tagText: player.name };
    this.players.set(id, sprite);
    return sprite;
  }

  private renderPlayers(state: BrSyncedState, renderAt: number, delta: number): void {
    const sessionId = this.bridge?.sessionId;
    const radius = state.playerRadius || 20;
    const pointerAim = this.pointerAim();
    for (const [id, sprite] of this.players) {
      if (state.players.get(id)) continue;
      // Left the room (only possible before the match): drop its sprites.
      sprite.body.destroy();
      sprite.hand.destroy();
      sprite.tag.destroy();
      this.players.delete(id);
    }
    state.players.forEach((player, id) => {
      const sprite = this.playerSprite(id, player);
      let x: number;
      let y: number;
      if (id === sessionId) {
        this.localX = this.localX === null ? player.x : smoothToward(this.localX, player.x, delta);
        this.localY = this.localY === null ? player.y : smoothToward(this.localY, player.y, delta);
        x = this.localX;
        y = this.localY;
      } else {
        const sampled = sprite.buffer.sample(renderAt);
        x = sampled?.x ?? player.x;
        y = sampled?.y ?? player.y;
      }
      const aim = id === sessionId && pointerAim && player.alive ? pointerAim : player.aim;
      sprite.body.setPosition(x, y);
      sprite.hand.setPosition(x + Math.cos(aim) * (radius + 4), y + Math.sin(aim) * (radius + 4));
      sprite.hand.setVisible(player.alive);

      const alpha = !player.alive ? 0.3 : player.connected ? 1 : 0.55;
      sprite.body.setAlpha(alpha);
      sprite.tag.setAlpha(player.alive ? 1 : 0.5);
      const tagText = player.answering ? `${player.name} ?` : player.name;
      if (tagText !== sprite.tagText) {
        sprite.tag.setText(tagText);
        sprite.tagText = tagText;
      }
      sprite.tag.setPosition(Math.round(x), Math.round(y - radius - 6));
    });
  }

  private renderMudballs(renderAt: number): void {
    for (const [id, sprite] of this.mudballs) {
      if (sprite.removedAt !== null && renderAt >= sprite.removedAt) {
        sprite.image.destroy();
        this.mudballs.delete(id);
        continue;
      }
      const sampled = sprite.buffer.sample(renderAt);
      if (sampled) sprite.image.setPosition(sampled.x, sampled.y);
    }
  }

  /** Chest sprites are created once, then only toggled (culled) and retextured. */
  private renderChests(state: BrSyncedState): void {
    const view = this.cameras.main.worldView;
    const left = view.x - CULL_MARGIN;
    const right = view.right + CULL_MARGIN;
    const top = view.y - CULL_MARGIN;
    const bottom = view.bottom + CULL_MARGIN;
    state.chests.forEach((chest, id) => {
      let image = this.chests.get(id);
      const visible = chest.x >= left && chest.x <= right && chest.y >= top && chest.y <= bottom;
      if (!image) {
        if (!visible) return; // created lazily the first time it comes into view
        image = this.add.image(chest.x, chest.y, BR_TEXTURE.chestClosed).setDepth(DEPTH.chest);
        this.chests.set(id, image);
      }
      image.setVisible(visible);
      if (!visible) return;
      const texture =
        chest.state === BR_CHEST_STATE.opened
          ? BR_TEXTURE.chestOpened
          : chest.state === BR_CHEST_STATE.locked
            ? BR_TEXTURE.chestLocked
            : BR_TEXTURE.chestClosed;
      if (image.texture.key !== texture) image.setTexture(texture);
      image.setAlpha(chest.state === BR_CHEST_STATE.opened ? 0.6 : 1);
    });
  }

  /**
   * Danger outside the safe circle: a ring of quads from the zone edge out
   * past the farthest visible corner, plus the edge line and the next
   * circle. Redrawn every frame (the zone moves while shrinking).
   */
  private renderZone(state: BrSyncedState): void {
    const g = this.zoneGraphics;
    g.clear();
    const zone = state.zone;
    if (!zone || state.phase === 'lobby' || zone.stage === 0) return;
    const view = this.cameras.main.worldView;
    const cx = zone.x;
    const cy = zone.y;
    const r = Math.max(0, zone.radius);
    const corners = [
      [view.x, view.y],
      [view.right, view.y],
      [view.x, view.bottom],
      [view.right, view.bottom]
    ];
    const far = Math.max(...corners.map(([x, y]) => Math.hypot(x - cx, y - cy)));
    if (far > r) {
      const outer = far + 64;
      g.fillStyle(BR_COLORS.danger, 0.28);
      for (let i = 0; i < ZONE_SEGMENTS; i++) {
        const a0 = (i / ZONE_SEGMENTS) * Math.PI * 2;
        const a1 = ((i + 1) / ZONE_SEGMENTS) * Math.PI * 2;
        const c0 = Math.cos(a0);
        const s0 = Math.sin(a0);
        const c1 = Math.cos(a1);
        const s1 = Math.sin(a1);
        const ix0 = cx + c0 * r;
        const iy0 = cy + s0 * r;
        const ix1 = cx + c1 * r;
        const iy1 = cy + s1 * r;
        const ox0 = cx + c0 * outer;
        const oy0 = cy + s0 * outer;
        const ox1 = cx + c1 * outer;
        const oy1 = cy + s1 * outer;
        g.fillTriangle(ix0, iy0, ox0, oy0, ox1, oy1);
        g.fillTriangle(ix0, iy0, ox1, oy1, ix1, iy1);
      }
    }
    if (r > 0) this.strokeZoneCircle(cx, cy, r, 4, BR_COLORS.paper, 0.9);
    if (zone.targetRadius < r) this.strokeZoneCircle(cx, cy, zone.targetRadius, 2, BR_COLORS.blue, 0.8);
  }

  /** Same polygon as the danger ring, so the edge line matches it at any radius. */
  private strokeZoneCircle(cx: number, cy: number, r: number, width: number, color: number, alpha: number): void {
    const g = this.zoneGraphics;
    g.lineStyle(width, color, alpha);
    g.beginPath();
    g.moveTo(cx + r, cy);
    for (let i = 1; i <= ZONE_SEGMENTS; i++) {
      const a = (i / ZONE_SEGMENTS) * Math.PI * 2;
      g.lineTo(cx + Math.cos(a) * r, cy + Math.sin(a) * r);
    }
    g.strokePath();
  }

  /** The local player while alive; afterwards the first player still in the match (spectating). */
  private cameraFocus(state: BrSyncedState, me: BrPlayerView | undefined): { x: number; y: number } | null {
    const bridge = this.bridge!;
    if (me && (me.alive || state.phase === 'lobby')) {
      this.setSpectating(null);
      const local = this.players.get(bridge.sessionId);
      return local ? { x: local.body.x, y: local.body.y } : { x: me.x, y: me.y };
    }
    let target: { id: string; player: BrPlayerView } | null = null;
    state.players.forEach((player, id) => {
      if (player.alive && (!target || id < target.id)) target = { id, player };
    });
    const found = target as { id: string; player: BrPlayerView } | null;
    if (!found) return me ? { x: me.x, y: me.y } : null;
    this.setSpectating(found.player.name);
    const sprite = this.players.get(found.id);
    return sprite ? { x: sprite.body.x, y: sprite.body.y } : { x: found.player.x, y: found.player.y };
  }

  private setSpectating(name: string | null): void {
    if (name === this.spectating) return;
    this.spectating = name;
    this.bridge?.spectatingChanged(name);
  }

  private handleInput(state: BrSyncedState, me: BrPlayerView | undefined): void {
    const bridge = this.bridge!;
    const canAct = state.phase === 'playing' && !!me?.alive && !bridge.inputLocked();
    const keys = this.keys;
    let dx = 0;
    let dy = 0;
    if (canAct && keys) {
      if (keys.left.isDown || keys.a.isDown) dx -= 1;
      if (keys.right.isDown || keys.d.isDown) dx += 1;
      if (keys.up.isDown || keys.w.isDown) dy -= 1;
      if (keys.down.isDown || keys.s.isDown) dy += 1;
    }
    const now = performance.now();
    const changed = dx !== this.lastMove.x || dy !== this.lastMove.y;
    const keepAlive = canAct && (dx !== 0 || dy !== 0) && now - this.lastMove.at > MOVE_RESEND_MS;
    if ((changed && (canAct || state.phase === 'playing')) || keepAlive) {
      bridge.sendMove(dx, dy);
      this.lastMove = { x: dx, y: dy, at: now };
    }

    const nearest = canAct && me ? nearestOpenableChest(state, me.x, me.y) : undefined;
    const nearestId = nearest?.id ?? null;
    if (nearestId !== this.nearestChestId) {
      this.nearestChestId = nearestId;
      bridge.nearestChestChanged(nearestId);
    }
    if (canAct && keys && nearestId && Phaser.Input.Keyboard.JustDown(keys.e)) {
      // Stop first: the server ignores movement while answering, so a held
      // direction would otherwise resume the moment the question closes.
      bridge.sendMove(0, 0);
      this.lastMove = { x: 0, y: 0, at: now };
      bridge.openChest(nearestId);
    }
  }

  /** Aim angle from the local player to the mouse, or null without a pointer. */
  private pointerAim(): number | null {
    const pointer = this.input.activePointer;
    if (!pointer || this.localX === null || this.localY === null) return null;
    const world = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
    const dx = world.x - this.localX;
    const dy = world.y - this.localY;
    return dx === 0 && dy === 0 ? null : Math.atan2(dy, dx);
  }

  private throwAt(pointer: Phaser.Input.Pointer): void {
    const bridge = this.bridge;
    const state = bridge?.state();
    if (!bridge || !state || state.phase !== 'playing' || bridge.inputLocked()) return;
    const me = state.players.get(bridge.sessionId);
    if (!me?.alive || this.localX === null || this.localY === null) return;
    const world = this.cameras.main.getWorldPoint(pointer.x, pointer.y);
    const aimX = world.x - this.localX;
    const aimY = world.y - this.localY;
    if (aimX === 0 && aimY === 0) return;
    bridge.sendAttack(aimX, aimY);
  }
}
