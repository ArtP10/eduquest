import type { Vec2 } from './geometry.js';

/**
 * Simulation-side player. Plain data, no Colyseus: the room copies it into
 * the synced schema after each tick. Times are match time (ms since start).
 */
export interface SimPlayer {
  id: string;
  x: number;
  y: number;
  /** Last aim direction (unit vector). */
  aimX: number;
  aimY: number;
  health: number;
  ammo: number;
  alive: boolean;
  /** Players this one knocked out. */
  kills: number;
  /** Speed boost is active while `timeMs < boostUntilMs`. */
  boostUntilMs: number;
  /** Match time of the last accepted throw; -Infinity before the first. */
  lastThrowMs: number;
  /** 0 while still in the match; 1 = winner. */
  placement: number;
  knockedOutAtMs: number | undefined;
  /** Latest sanitized movement input, length <= 1. */
  moveX: number;
  moveY: number;
  /** A throw requested since the last tick; the latest aim wins. */
  pendingAttack: Vec2 | undefined;
}

export interface SimProjectile {
  id: string;
  ownerId: string;
  x: number;
  y: number;
  /** Velocity, px/s. */
  vx: number;
  vy: number;
  spawnX: number;
  spawnY: number;
  /** Distance flown so far, px (range check). */
  travelled: number;
}
