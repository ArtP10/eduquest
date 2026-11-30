import { describe, expect, it } from 'vitest';
import type { ZoneStage } from '../balance.js';
import { isOutsideZone, zoneAt, zoneDamagePerInterval, zoneStartRadius } from './zone.js';

const SIZE = 1000;
const stages: ZoneStage[] = [
  { waitSeconds: 10, shrinkSeconds: 10, endRadiusFraction: 0.5, damagePerSecond: 10 },
  { waitSeconds: 5, shrinkSeconds: 5, endRadiusFraction: 0, damagePerSecond: 25 }
];
const start = zoneStartRadius(SIZE);

describe('zoneAt', () => {
  it('starts centered and covering the whole map, corners included', () => {
    const zone = zoneAt(0, SIZE, stages);
    expect(zone).toMatchObject({ centerX: 500, centerY: 500, radius: start, stageIndex: 0, shrinking: false, phaseEndsAtMs: 10_000 });
    for (const [x, y] of [[0, 0], [SIZE, 0], [0, SIZE], [SIZE, SIZE]]) {
      expect(isOutsideZone(zone, x!, y!)).toBe(false);
    }
  });

  it('holds during the wait, then shrinks linearly to the stage target', () => {
    expect(zoneAt(9_999, SIZE, stages).radius).toBe(start);
    const half = zoneAt(15_000, SIZE, stages);
    expect(half.shrinking).toBe(true);
    expect(half.radius).toBeCloseTo(start * 0.75);
    expect(half.targetRadius).toBeCloseTo(start * 0.5);
    expect(half.phaseEndsAtMs).toBe(20_000);
  });

  it('moves through stages with scaling damage', () => {
    const stage2 = zoneAt(21_000, SIZE, stages);
    expect(stage2).toMatchObject({ stageIndex: 1, shrinking: false, damagePerSecond: 25 });
    expect(stage2.radius).toBeCloseTo(start * 0.5);
    expect(zoneAt(1_000, SIZE, stages).damagePerSecond).toBe(10);
  });

  it('stays at the final size after the last stage', () => {
    const final = zoneAt(60_000, SIZE, stages);
    expect(final).toMatchObject({ radius: 0, stageIndex: 1, shrinking: false, phaseEndsAtMs: undefined, damagePerSecond: 25 });
    expect(isOutsideZone(final, 500, 501)).toBe(true);
  });

  it('never grows', () => {
    let previous = Infinity;
    for (let t = 0; t <= 40_000; t += 250) {
      const { radius } = zoneAt(t, SIZE, stages);
      expect(radius).toBeLessThanOrEqual(previous);
      previous = radius;
    }
  });
});

describe('zone damage', () => {
  it('converts damage per second into whole HP per interval', () => {
    expect(zoneDamagePerInterval(10, 1000)).toBe(10);
    expect(zoneDamagePerInterval(15, 500)).toBe(8);
  });
});
