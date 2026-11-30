import { describe, expect, it } from 'vitest';
import { BALANCE, BASE_SPEED, MAP_CROSSING_SECONDS, MAP_SIZE, createBalance } from './balance.js';

describe('balance', () => {
  it('derives the map size from base speed and crossing time', () => {
    expect(MAP_SIZE).toBe(BASE_SPEED * MAP_CROSSING_SECONDS);
    expect(MAP_SIZE).toBe(24_000);
    expect(BALANCE.mapSize).toBe(MAP_SIZE);
  });

  it('rescales the map when the crossing time changes, with nothing else changing', () => {
    const faster = createBalance({ mapCrossingSeconds: 90 });
    expect(faster.mapSize).toBe(BASE_SPEED * 90);
    const { mapSize: _a, mapCrossingSeconds: _b, chestCount: _c, ...rest } = faster;
    const { mapSize: _d, mapCrossingSeconds: _e, chestCount: _f, ...base } = createBalance();
    expect(rest).toEqual(base);
  });

  it('matches the design starting numbers', () => {
    expect(BALANCE).toMatchObject({
      maxHealth: 100,
      heartHp: 20,
      mudballDamage: 20,
      throwCooldownMs: 500,
      mudballSpeed: 600,
      mudballRange: 450,
      startAmmo: 8,
      maxAmmo: 20,
      ammoLoot: 6,
      healthLoot: 40,
      speedBoostMultiplier: 1.4,
      speedBoostMs: 8000,
      baseSpeed: 200,
      tickRate: 20,
      minPlayers: 2,
      maxPlayers: 30,
      lootWeights: { ammo: 45, health: 35, speed: 20 }
    });
    expect(BALANCE.maxHealth / BALANCE.mudballDamage).toBe(5);
  });

  it('has 3-4 zone stages that only shrink, with damage scaling up from 10/s', () => {
    const stages = BALANCE.zoneStages;
    expect(stages.length).toBeGreaterThanOrEqual(3);
    expect(stages.length).toBeLessThanOrEqual(4);
    expect(stages[0]!.damagePerSecond).toBe(10);
    for (let i = 1; i < stages.length; i++) {
      expect(stages[i]!.endRadiusFraction).toBeLessThan(stages[i - 1]!.endRadiusFraction);
      expect(stages[i]!.damagePerSecond).toBeGreaterThan(stages[i - 1]!.damagePerSecond);
    }
  });
});
