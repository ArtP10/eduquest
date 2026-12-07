import { describe, expect, it } from 'vitest';
import {
  BALANCE,
  BASE_SPEED,
  MAP_CROSSING_SECONDS,
  MAP_SIZE,
  MAX_CHEST_COUNT,
  MAX_MAP_CROSSING_SECONDS,
  MIN_MAP_SIZE,
  MIN_MAP_CROSSING_SECONDS,
  balanceForPlayers,
  createBalance,
  mapCrossingSecondsFromEnv,
  mapSizeForPlayers
} from './balance.js';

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

  it('reads the BR_MAP_CROSSING_SECONDS knob: default when unset or invalid, clamped otherwise', () => {
    expect(mapCrossingSecondsFromEnv(undefined)).toBe(MAP_CROSSING_SECONDS);
    expect(mapCrossingSecondsFromEnv('')).toBe(MAP_CROSSING_SECONDS);
    expect(mapCrossingSecondsFromEnv('abc')).toBe(MAP_CROSSING_SECONDS);
    expect(mapCrossingSecondsFromEnv('-5')).toBe(MAP_CROSSING_SECONDS);
    expect(mapCrossingSecondsFromEnv('0')).toBe(MAP_CROSSING_SECONDS);
    expect(mapCrossingSecondsFromEnv('Infinity')).toBe(MAP_CROSSING_SECONDS);
    expect(mapCrossingSecondsFromEnv('40')).toBe(40);
    expect(mapCrossingSecondsFromEnv('1')).toBe(MIN_MAP_CROSSING_SECONDS);
    expect(mapCrossingSecondsFromEnv('99999')).toBe(MAX_MAP_CROSSING_SECONDS);
    expect(createBalance({ mapCrossingSeconds: mapCrossingSecondsFromEnv('40') }).mapSize).toBe(8000);
  });

  it('places a chest every 4-5 s of walking, capped for the synced state', () => {
    const walkSeconds = BALANCE.chestMinSpacing / 0.7 / BALANCE.baseSpeed;
    expect(walkSeconds).toBeGreaterThanOrEqual(4);
    expect(walkSeconds).toBeLessThanOrEqual(5);
    expect(BALANCE.chestCount).toBeGreaterThan(600);
    expect(BALANCE.chestCount).toBeLessThanOrEqual(MAX_CHEST_COUNT);
    expect(createBalance({ mapCrossingSeconds: MAX_MAP_CROSSING_SECONDS }).chestCount).toBe(MAX_CHEST_COUNT);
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

describe('per-match map size', () => {
  it('keeps the 30-player map unchanged and shrinks it with fewer players (area ∝ players)', () => {
    expect(mapSizeForPlayers(30, MAP_SIZE, 30)).toBe(24_000);
    expect(mapSizeForPlayers(2, MAP_SIZE, 30)).toBe(6200);
    expect(mapSizeForPlayers(5, MAP_SIZE, 30)).toBe(9800);
    expect(mapSizeForPlayers(10, MAP_SIZE, 30)).toBe(13_900);
    let previous = 0;
    for (let n = 1; n <= 30; n++) {
      const size = mapSizeForPlayers(n, MAP_SIZE, 30);
      expect(size).toBeGreaterThanOrEqual(previous);
      expect(size).toBeGreaterThanOrEqual(MIN_MAP_SIZE);
      previous = size;
    }
  });

  it('never exceeds the configured map (BR_MAP_CROSSING_SECONDS caps it)', () => {
    expect(mapSizeForPlayers(30, 8000, 30)).toBe(8000);
    expect(mapSizeForPlayers(2, 8000, 30)).toBe(MIN_MAP_SIZE);
    expect(mapSizeForPlayers(2, 5000, 30)).toBe(5000);
    expect(mapSizeForPlayers(99, MAP_SIZE, 30)).toBe(MAP_SIZE);
  });

  it('recomputes only the map-derived values', () => {
    expect(balanceForPlayers(BALANCE, 30)).toBe(BALANCE);
    const duel = balanceForPlayers(BALANCE, 2);
    expect(duel.mapSize).toBe(6200);
    expect(duel.mapCrossingSeconds).toBe(31);
    expect(duel.chestCount).toBeLessThan(BALANCE.chestCount / 10);
    expect(duel.chestCount).toBeGreaterThan(20);
    const { mapSize: _a, mapCrossingSeconds: _b, chestCount: _c, ...rest } = duel;
    const { mapSize: _d, mapCrossingSeconds: _e, chestCount: _f, ...base } = BALANCE;
    expect(rest).toEqual(base);
  });

  it('keeps the chest density (one per ~4.5 s of walking) at every size', () => {
    for (const n of [2, 5, 10, 30]) {
      const b = balanceForPlayers(BALANCE, n);
      const spacing = b.mapSize / Math.sqrt(b.chestCount) / b.baseSpeed;
      expect(spacing).toBeGreaterThan(4.3);
      expect(spacing).toBeLessThan(4.7);
    }
  });
});
