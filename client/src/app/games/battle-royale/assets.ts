import type Phaser from 'phaser';

/**
 * Asset manifest of the battle royale (design §9). Every in-canvas asset is a
 * graphics-generated placeholder drawn on a small pixel grid and scaled by an
 * integer factor, so swapping in real art later (e.g. the Kenney tiles of
 * task 6.9) only means loading images under the same keys.
 *
 * Grid legend: '.' = transparent, any other char = a color from `PALETTE`.
 */

/** Integer upscale applied to every grid pixel (pixel-art look, no filtering). */
export const PIXEL_SCALE = 4;

// UCAB palette (docs/design-system.md) plus a few in-world colors; Phaser
// can't read CSS custom properties, so the hex values are repeated here.
export const BR_COLORS = {
  ink: 0x0b1b24,
  ink2: 0x142430,
  ink3: 0x1e3444,
  paper: 0xf4f1e8,
  gold: 0xffc526,
  blue: 0x40b4e5,
  green: 0x047732,
  danger: 0xe5484d,
  grass: 0x3f7d3a,
  grassDark: 0x356b31,
  grassLight: 0x4a8c43,
  mud: 0x7a4b26,
  mudLight: 0x9a6534,
  wood: 0x8a5a2b,
  woodDark: 0x5c3a1a,
  leaf: 0x2e6b2a,
  leafLight: 0x3f8a37,
  bark: 0x5c3a1a,
  stone: 0x8b8f94,
  stoneDark: 0x5f6368,
  outsideMap: 0x0b1b24
} as const;

const PALETTE: Record<string, number> = {
  K: BR_COLORS.ink,
  W: 0xffffff,
  P: BR_COLORS.paper,
  G: BR_COLORS.gold,
  B: BR_COLORS.blue,
  M: BR_COLORS.mud,
  m: BR_COLORS.mudLight,
  O: BR_COLORS.wood,
  o: BR_COLORS.woodDark,
  L: BR_COLORS.leaf,
  l: BR_COLORS.leafLight,
  T: BR_COLORS.bark,
  S: BR_COLORS.stone,
  s: BR_COLORS.stoneDark,
  g: BR_COLORS.grass,
  d: BR_COLORS.grassDark,
  h: BR_COLORS.grassLight
};

/** Texture keys used by the scene. */
export const BR_TEXTURE = {
  /** White body with a dark outline: tinted per player (task 6.8). */
  player: 'br-player',
  /** Small hand/aim marker drawn in front of the player. */
  hand: 'br-hand',
  mudball: 'br-mudball',
  chestClosed: 'br-chest-closed',
  chestLocked: 'br-chest-locked',
  chestOpened: 'br-chest-opened',
  ground: 'br-ground',
  bush: 'br-bush',
  tree: 'br-tree',
  rock: 'br-rock'
} as const;

export type BrTextureKey = (typeof BR_TEXTURE)[keyof typeof BR_TEXTURE];

/** 10x10 grid x4 = 40 px, the server's player diameter (radius 20). */
const PLAYER_GRID = [
  '..KKKKKK..',
  '.KWWWWWWK.',
  'KWWWWWWWWK',
  'KWWKWWKWWK',
  'KWWKWWKWWK',
  'KWWWWWWWWK',
  'KWWWWWWWWK',
  'KWWWWWWWWK',
  '.KWWWWWWK.',
  '..KKKKKK..'
];

const HAND_GRID = ['.KK.', 'KWWK', 'KWWK', '.KK.'];

/** 3x3 x4 = 12 px, the server's mudball diameter (radius 6). */
const MUDBALL_GRID = ['.M.', 'MmM', '.M.'];

const CHEST_CLOSED_GRID = [
  '.KKKKKKKK.',
  'KOOOOOOOOK',
  'KOOOOOOOOK',
  'KGGGGGGGGK',
  'KOOOGGOOOK',
  'KOOOGGOOOK',
  'KooooooooK',
  '.KKKKKKKK.'
];

/** Someone is answering this chest's question. */
const CHEST_LOCKED_GRID = [
  '.KKKKKKKK.',
  'KBBBBBBBBK',
  'KBOOOOOOBK',
  'KBGGGGGGBK',
  'KBOOKKOOBK',
  'KBOOKKOOBK',
  'KBBBBBBBBK',
  '.KKKKKKKK.'
];

const CHEST_OPENED_GRID = [
  '..........',
  '.KKKKKKKK.',
  'KooooooooK',
  'KKKKKKKKKK',
  'KOOOOOOOOK',
  'KOOOOOOOOK',
  'KooooooooK',
  '.KKKKKKKK.'
];

/** 16x16 x4 = 64 px repeating grass tile. */
const GROUND_GRID = [
  'gggggggggggggggg',
  'ggggghgggggggggg',
  'gggggggggggdgggg',
  'gggggggggggggggg',
  'ggdggggggggggggg',
  'gggggggghggggggg',
  'gggggggggggggggg',
  'gggggggggggggdgg',
  'gggghggggggggggg',
  'gggggggggggggggg',
  'gggggggggdgggggg',
  'gggggggggggggggg',
  'ghgggggggggggghg',
  'gggggggggggggggg',
  'ggggggdggggggggg',
  'gggggggggggggggg'
];

// Obstacle art is drawn at 1/4 of the server's default footprint
// (map/arena.ts OBSTACLE_SIZE: bush 160, tree 240, rock 320x220), so at the
// default sizes the scale stays an integer.
const BUSH_GRID = [
  '...KKKKKK...',
  '..KllllllK..',
  '.KlLLlllLlK.',
  'KlLLLLlLLLlK',
  'KlLLlLLLLLlK',
  'KLLLLLLlLLLK',
  'KLlLLLLLLLLK',
  'KLLLLlLLLlLK',
  'KLLLLLLLLLLK',
  '.KLLLLLLLLK.',
  '..KLLLLLLK..',
  '...KKKKKK...'
];

function treeGrid(): string[] {
  const size = 15;
  const rows: string[] = [];
  const c = (size - 1) / 2;
  for (let y = 0; y < size; y++) {
    let row = '';
    for (let x = 0; x < size; x++) {
      const d = Math.hypot(x - c, y - c);
      if (d <= 1.6) row += 'T';
      else if (d <= c - 0.6) row += (x * 3 + y * 5) % 7 === 0 ? 'l' : 'L';
      else if (d <= c + 0.4) row += 'K';
      else row += '.';
    }
    rows.push(row);
  }
  return rows;
}

function rockGrid(): string[] {
  const w = 20;
  const h = 14;
  const rows: string[] = [];
  for (let y = 0; y < h; y++) {
    let row = '';
    for (let x = 0; x < w; x++) {
      const corner = (x < 2 || x > w - 3) && (y < 2 || y > h - 3);
      const edge = x === 0 || y === 0 || x === w - 1 || y === h - 1;
      if (corner && (x === 0 || x === w - 1 || y === 0 || y === h - 1)) row += '.';
      else if (edge || (corner && (x === 1 || x === w - 2) && (y === 1 || y === h - 2))) row += 'K';
      else row += y > h * 0.6 || (x + y * 2) % 9 === 0 ? 's' : 'S';
    }
    rows.push(row);
  }
  return rows;
}

const GRIDS: Record<BrTextureKey, string[]> = {
  [BR_TEXTURE.player]: PLAYER_GRID,
  [BR_TEXTURE.hand]: HAND_GRID,
  [BR_TEXTURE.mudball]: MUDBALL_GRID,
  [BR_TEXTURE.chestClosed]: CHEST_CLOSED_GRID,
  [BR_TEXTURE.chestLocked]: CHEST_LOCKED_GRID,
  [BR_TEXTURE.chestOpened]: CHEST_OPENED_GRID,
  [BR_TEXTURE.ground]: GROUND_GRID,
  [BR_TEXTURE.bush]: BUSH_GRID,
  [BR_TEXTURE.tree]: treeGrid(),
  [BR_TEXTURE.rock]: rockGrid()
};

/** Obstacle `kind` (synced from the server) to its texture; unknown kinds draw as rocks. */
export function obstacleTexture(kind: string): BrTextureKey {
  if (kind === 'bush') return BR_TEXTURE.bush;
  if (kind === 'tree') return BR_TEXTURE.tree;
  return BR_TEXTURE.rock;
}

/** Generates every placeholder texture once per game (no-op for keys that already exist). */
export function generateBrTextures(scene: Phaser.Scene): void {
  for (const [key, grid] of Object.entries(GRIDS)) {
    if (scene.textures.exists(key)) continue;
    const graphics = scene.add.graphics();
    grid.forEach((row, y) => {
      [...row].forEach((char, x) => {
        const color = PALETTE[char];
        if (color === undefined) return;
        graphics.fillStyle(color, 1);
        graphics.fillRect(x * PIXEL_SCALE, y * PIXEL_SCALE, PIXEL_SCALE, PIXEL_SCALE);
      });
    });
    graphics.generateTexture(key, grid[0].length * PIXEL_SCALE, grid.length * PIXEL_SCALE);
    graphics.destroy();
  }
}
