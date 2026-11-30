import { describe, expect, it } from 'vitest';
import { BALANCE, createBalance } from '../balance.js';
import { circleIntersectsAabb } from '../sim/geometry.js';
import { createArena, scatterChestPositions } from './arena.js';

const arena = createArena();

describe('createArena', () => {
  it('uses the balance map size', () => {
    expect(arena.size).toBe(BALANCE.mapSize);
  });

  it('has at least 30 distinct spawn points inside the map, clear of obstacles', () => {
    expect(arena.spawnPoints.length).toBeGreaterThanOrEqual(BALANCE.maxPlayers);
    expect(new Set(arena.spawnPoints.map((p) => `${p.x},${p.y}`)).size).toBe(arena.spawnPoints.length);
    for (const p of arena.spawnPoints) {
      expect(p.x).toBeGreaterThan(BALANCE.playerRadius);
      expect(p.y).toBeGreaterThan(BALANCE.playerRadius);
      expect(p.x).toBeLessThan(arena.size - BALANCE.playerRadius);
      expect(p.y).toBeLessThan(arena.size - BALANCE.playerRadius);
      // Room to step away in any direction.
      for (const box of arena.obstacles) expect(circleIntersectsAabb(p.x, p.y, BALANCE.playerRadius * 4, box)).toBe(false);
    }
  });

  it('spreads spawn points apart', () => {
    let minDistance = Infinity;
    for (const a of arena.spawnPoints) {
      for (const b of arena.spawnPoints) {
        if (a !== b) minDistance = Math.min(minDistance, Math.hypot(a.x - b.x, a.y - b.y));
      }
    }
    // Further than one mudball range, so nobody starts in reach of another.
    expect(minDistance).toBeGreaterThan(BALANCE.mudballRange);
  });

  it('keeps every obstacle inside the map', () => {
    expect(arena.obstacles.length).toBeGreaterThan(0);
    for (const box of arena.obstacles) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(arena.size);
      expect(box.y + box.h).toBeLessThanOrEqual(arena.size);
    }
  });

  it('is deterministic and rescales with the crossing time', () => {
    expect(createArena()).toEqual(arena);
    const small = createArena(createBalance({ mapCrossingSeconds: 60 }).mapSize);
    expect(small.size).toBe(12_000);
    expect(small.spawnPoints[0]!.x).toBeCloseTo(arena.spawnPoints[0]!.x / 2, -1);
  });
});

describe('scatterChestPositions', () => {
  const options = { count: BALANCE.chestCount, minSpacing: BALANCE.chestMinSpacing, seed: 'room-abc' };

  it('is deterministic for a seed and differs across seeds', () => {
    expect(scatterChestPositions(arena, options)).toEqual(scatterChestPositions(arena, options));
    expect(scatterChestPositions(arena, { ...options, seed: 'other' })).not.toEqual(scatterChestPositions(arena, options));
  });

  it('places the requested chests inside the map, outside obstacles, with minimum spacing', () => {
    const clearance = 40;
    const chests = scatterChestPositions(arena, { ...options, clearance });
    expect(chests).toHaveLength(BALANCE.chestCount);
    for (const c of chests) {
      expect(c.x).toBeGreaterThanOrEqual(clearance);
      expect(c.y).toBeGreaterThanOrEqual(clearance);
      expect(c.x).toBeLessThanOrEqual(arena.size - clearance);
      expect(c.y).toBeLessThanOrEqual(arena.size - clearance);
      for (const box of arena.obstacles) expect(circleIntersectsAabb(c.x, c.y, clearance, box)).toBe(false);
    }
    for (let i = 0; i < chests.length; i++) {
      for (let j = i + 1; j < chests.length; j++) {
        expect(Math.hypot(chests[i]!.x - chests[j]!.x, chests[i]!.y - chests[j]!.y)).toBeGreaterThanOrEqual(options.minSpacing);
      }
    }
  });

  it('returns fewer chests rather than breaking spacing when the map is full', () => {
    const tiny = { size: 1000, spawnPoints: [], obstacles: [] };
    const chests = scatterChestPositions(tiny, { count: 50, minSpacing: 400, seed: 1 });
    expect(chests.length).toBeLessThan(50);
    expect(chests.length).toBeGreaterThan(0);
  });
});
