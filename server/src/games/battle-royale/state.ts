import { schema, t, type SchemaType } from '@colyseus/schema';
import type { BR_CHEST_STATE as SharedChestState, BrSyncedState } from '@eduquest/shared/games/battle-royale/state';

// Uses the decorator-free `schema()` builder on purpose: the `@type()`
// decorators need `experimentalDecorators` + `useDefineForClassFields: false`,
// which the server tsconfig (ES2022 target, define semantics) doesn't use.
//
// This is the synced VIEW of the match. The simulation (sim/) works on plain
// objects and the room copies them in after each tick, rounding to the
// compact wire types below. Clients never write any of it. Positions are
// whole px as uint16 (the map is 24,000 px, well under 65,535); match times
// are ms since the match started.

export const Player = schema(
  {
    /** Colyseus session id (also the key in `players`). */
    id: t.string(),
    name: t.string(),
    x: t.uint16(),
    y: t.uint16(),
    /** Aim direction, radians (8-bit, ~1.4° steps). */
    aim: t.angle({ bits: 8 }),
    health: t.uint8(),
    ammo: t.uint8(),
    /** Match time until which the speed boost lasts; boosted while `timeMs < boostUntil`. */
    boostUntil: t.uint32(),
    /** False once knocked out of the match. */
    alive: t.boolean().default(true),
    /** False while disconnected (within the reconnection grace period). */
    connected: t.boolean().default(true),
    /**
     * True while answering a chest question (can't move or attack, can be
     * hit). Only the flag is synced: the question and its answer travel in
     * private messages to this player, never in the state.
     */
    answering: t.boolean(),
    kills: t.uint8(),
    /**
     * 0 while still in the match; 1 = winner or shared first place in a draw.
     * Players knocked out on the same tick share a placement.
     */
    placement: t.uint8()
  },
  'BrPlayer'
);
export type Player = SchemaType<typeof Player>;

export const Projectile = schema(
  {
    ownerId: t.string(),
    x: t.uint16(),
    y: t.uint16(),
    /** Velocity, px/s (constant; lets clients extrapolate between patches). */
    vx: t.int16(),
    vy: t.int16()
  },
  'BrProjectile'
);
export type Projectile = SchemaType<typeof Projectile>;

export const ZoneState = schema(
  {
    x: t.uint16(),
    y: t.uint16(),
    radius: t.uint16(),
    /** Radius the current stage shrinks to. */
    targetRadius: t.uint16(),
    /** 1-based stage number; 0 before the match starts. */
    stage: t.uint8(),
    shrinking: t.boolean(),
    /** Match time at which the current wait/shrink ends; 0 once the zone is final. */
    phaseEndsAt: t.uint32(),
    damagePerSecond: t.uint8()
  },
  'BrZone'
);
export type ZoneState = SchemaType<typeof ZoneState>;

/** `BrChest.state` values (uint8 on the wire). */
export const CHEST_STATE: typeof SharedChestState = { closed: 0, locked: 1, opened: 2 };
export type ChestStateCode = (typeof CHEST_STATE)[keyof typeof CHEST_STATE];

/**
 * A chest on the map. Position and id never change after the match starts,
 * so after the first full sync only `state` produces patches. Who holds a
 * locked chest is not synced (players see `answering` on the player).
 */
export const Chest = schema(
  {
    /** Key in `chests` (e.g. `c12`); what `openChest` sends. */
    id: t.string(),
    x: t.uint16(),
    y: t.uint16(),
    /** See `CHEST_STATE`: 0 closed, 1 locked (someone is answering), 2 opened. */
    state: t.uint8()
  },
  'BrChest'
);
export type Chest = SchemaType<typeof Chest>;

/**
 * A solid, axis-aligned obstacle of the map (top-left corner + size, px), so
 * clients can draw what blocks movement and mudballs. Static: filled once at
 * room creation, never patched afterwards.
 */
export const Obstacle = schema(
  {
    x: t.uint16(),
    y: t.uint16(),
    w: t.uint16(),
    h: t.uint16(),
    /** `ObstacleKind` of the arena (`bush`, `tree`, `rock`): only picks the art. */
    kind: t.string()
  },
  'BrObstacle'
);
export type Obstacle = SchemaType<typeof Obstacle>;

export type BattleRoyalePhase = 'lobby' | 'playing' | 'ended';

export const BattleRoyaleState = schema(
  {
    /** Platform room code (human-facing), set on create. */
    code: t.string(),
    /** Platform invite link for `code`, set on create (shown in the waiting room). */
    inviteLink: t.string(),
    phase: t.string<BattleRoyalePhase>().default('lobby'),
    /** Session id of the host (the creator, or the next player if they leave the lobby). */
    hostId: t.string(),
    quizId: t.string(),
    quizTitle: t.string(),
    /** Square map side, px. */
    mapSize: t.uint16(),
    minPlayers: t.uint8(),
    maxPlayers: t.uint8(),
    // Balance values the client needs to draw and hint (set on create, never
    // patched), so it never hard-codes the server's tuning.
    /** Player collider radius, px. */
    playerRadius: t.uint8(),
    /** Mudball collider radius, px. */
    mudballRadius: t.uint8(),
    /** Max distance from a chest's center at which `openChest` is accepted, px. */
    chestRange: t.uint16(),
    maxHealth: t.uint8(),
    maxAmmo: t.uint8(),
    /** Connected players (lobby) / players in the match (playing, ended). */
    playerCount: t.uint8(),
    aliveCount: t.uint8(),
    /** Match time, ms since start. */
    timeMs: t.uint32(),
    /** Session id of the winner; empty when the match ended with nobody left (a draw). */
    winnerId: t.string(),
    players: t.map(Player),
    projectiles: t.map(Projectile),
    /** Filled when the match starts (every chest closed). */
    chests: t.map(Chest),
    /** The arena's static obstacles, filled once at room creation (~32 entries). */
    obstacles: t.array(Obstacle),
    zone: t.ref(ZoneState)
  },
  'BattleRoyaleState'
);
export type BattleRoyaleState = SchemaType<typeof BattleRoyaleState>;

/**
 * Compile-time check that the schema still matches the client's view of it
 * (`@eduquest/shared/games/battle-royale/state`): a renamed or retyped synced
 * field fails the server build here instead of silently breaking the client.
 */
export function asSyncedStateView(state: BattleRoyaleState): BrSyncedState {
  return state;
}
