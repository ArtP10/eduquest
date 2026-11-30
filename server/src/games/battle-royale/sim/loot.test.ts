import { describe, expect, it } from 'vitest';
import { applyLoot, lootTable, rollLoot, type LootDefinition } from './loot.js';
import { createRng } from './rng.js';
import { makePlayer, testBalance } from './test-helpers.js';

const balance = testBalance();

describe('loot table', () => {
  it('has exactly ammo, health and speed, built from the balance', () => {
    expect(lootTable(balance)).toEqual([
      { kind: 'ammo', weight: 45, amount: 6 },
      { kind: 'health', weight: 35, amount: 40 },
      { kind: 'speed', weight: 20, amount: 8000 }
    ]);
  });

  it('follows balance changes with no code change', () => {
    const tuned = testBalance({ lootWeights: { ammo: 1, health: 0, speed: 3 }, ammoLoot: 2, healthLoot: 10, speedBoostMs: 500 });
    expect(lootTable(tuned)).toEqual([
      { kind: 'ammo', weight: 1, amount: 2 },
      { kind: 'health', weight: 0, amount: 10 },
      { kind: 'speed', weight: 3, amount: 500 }
    ]);
  });
});

describe('rollLoot', () => {
  it('matches the 45/35/20 weights over many seeded rolls', () => {
    const rng = createRng('loot-distribution');
    const table = lootTable(balance);
    const counts = { ammo: 0, health: 0, speed: 0 };
    const rolls = 20_000;
    for (let i = 0; i < rolls; i++) counts[rollLoot(table, rng)!.kind]++;
    // ~5 standard deviations at n = 20,000 is about ±1.8 points: ±2.5 is a safe bound.
    expect(Math.abs((counts.ammo / rolls) * 100 - 45)).toBeLessThan(2.5);
    expect(Math.abs((counts.health / rolls) * 100 - 35)).toBeLessThan(2.5);
    expect(Math.abs((counts.speed / rolls) * 100 - 20)).toBeLessThan(2.5);
  });

  it('is reproducible with the same seed', () => {
    const roll = (seed: string) => {
      const rng = createRng(seed);
      return Array.from({ length: 30 }, () => rollLoot(lootTable(balance), rng)!.kind);
    };
    expect(roll('s')).toEqual(roll('s'));
  });

  it('never picks a zero-weight entry, and gives nothing if no entry can drop', () => {
    const table: LootDefinition[] = [
      { kind: 'ammo', weight: 0, amount: 6 },
      { kind: 'health', weight: 1, amount: 40 },
      { kind: 'speed', weight: -5, amount: 8000 }
    ];
    const rng = createRng('zero');
    for (let i = 0; i < 200; i++) expect(rollLoot(table, rng)!.kind).toBe('health');
    expect(rollLoot([{ kind: 'ammo', weight: 0, amount: 1 }], rng)).toBeUndefined();
    expect(rollLoot([], rng)).toBeUndefined();
  });

  it('handles an RNG at the very top of its range', () => {
    expect(rollLoot(lootTable(balance), () => 0.9999999999)!.kind).toBe('speed');
    expect(rollLoot(lootTable(balance), () => 0)!.kind).toBe('ammo');
  });
});

describe('applyLoot', () => {
  const [ammo, health, speed] = lootTable(balance) as [LootDefinition, LootDefinition, LootDefinition];

  it('ammo adds mudballs, capped at the maximum carry', () => {
    const player = makePlayer({ id: 'a', ammo: 8 });
    expect(applyLoot(player, ammo, 0, balance)).toEqual({ kind: 'ammo', amount: 6 });
    expect(player.ammo).toBe(14);
    player.ammo = 17;
    expect(applyLoot(player, ammo, 0, balance)).toEqual({ kind: 'ammo', amount: 3 });
    expect(player.ammo).toBe(balance.maxAmmo);
    expect(applyLoot(player, ammo, 0, balance)).toEqual({ kind: 'ammo', amount: 0 });
  });

  it('health heals two hearts, capped at the maximum', () => {
    const player = makePlayer({ id: 'a', health: 40 });
    expect(applyLoot(player, health, 0, balance)).toEqual({ kind: 'health', amount: 40 });
    expect(player.health).toBe(80);
    expect(applyLoot(player, health, 0, balance)).toEqual({ kind: 'health', amount: 20 });
    expect(player.health).toBe(balance.maxHealth);
  });

  it('speed starts a boost and a second one refreshes it without stacking', () => {
    const player = makePlayer({ id: 'a' });
    expect(applyLoot(player, speed, 1000, balance)).toEqual({ kind: 'speed' });
    expect(player.boostUntilMs).toBe(1000 + balance.speedBoostMs);
    applyLoot(player, speed, 3000, balance);
    expect(player.boostUntilMs).toBe(3000 + balance.speedBoostMs);
  });
});
