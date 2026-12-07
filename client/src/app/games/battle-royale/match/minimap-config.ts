/**
 * Minimap switches and sizes. Kept apart from the drawing code so a release
 * can change them without touching it.
 */

/**
 * TESTING AID: draw the other players on the minimap. It reveals where every
 * rival is, which would change the game, so it may be turned off or gated
 * before release. When false the minimap still shows the zone and yourself.
 */
export const MINIMAP_SHOW_OTHER_PLAYERS = true;

/** Draw closed chests as tiny dots (off by default: clutters the panel at 30+ chests). */
export const MINIMAP_SHOW_CHESTS = false;

/** Panel side in canvas px. */
export const MINIMAP_SIZE = 200;

/** Gap between the panel and the canvas edges, px. */
export const MINIMAP_MARGIN = 10;
