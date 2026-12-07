// Read-only VIEW of the battle royale's synced room state, as the client sees
// it after @colyseus/schema decodes a patch. The schema classes themselves
// stay server-side (server/src/games/battle-royale/state.ts); the server
// checks at compile time that its schema satisfies this interface, so a
// renamed or retyped field breaks the server build instead of silently
// breaking the client.
//
// Types only, plus the `BR_CHEST_STATE` codes (the server keeps its own copy
// so it never loads a `.ts` file from this package at runtime).

/** The subset of a decoded `MapSchema` the client reads. */
export interface BrSyncedMap<T> {
  readonly size: number;
  get(key: string): T | undefined;
  forEach(callback: (value: T, key: string) => void): void;
}

/** The subset of a decoded `ArraySchema` the client reads. */
export interface BrSyncedArray<T> {
  readonly length: number;
  forEach(callback: (value: T, index: number) => void): void;
}

export type BrPhase = 'lobby' | 'playing' | 'ended';

export interface BrPlayerView {
  readonly id: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  /** Aim direction, radians. */
  readonly aim: number;
  /** HP, 0..`maxHealth` (1 heart = 20 HP). */
  readonly health: number;
  readonly ammo: number;
  /** Match time until which the speed boost lasts; boosted while `timeMs < boostUntil`. */
  readonly boostUntil: number;
  readonly alive: boolean;
  readonly connected: boolean;
  /** True while this player has an open chest question. */
  readonly answering: boolean;
  readonly kills: number;
  /** 0 while still in the match; 1 = winner (or shared first place in a draw). */
  readonly placement: number;
}

export interface BrProjectileView {
  readonly ownerId: string;
  readonly x: number;
  readonly y: number;
  /** Velocity, px/s. */
  readonly vx: number;
  readonly vy: number;
}

/** `BrChestView.state` values. */
export const BR_CHEST_STATE = { closed: 0, locked: 1, opened: 2 } as const;

export interface BrChestView {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  /** 0 closed, 1 locked (someone is answering), 2 opened. */
  readonly state: number;
}

/** Axis-aligned solid obstacle: top-left corner and size, px. */
export interface BrObstacleView {
  readonly x: number;
  readonly y: number;
  readonly w: number;
  readonly h: number;
  /** `bush` | `tree` | `rock` (only picks the art). */
  readonly kind: string;
}

export interface BrZoneView {
  readonly x: number;
  readonly y: number;
  readonly radius: number;
  readonly targetRadius: number;
  /** 1-based stage; 0 before the match starts. */
  readonly stage: number;
  readonly shrinking: boolean;
  /** Match time at which the current wait/shrink ends; 0 once the zone is final. */
  readonly phaseEndsAt: number;
  readonly damagePerSecond: number;
}

export interface BrSyncedState {
  readonly code: string;
  readonly inviteLink: string;
  readonly phase: BrPhase;
  readonly hostId: string;
  readonly quizId: string;
  readonly quizTitle: string;
  readonly mapSize: number;
  readonly minPlayers: number;
  readonly maxPlayers: number;
  readonly playerRadius: number;
  readonly mudballRadius: number;
  /** Max center-to-center distance at which a chest can be opened, px. */
  readonly chestRange: number;
  readonly maxHealth: number;
  readonly maxAmmo: number;
  readonly playerCount: number;
  readonly aliveCount: number;
  /** Match time, ms since start. */
  readonly timeMs: number;
  /** Empty while playing, or when the match ended as a draw. */
  readonly winnerId: string;
  readonly players: BrSyncedMap<BrPlayerView>;
  readonly projectiles: BrSyncedMap<BrProjectileView>;
  readonly chests: BrSyncedMap<BrChestView>;
  readonly obstacles: BrSyncedArray<BrObstacleView>;
  readonly zone: BrZoneView;
}
