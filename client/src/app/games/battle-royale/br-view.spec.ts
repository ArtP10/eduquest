import type { BrChestView, BrSyncedState } from '@eduquest/shared/games/battle-royale/state';
import { PLAYER_TINTS, heartsFor, nearestOpenableChest, roomStatusForPhase, tintsFor } from './br-view';
import { SnapshotBuffer } from './match/interpolation';

describe('battle royale view mapping', () => {
  it('shows health as five hearts of 20 HP, with half hearts for partial damage', () => {
    expect(heartsFor(100)).toEqual(['full', 'full', 'full', 'full', 'full']);
    expect(heartsFor(60)).toEqual(['full', 'full', 'full', 'empty', 'empty']);
    expect(heartsFor(50)).toEqual(['full', 'full', 'half', 'empty', 'empty']);
    expect(heartsFor(0)).toEqual(['empty', 'empty', 'empty', 'empty', 'empty']);
  });

  it('maps phases onto the platform room status', () => {
    expect(roomStatusForPhase('lobby')).toBe('lobby');
    expect(roomStatusForPhase('playing')).toBe('playing');
    expect(roomStatusForPhase('ended')).toBe('ended');
    expect(roomStatusForPhase(undefined)).toBe('lobby');
  });

  it('gives 30 players 30 distinct tints, the same on every client', () => {
    expect(new Set(PLAYER_TINTS).size).toBe(30);
    const ids = Array.from({ length: 30 }, (_, i) => `session-${i}`);
    const tints = tintsFor(ids);
    expect(new Set(tints.values()).size).toBe(30);
    // Order of arrival doesn't matter: every client derives the same colors.
    expect(tintsFor([...ids].reverse())).toEqual(tints);
  });

  it('finds the nearest closed chest within range only', () => {
    const chests = new Map<string, BrChestView>([
      ['c0', { id: 'c0', x: 160, y: 100, state: 0 }],
      ['c1', { id: 'c1', x: 130, y: 100, state: 2 }],
      ['c2', { id: 'c2', x: 400, y: 100, state: 0 }]
    ]);
    const state = { chestRange: 80, chests } as unknown as BrSyncedState;
    expect(nearestOpenableChest(state, 100, 100)?.id).toBe('c0');
    expect(nearestOpenableChest(state, 1000, 1000)).toBeUndefined();
  });
});

describe('SnapshotBuffer', () => {
  it('interpolates between patches and holds at the ends', () => {
    const buffer = new SnapshotBuffer();
    buffer.push(0, 0, 0);
    buffer.push(50, 100, 50);
    expect(buffer.sample(-10)).toEqual({ x: 0, y: 0 });
    expect(buffer.sample(25)).toEqual({ x: 50, y: 25 });
    expect(buffer.sample(500)).toEqual({ x: 100, y: 50 });
  });
});
