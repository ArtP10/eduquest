import { describe, expect, it } from 'vitest';
import { BALANCE, MAX_MAP_CROSSING_SECONDS, MIN_MAP_CROSSING_SECONDS, balanceForPlayers, createBalance, mapSizeForPlayers } from '../balance.js';
import { circleIntersectsAabb } from '../sim/geometry.js';
import { createArena, scatterChestPositions } from './arena.js';

const arena = createArena();

describe('createArena', () => {
  it('uses the balance map size', () => {
    expect(arena.size).toBe(BALANCE.mapSize);
  });

  it('has a spawn point for every player of a full lobby, inside the map, clear of obstacles', () => {
    expect(arena.spawnPoints.length).toBe(BALANCE.maxPlayers);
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

  it('is deterministic', () => {
    expect(createArena()).toEqual(arena);
    expect(createArena(6200, 2)).toEqual(createArena(6200, 2));
  });
});

/** Smallest distance between two points of the list. */
function minPairDistance(points: ReadonlyArray<{ x: number; y: number }>): number {
  let min = Infinity;
  for (const a of points) for (const b of points) if (a !== b) min = Math.min(min, Math.hypot(a.x - b.x, a.y - b.y));
  return min;
}

/** Spawns must stay beyond one mudball range plus a margin: nobody starts in reach of another. */
const SAFE_SPAWN_DISTANCE = BALANCE.mudballRange + 150;

describe('createArena for a given player count', () => {
  const players = Array.from({ length: BALANCE.maxPlayers - 1 }, (_, i) => i + 2);

  it.each(players)('gives %i players distinct, safe spawns inside the map, clear of obstacles', (n) => {
    const size = mapSizeForPlayers(n, BALANCE.mapSize, BALANCE.maxPlayers);
    const sized = createArena(size, n);
    expect(sized.size).toBe(size);
    expect(sized.spawnPoints).toHaveLength(n);
    expect(new Set(sized.spawnPoints.map((p) => `${p.x},${p.y}`)).size).toBe(n);
    for (const p of sized.spawnPoints) {
      expect(p.x).toBeGreaterThan(BALANCE.playerRadius);
      expect(p.y).toBeGreaterThan(BALANCE.playerRadius);
      expect(p.x).toBeLessThan(size - BALANCE.playerRadius);
      expect(p.y).toBeLessThan(size - BALANCE.playerRadius);
      for (const box of sized.obstacles) expect(circleIntersectsAabb(p.x, p.y, BALANCE.playerRadius * 4, box)).toBe(false);
    }
    expect(minPairDistance(sized.spawnPoints)).toBeGreaterThan(SAFE_SPAWN_DISTANCE);
    for (const box of sized.obstacles) {
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.x + box.w).toBeLessThanOrEqual(size);
      expect(box.y + box.h).toBeLessThanOrEqual(size);
    }
  });

  it('keeps most of the obstacle layout (spawn clearings drop only a few)', () => {
    for (const n of [2, 5, 10, 30]) {
      const size = mapSizeForPlayers(n, BALANCE.mapSize, BALANCE.maxPlayers);
      expect(createArena(size, n).obstacles.length).toBeGreaterThanOrEqual(28);
    }
  });

  it('puts two players one or two screens apart, so they meet within seconds', () => {
    const duel = createArena(mapSizeForPlayers(2, BALANCE.mapSize, BALANCE.maxPlayers), 2);
    const [a, b] = duel.spawnPoints as [{ x: number; y: number }, { x: number; y: number }];
    const distance = Math.hypot(a.x - b.x, a.y - b.y);
    expect(distance).toBeGreaterThanOrEqual(1000);
    expect(distance).toBeLessThanOrEqual(1600);
  });

  it('spreads the spawns wider as players are added', () => {
    const extent = (n: number) => {
      const size = mapSizeForPlayers(n, BALANCE.mapSize, BALANCE.maxPlayers);
      const points = createArena(size, n).spawnPoints;
      return Math.max(...points.map((p) => Math.hypot(p.x - size / 2, p.y - size / 2)));
    };
    for (let n = 3; n <= BALANCE.maxPlayers; n++) expect(extent(n)).toBeGreaterThan(extent(n - 1));
  });
});

describe('createArena at the supported testing sizes (BR_MAP_CROSSING_SECONDS)', () => {
  it.each([MIN_MAP_CROSSING_SECONDS, 30, 60, 120, MAX_MAP_CROSSING_SECONDS])(
    'keeps a full lobby spaced beyond mudball range and clear of obstacles at %s s',
    (seconds) => {
      const balance = createBalance({ mapCrossingSeconds: seconds });
      for (const n of [2, 10, balance.maxPlayers]) {
        const size = mapSizeForPlayers(n, balance.mapSize, balance.maxPlayers);
        expect(size).toBeLessThanOrEqual(balance.mapSize);
        const small = createArena(size, n);
        expect(small.spawnPoints).toHaveLength(n);
        for (const a of small.spawnPoints) {
          for (const box of small.obstacles) expect(circleIntersectsAabb(a.x, a.y, balance.playerRadius * 4, box)).toBe(false);
        }
        expect(minPairDistance(small.spawnPoints)).toBeGreaterThan(balance.mudballRange);
      }
    }
  );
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
    // One assertion over the closest pair: an expect per pair (~250k at the
    // full map's chest count) is slow enough to time out under a parallel run.
    expect(minPairDistance(chests)).toBeGreaterThanOrEqual(options.minSpacing);
  });

  it.each([2, 5, 10, 30])('fits the full chest count of a %i-player map, with spacing', (n) => {
    const b = balanceForPlayers(BALANCE, n);
    const sized = createArena(b.mapSize, n);
    const chests = scatterChestPositions(sized, { count: b.chestCount, minSpacing: b.chestMinSpacing, seed: `room-${n}` });
    expect(chests).toHaveLength(b.chestCount);
    expect(minPairDistance(chests)).toBeGreaterThanOrEqual(b.chestMinSpacing);
  });

  it('returns fewer chests rather than breaking spacing when the map is full', () => {
    const tiny = { size: 1000, spawnPoints: [], obstacles: [] };
    const chests = scatterChestPositions(tiny, { count: 50, minSpacing: 400, seed: 1 });
    expect(chests.length).toBeLessThan(50);
    expect(chests.length).toBeGreaterThan(0);
  });
});
