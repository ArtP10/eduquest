import { createBalance, type Balance } from '../balance.js';
import type { Arena } from '../map/arena.js';
import type { SimPlayer } from './types.js';

/** Test fixtures for the pure simulation (not used by production code). */

export function makePlayer(overrides: Partial<SimPlayer> & { id: string }): SimPlayer {
  return {
    x: 500,
    y: 500,
    aimX: 1,
    aimY: 0,
    health: 100,
    ammo: 8,
    alive: true,
    kills: 0,
    boostUntilMs: 0,
    lastThrowMs: -Infinity,
    placement: 0,
    knockedOutAtMs: undefined,
    moveX: 0,
    moveY: 0,
    pendingAttack: undefined,
    answering: undefined,
    questionsServed: 0,
    questionsCorrect: 0,
    answerLog: [],
    ...overrides
  };
}

export function testBalance(overrides: Partial<Balance> = {}): Balance {
  return { ...createBalance(), ...overrides };
}

/** An empty square arena with spawn points given explicitly. */
export function openArena(size: number, spawnPoints: Arena['spawnPoints'], obstacles: Arena['obstacles'] = []): Arena {
  return { size, spawnPoints, obstacles };
}
