import { describe, expect, it } from 'vitest';
import { circleIntersectsAabb } from './geometry.js';
import { currentSpeed, movePlayer, resolveCollisions, type CollisionWorld } from './movement.js';
import { testBalance } from './test-helpers.js';

const balance = testBalance();
const R = balance.playerRadius;
const open: CollisionWorld = { size: 1000, obstacles: [] };
const dt = 1 / balance.tickRate;

describe('movePlayer', () => {
  it('moves at the given speed for dt', () => {
    const next = movePlayer({ x: 500, y: 500 }, { x: 1, y: 0 }, 200, dt, R, open);
    expect(next.x).toBeCloseTo(510);
    expect(next.y).toBeCloseTo(500);
  });

  it('never exceeds the speed, even with a direction longer than 1 or a diagonal', () => {
    for (const dir of [{ x: 1, y: 1 }, { x: 50, y: -20 }, { x: Math.SQRT1_2, y: Math.SQRT1_2 }]) {
      const next = movePlayer({ x: 500, y: 500 }, dir, 200, dt, R, open);
      expect(Math.hypot(next.x - 500, next.y - 500)).toBeLessThanOrEqual(200 * dt + 1e-9);
    }
  });

  it('keeps analog input slower than full speed', () => {
    const next = movePlayer({ x: 500, y: 500 }, { x: 0.5, y: 0 }, 200, dt, R, open);
    expect(next.x).toBeCloseTo(505);
  });

  it('stays put without input or time', () => {
    expect(movePlayer({ x: 500, y: 500 }, { x: 0, y: 0 }, 200, dt, R, open)).toEqual({ x: 500, y: 500 });
    expect(movePlayer({ x: 500, y: 500 }, { x: 1, y: 0 }, 200, 0, R, open)).toEqual({ x: 500, y: 500 });
  });

  it('stays inside the map bounds', () => {
    const next = movePlayer({ x: R + 2, y: 1000 - R - 2 }, { x: -1, y: 1 }, 200, 1, R, open);
    expect(next).toEqual({ x: R, y: 1000 - R });
  });

  it('cannot walk into a solid obstacle', () => {
    const wall = { x: 520, y: 400, w: 100, h: 200 };
    const world: CollisionWorld = { size: 1000, obstacles: [wall] };
    let pos = { x: 480, y: 500 };
    for (let i = 0; i < 40; i++) {
      pos = movePlayer(pos, { x: 1, y: 0 }, 200, dt, R, world);
      expect(circleIntersectsAabb(pos.x, pos.y, R, wall)).toBe(false);
    }
    expect(pos.x).toBeCloseTo(wall.x - R);
  });

  it('slides along an obstacle when moving diagonally into it', () => {
    const wall = { x: 520, y: 0, w: 100, h: 1000 };
    const world: CollisionWorld = { size: 1000, obstacles: [wall] };
    const next = movePlayer({ x: 499, y: 500 }, { x: 1, y: 1 }, 200, dt, R, world);
    expect(next.x).toBeCloseTo(500);
    expect(next.y).toBeGreaterThan(500);
  });
});

describe('resolveCollisions', () => {
  it('pushes a circle whose center is inside a box out through the nearest face', () => {
    const box = { x: 100, y: 100, w: 200, h: 100 };
    const pos = resolveCollisions(110, 150, R, { size: 1000, obstacles: [box] });
    expect(pos).toEqual({ x: 100 - R, y: 150 });
  });
});

describe('currentSpeed', () => {
  it('is the base speed, boosted by the multiplier while the boost lasts', () => {
    expect(currentSpeed({ boostUntilMs: 0 }, 1000, balance)).toBe(200);
    expect(currentSpeed({ boostUntilMs: 5000 }, 1000, balance)).toBeCloseTo(280);
    expect(currentSpeed({ boostUntilMs: 5000 }, 5000, balance)).toBe(200);
  });
});
