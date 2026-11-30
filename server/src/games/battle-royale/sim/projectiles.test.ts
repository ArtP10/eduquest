import { describe, expect, it } from 'vitest';
import { stepProjectile, tryThrow, type ProjectileWorld } from './projectiles.js';
import { makePlayer, testBalance } from './test-helpers.js';
import type { SimPlayer, SimProjectile } from './types.js';

const balance = testBalance();
const dt = 1 / balance.tickRate;
const open: ProjectileWorld = { size: 2000, obstacles: [] };

function throwFrom(player: SimPlayer, aim = { x: 1, y: 0 }, timeMs = 0): SimProjectile {
  const result = tryThrow(player, aim, timeMs, 'm1', balance);
  if (!result.ok) throw new Error(`throw rejected: ${result.reason}`);
  return result.projectile;
}

/** Steps until the mudball stops; returns the final outcome and step count. */
function flyUntilDone(projectile: SimProjectile, players: SimPlayer[], world = open) {
  for (let steps = 1; steps < 1000; steps++) {
    const outcome = stepProjectile(projectile, dt, players, world, balance);
    if (outcome.kind !== 'flying') return { outcome, steps };
  }
  throw new Error('mudball never stopped');
}

describe('tryThrow', () => {
  it('spawns a mudball at the thrower edge, in the aim direction, at fixed speed', () => {
    const thrower = makePlayer({ id: 'a', x: 500, y: 500 });
    const ball = throwFrom(thrower, { x: 0, y: -1 });
    expect(ball).toMatchObject({ ownerId: 'a', x: 500, y: 500 - balance.playerRadius, vx: 0, vy: -balance.mudballSpeed });
    expect(thrower.aimY).toBe(-1);
  });

  it('consumes one mudball and starts the cooldown', () => {
    const thrower = makePlayer({ id: 'a', ammo: 3 });
    throwFrom(thrower, { x: 1, y: 0 }, 1000);
    expect(thrower.ammo).toBe(2);
    expect(tryThrow(thrower, { x: 1, y: 0 }, 1000 + balance.throwCooldownMs - 1, 'm2', balance)).toEqual({
      ok: false,
      reason: 'cooldown'
    });
    expect(thrower.ammo).toBe(2);
    expect(tryThrow(thrower, { x: 1, y: 0 }, 1000 + balance.throwCooldownMs, 'm2', balance).ok).toBe(true);
    expect(thrower.ammo).toBe(1);
  });

  it('throws nothing when out of ammo, knocked out or without an aim', () => {
    expect(tryThrow(makePlayer({ id: 'a', ammo: 0 }), { x: 1, y: 0 }, 0, 'm', balance)).toEqual({ ok: false, reason: 'no-ammo' });
    expect(tryThrow(makePlayer({ id: 'a', alive: false }), { x: 1, y: 0 }, 0, 'm', balance)).toEqual({
      ok: false,
      reason: 'knocked-out'
    });
    expect(tryThrow(makePlayer({ id: 'a' }), undefined, 0, 'm', balance)).toEqual({ ok: false, reason: 'no-aim' });
  });
});

describe('stepProjectile', () => {
  it('flies at fixed speed and expires at max range with no damage', () => {
    const thrower = makePlayer({ id: 'a', x: 500, y: 500 });
    const ball = throwFrom(thrower);
    const first = stepProjectile(ball, dt, [thrower], open, balance);
    expect(first).toEqual({ kind: 'flying' });
    expect(ball.x - ball.spawnX).toBeCloseTo(balance.mudballSpeed * dt);

    const { outcome, steps } = flyUntilDone(ball, [thrower]);
    expect(outcome).toEqual({ kind: 'expired' });
    expect(ball.travelled).toBeCloseTo(balance.mudballRange);
    expect(ball.x - ball.spawnX).toBeCloseTo(balance.mudballRange);
    // 450 px at 600 px/s ≈ 0.75 s ≈ 15 ticks at 20 Hz.
    expect(steps + 1).toBe(Math.ceil(balance.mudballRange / (balance.mudballSpeed * dt)));
  });

  it('is blocked by an obstacle in its path', () => {
    const thrower = makePlayer({ id: 'a', x: 500, y: 500 });
    const target = makePlayer({ id: 'b', x: 800, y: 500 });
    const rock = { x: 600, y: 450, w: 50, h: 100 };
    const ball = throwFrom(thrower);
    const { outcome } = flyUntilDone(ball, [thrower, target], { size: 2000, obstacles: [rock] });
    expect(outcome).toEqual({ kind: 'blocked' });
    expect(ball.x).toBeLessThanOrEqual(rock.x);
    expect(target.health).toBe(100);
  });

  it('is removed at the map edge', () => {
    const thrower = makePlayer({ id: 'a', x: 1900, y: 500 });
    const { outcome } = flyUntilDone(throwFrom(thrower), [thrower]);
    expect(outcome).toEqual({ kind: 'blocked' });
  });

  it('hits the first other living player along its path, never the thrower', () => {
    const thrower = makePlayer({ id: 'a', x: 500, y: 500 });
    const near = makePlayer({ id: 'near', x: 650, y: 505 });
    const far = makePlayer({ id: 'far', x: 750, y: 500 });
    const ball = throwFrom(thrower);
    // Thrower listed first: it must be skipped even though the mudball starts touching it.
    const { outcome } = flyUntilDone(ball, [thrower, far, near]);
    expect(outcome).toEqual({ kind: 'hit', targetId: 'near' });
  });

  it('does not tunnel through a player between two ticks', () => {
    const thrower = makePlayer({ id: 'a', x: 500, y: 500 });
    const target = makePlayer({ id: 'b', x: 560, y: 500 });
    const ball = throwFrom(thrower);
    // One huge step that jumps past the target.
    expect(stepProjectile(ball, 0.5, [thrower, target], open, balance)).toEqual({ kind: 'hit', targetId: 'b' });
  });

  it('passes over knocked-out players', () => {
    const thrower = makePlayer({ id: 'a', x: 500, y: 500 });
    const out = makePlayer({ id: 'out', x: 600, y: 500, alive: false });
    const behind = makePlayer({ id: 'behind', x: 700, y: 500 });
    const { outcome } = flyUntilDone(throwFrom(thrower), [thrower, out, behind]);
    expect(outcome).toEqual({ kind: 'hit', targetId: 'behind' });
  });

  it('misses a player beside its path', () => {
    const thrower = makePlayer({ id: 'a', x: 500, y: 500 });
    const side = makePlayer({ id: 'b', x: 700, y: 500 + balance.playerRadius + balance.mudballRadius + 1 });
    expect(flyUntilDone(throwFrom(thrower), [thrower, side]).outcome).toEqual({ kind: 'expired' });
  });
});
