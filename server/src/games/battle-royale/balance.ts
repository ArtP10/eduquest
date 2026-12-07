/**
 * Every tunable number of the battle royale, in one place (design.md §3,
 * "Starting numbers"). Playtests change values here only; the simulation
 * reads them through a `Balance` object so tests can pass their own.
 *
 * Units: distances in px, speeds in px/s, durations in ms unless the name
 * says `Seconds`, health in HP (1 heart = 20 HP).
 */

export interface ZoneStage {
  /** Time the circle holds its current size before this stage's shrink starts. */
  waitSeconds: number;
  /** Duration of the shrink toward `endRadiusFraction`. */
  shrinkSeconds: number;
  /** Radius at the end of this stage, as a fraction of the starting radius. */
  endRadiusFraction: number;
  /** HP lost per second while outside the circle during this stage. */
  damagePerSecond: number;
}

export interface LootWeights {
  ammo: number;
  health: number;
  speed: number;
}

export interface Balance {
  // Health and combat
  maxHealth: number;
  heartHp: number;
  mudballDamage: number;
  throwCooldownMs: number;
  mudballSpeed: number;
  mudballRange: number;
  mudballRadius: number;
  startAmmo: number;
  maxAmmo: number;

  // Loot amounts (applied by the loot flow in phase 4)
  ammoLoot: number;
  healthLoot: number;
  speedBoostMultiplier: number;
  speedBoostMs: number;
  lootWeights: LootWeights;

  // Movement and map
  baseSpeed: number;
  playerRadius: number;
  mapCrossingSeconds: number;
  /**
   * Square map side, derived: `baseSpeed × mapCrossingSeconds`. This is the
   * side for a full lobby; `balanceForPlayers` shrinks it for smaller matches.
   */
  mapSize: number;

  // Simulation
  tickRate: number;

  // Safe zone
  zoneDamageIntervalMs: number;
  zoneStages: ZoneStage[];

  // Room
  minPlayers: number;
  maxPlayers: number;
  reconnectGraceSeconds: number;
  displayNameMaxLength: number;

  // Chests (positions only for now; the chest flow comes in phase 4)
  chestInteractionRange: number;
  chestMinSpacing: number;
  chestCount: number;
  /** Bounds of a chest question's time limit (the quiz's own `seconds` is clamped to them). */
  minQuestionSeconds: number;
  maxQuestionSeconds: number;
}

/** Base movement speed, px/s. */
export const BASE_SPEED = 200;

/** Time to run edge to edge at base speed. The map size derives from it. */
export const MAP_CROSSING_SECONDS = 120;

/** Square map side in px: 200 × 120 = 24,000. */
export const MAP_SIZE = BASE_SPEED * MAP_CROSSING_SECONDS;

/** Target walking time between chests (design.md: "one chest roughly every 4-5 s"). */
const CHEST_WALK_SECONDS = 4.5;

/**
 * Upper bound of the chest count, so the synced state stays small even with a
 * huge testing map (the default 30-player map has ~710).
 */
export const MAX_CHEST_COUNT = 800;

/** Chests that fit a map of this side at one per `CHEST_WALK_SECONDS` of walking. */
function chestCountFor(mapSize: number, baseSpeed: number): number {
  const grid = mapSize / (baseSpeed * CHEST_WALK_SECONDS);
  return Math.min(MAX_CHEST_COUNT, Math.round(grid * grid));
}

/** Smallest per-match map side (the obstacle layout needs room: its pieces are absolute-size). */
export const MIN_MAP_SIZE = 6000;

/**
 * Builds a balance from the two scale constants, so changing the crossing
 * time (or base speed) rescales the map and everything derived from it.
 */
export function createBalance({
  baseSpeed = BASE_SPEED,
  mapCrossingSeconds = MAP_CROSSING_SECONDS
}: { baseSpeed?: number; mapCrossingSeconds?: number } = {}): Balance {
  const mapSize = baseSpeed * mapCrossingSeconds;
  return {
    maxHealth: 100,
    heartHp: 20,
    mudballDamage: 20,
    throwCooldownMs: 500,
    mudballSpeed: 600,
    mudballRange: 450,
    mudballRadius: 6,
    startAmmo: 8,
    maxAmmo: 20,

    ammoLoot: 6,
    healthLoot: 40,
    speedBoostMultiplier: 1.4,
    speedBoostMs: 8000,
    lootWeights: { ammo: 45, health: 35, speed: 20 },

    baseSpeed,
    playerRadius: 20,
    mapCrossingSeconds,
    mapSize,

    tickRate: 20,

    zoneDamageIntervalMs: 1000,
    // Total ≈ 5.5 min at the default map. Stage 1 gives a player in a corner
    // (~0.71 × mapSize from the center) enough time to walk inside.
    zoneStages: [
      { waitSeconds: 60, shrinkSeconds: 60, endRadiusFraction: 0.6, damagePerSecond: 10 },
      { waitSeconds: 45, shrinkSeconds: 45, endRadiusFraction: 0.35, damagePerSecond: 15 },
      { waitSeconds: 30, shrinkSeconds: 30, endRadiusFraction: 0.15, damagePerSecond: 20 },
      // Closes completely, so every match ends.
      { waitSeconds: 20, shrinkSeconds: 20, endRadiusFraction: 0, damagePerSecond: 30 }
    ],

    minPlayers: 2,
    maxPlayers: 30,
    reconnectGraceSeconds: 10,
    displayNameMaxLength: 24,

    chestInteractionRange: 80,
    chestMinSpacing: Math.round(baseSpeed * CHEST_WALK_SECONDS * 0.7),
    chestCount: chestCountFor(mapSize, baseSpeed),
    minQuestionSeconds: 3,
    maxQuestionSeconds: 60
  };
}

/**
 * Map side for a match with `playerCount` players. A `Balance`'s own `mapSize`
 * is the side for a full lobby (`maxPlayers`, 24,000 px by default); fewer
 * players get a smaller map whose area is proportional to the player count
 * (`side = full × √(players / maxPlayers)`), so the density of players stays
 * roughly constant. Never below `MIN_MAP_SIZE` (the obstacle layout needs
 * room) and never above the full size, so `BR_MAP_CROSSING_SECONDS` still
 * caps the map. Rounded to 100 px.
 */
export function mapSizeForPlayers(playerCount: number, fullMapSize: number, maxPlayers: number): number {
  const share = Math.min(1, Math.max(0, playerCount / maxPlayers));
  const floor = Math.min(MIN_MAP_SIZE, fullMapSize);
  const scaled = Math.max(floor, fullMapSize * Math.sqrt(share));
  return Math.min(fullMapSize, Math.round(scaled / 100) * 100);
}

/**
 * The balance of one match: `balance` with every map-derived value (map side,
 * crossing time, chest count) recomputed for the number of players that
 * actually start. Everything else is untouched.
 */
export function balanceForPlayers(balance: Balance, playerCount: number): Balance {
  const mapSize = mapSizeForPlayers(playerCount, balance.mapSize, balance.maxPlayers);
  if (mapSize === balance.mapSize) return balance;
  return {
    ...balance,
    mapSize,
    mapCrossingSeconds: mapSize / balance.baseSpeed,
    chestCount: chestCountFor(mapSize, balance.baseSpeed)
  };
}

/**
 * Bounds of the `BR_MAP_CROSSING_SECONDS` testing knob. Below the minimum the
 * 32 spawn points would start within mudball range of each other (the arena
 * spawn rings are fractions of the map side). The maximum keeps the map side
 * (300 × 200 = 60,000 px) below 65,535: map size and every position are synced
 * as uint16, so a larger map would be silently clamped on clients.
 */
export const MIN_MAP_CROSSING_SECONDS = 25;
export const MAX_MAP_CROSSING_SECONDS = 300;

/**
 * Reads the optional `BR_MAP_CROSSING_SECONDS` env value (a dev/testing aid to
 * shrink the map without code edits). Unset, empty or invalid values give the
 * default; valid ones are clamped to the supported range.
 */
export function mapCrossingSecondsFromEnv(raw: string | undefined): number {
  if (raw === undefined || raw.trim() === '') return MAP_CROSSING_SECONDS;
  const value = Number(raw);
  if (!Number.isFinite(value) || value <= 0) return MAP_CROSSING_SECONDS;
  return Math.min(MAX_MAP_CROSSING_SECONDS, Math.max(MIN_MAP_CROSSING_SECONDS, value));
}

/** The live tuning of the game. */
export const BALANCE: Readonly<Balance> = Object.freeze(
  createBalance({ mapCrossingSeconds: mapCrossingSecondsFromEnv(process.env['BR_MAP_CROSSING_SECONDS']) })
);
