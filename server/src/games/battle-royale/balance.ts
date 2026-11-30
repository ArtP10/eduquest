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
  /** Square map side, derived: `baseSpeed × mapCrossingSeconds`. */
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

/** Target walking time between chests (design.md: "one chest roughly every 10 s"). */
const CHEST_WALK_SECONDS = 10;

/**
 * Builds a balance from the two scale constants, so changing the crossing
 * time (or base speed) rescales the map and everything derived from it.
 */
export function createBalance({
  baseSpeed = BASE_SPEED,
  mapCrossingSeconds = MAP_CROSSING_SECONDS
}: { baseSpeed?: number; mapCrossingSeconds?: number } = {}): Balance {
  const mapSize = baseSpeed * mapCrossingSeconds;
  const chestGrid = mapSize / (baseSpeed * CHEST_WALK_SECONDS);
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
    chestCount: Math.round(chestGrid * chestGrid),
    minQuestionSeconds: 3,
    maxQuestionSeconds: 60
  };
}

/** The live tuning of the game. */
export const BALANCE: Readonly<Balance> = Object.freeze(createBalance());
