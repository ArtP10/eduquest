import { describe, expect, it } from 'vitest';
import { applyAmmo, applyBoost, applyDamage, applyHealth } from './health.js';
import { currentSpeed } from './movement.js';
import { makePlayer, testBalance } from './test-helpers.js';

const balance = testBalance();

describe('health', () => {
  it('takes exactly five mudball hits to knock out a full-health player', () => {
    const player = makePlayer({ id: 'a', health: balance.maxHealth });
    const results = Array.from({ length: 5 }, () => applyDamage(player, balance.mudballDamage));
    expect(results).toEqual([false, false, false, false, true]);
    expect(player.health).toBe(0);
    expect(balance.maxHealth / balance.heartHp).toBe(5);
  });

  it('never damages a knocked-out player and never goes below zero', () => {
    const out = makePlayer({ id: 'a', health: 0, alive: false });
    expect(applyDamage(out, 20)).toBe(false);
    const low = makePlayer({ id: 'b', health: 5 });
    expect(applyDamage(low, 20)).toBe(true);
    expect(low.health).toBe(0);
  });

  it('heals up to the maximum', () => {
    const player = makePlayer({ id: 'a', health: 80 });
    expect(applyHealth(player, balance.healthLoot, balance.maxHealth)).toBe(20);
    expect(player.health).toBe(balance.maxHealth);
    const hurt = makePlayer({ id: 'b', health: 20 });
    applyHealth(hurt, balance.healthLoot, balance.maxHealth);
    expect(hurt.health).toBe(60);
  });
});

describe('ammo', () => {
  it('adds mudballs up to the carry limit', () => {
    const player = makePlayer({ id: 'a', ammo: 16 });
    expect(applyAmmo(player, balance.ammoLoot, balance.maxAmmo)).toBe(4);
    expect(player.ammo).toBe(balance.maxAmmo);
    const empty = makePlayer({ id: 'b', ammo: 0 });
    applyAmmo(empty, balance.ammoLoot, balance.maxAmmo);
    expect(empty.ammo).toBe(6);
  });
});

describe('speed boost', () => {
  it('lasts the boost duration, then speed returns to base', () => {
    const player = makePlayer({ id: 'a' });
    applyBoost(player, 1000, balance.speedBoostMs);
    expect(currentSpeed(player, 1000, balance)).toBeCloseTo(balance.baseSpeed * balance.speedBoostMultiplier);
    expect(currentSpeed(player, 1000 + balance.speedBoostMs, balance)).toBe(balance.baseSpeed);
  });

  it('refreshes the duration without stacking the multiplier', () => {
    const player = makePlayer({ id: 'a' });
    applyBoost(player, 0, balance.speedBoostMs);
    applyBoost(player, 5000, balance.speedBoostMs);
    expect(player.boostUntilMs).toBe(5000 + balance.speedBoostMs);
    expect(currentSpeed(player, 6000, balance)).toBeCloseTo(balance.baseSpeed * balance.speedBoostMultiplier);
  });

  it('does not affect knocked-out players', () => {
    const out = makePlayer({ id: 'a', alive: false });
    applyBoost(out, 0, balance.speedBoostMs);
    expect(applyHealth(out, 40, 100)).toBe(0);
    expect(applyAmmo(out, 6, 20)).toBe(0);
    expect(out.boostUntilMs).toBe(0);
  });
});
