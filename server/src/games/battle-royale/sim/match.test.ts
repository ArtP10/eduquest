import { describe, expect, it } from 'vitest';
import { createArena } from '../map/arena.js';
import { createMatch, knockOut, requestAttack, resolveWinCondition, setMoveInput, stepMatch, type MatchSim } from './match.js';
import { openArena, testBalance } from './test-helpers.js';
import { checkWinCondition } from './win.js';
import { zoneStartRadius } from './zone.js';

const balance = testBalance({
  // A zone that never closes in these tests unless a test says so.
  zoneStages: [{ waitSeconds: 3600, shrinkSeconds: 1, endRadiusFraction: 1, damagePerSecond: 10 }]
});
const dt = 1 / balance.tickRate;

/** Two players 200 px apart on a horizontal line, no obstacles. */
function duel(extraIds: string[] = []): MatchSim {
  const spawnPoints = [
    { x: 400, y: 500 },
    { x: 600, y: 500 },
    ...extraIds.map((_, i) => ({ x: 100 + i * 60, y: 900 }))
  ];
  const match = createMatch({ arena: openArena(1000, spawnPoints), balance, playerIds: ['a', 'b', ...extraIds], seed: 'duel' });
  // Pin positions regardless of the spawn shuffle.
  spawnPoints.forEach((p, i) => Object.assign([...match.players.values()][i]!, p));
  return match;
}

function throwAndResolve(match: MatchSim, fromId: string, aim: { x: number; y: number }) {
  requestAttack(match, fromId, aim);
  const all = [];
  // Wait out the cooldown and the flight.
  for (let i = 0; i < Math.ceil(balance.throwCooldownMs / 1000 / dt) + 1; i++) all.push(stepMatch(match, dt));
  return all;
}

describe('createMatch', () => {
  it('places every player on a distinct spawn point, full health and starting ammo', () => {
    const arena = createArena();
    const ids = Array.from({ length: 30 }, (_, i) => `p${i}`);
    const match = createMatch({ arena, balance, playerIds: ids, seed: 'room-1' });
    const spots = new Set([...match.players.values()].map((p) => `${p.x},${p.y}`));
    expect(spots.size).toBe(30);
    for (const p of match.players.values()) {
      expect(arena.spawnPoints).toContainEqual({ x: p.x, y: p.y });
      expect(p).toMatchObject({ health: balance.maxHealth, ammo: balance.startAmmo, alive: true, kills: 0, placement: 0 });
    }
  });

  it('shuffles spawns deterministically by seed', () => {
    const arena = createArena();
    const pos = (seed: string) =>
      [...createMatch({ arena, balance, playerIds: ['a', 'b', 'c'], seed, seedSalt: 'test' }).players.values()].map((p) => [p.x, p.y]);
    expect(pos('same')).toEqual(pos('same'));
    expect(pos('one')).not.toEqual(pos('two'));
  });

  it('mixes a server-side salt into the seeds: same room id, different salt, different shuffle', () => {
    const arena = createArena();
    const ids = Array.from({ length: 10 }, (_, i) => `p${i}`);
    const pos = (seedSalt?: string) =>
      [...createMatch({ arena, balance, playerIds: ids, seed: 'room', seedSalt }).players.values()].map((p) => `${p.x},${p.y}`);
    expect(pos('s1')).toEqual(pos('s1'));
    expect(pos('s1')).not.toEqual(pos('s2'));
    // The default salt is random per match.
    expect(pos()).not.toEqual(pos());
  });

  it('refuses more players than spawn points', () => {
    expect(() => createMatch({ arena: openArena(1000, [{ x: 1, y: 1 }]), balance, playerIds: ['a', 'b'], seed: 1 })).toThrow();
  });
});

describe('stepMatch', () => {
  it('moves players from their latest input', () => {
    const match = duel();
    setMoveInput(match, 'a', { x: 0, y: 1 });
    for (let i = 0; i < balance.tickRate; i++) stepMatch(match, dt);
    expect(match.players.get('a')!.y).toBeCloseTo(500 + balance.baseSpeed);
    expect(match.players.get('b')!.y).toBe(500);
    expect(match.timeMs).toBeCloseTo(1000);
  });

  it('a mudball hit removes one heart and the mudball', () => {
    const match = duel();
    const events = throwAndResolve(match, 'a', { x: 1, y: 0 });
    expect(events.flatMap((e) => e.hits)).toEqual([{ projectileId: 'm1', ownerId: 'a', targetId: 'b' }]);
    expect(match.players.get('b')!.health).toBe(balance.maxHealth - balance.heartHp);
    expect(match.players.get('a')!.ammo).toBe(balance.startAmmo - 1);
    expect(match.projectiles.size).toBe(0);
  });

  it('five hits knock out, credit the thrower and end a two-player match', () => {
    const match = duel();
    for (let i = 0; i < 4; i++) throwAndResolve(match, 'a', { x: 1, y: 0 });
    expect(match.players.get('b')!.alive).toBe(true);
    const last = throwAndResolve(match, 'a', { x: 1, y: 0 });
    const b = match.players.get('b')!;
    const a = match.players.get('a')!;
    expect(b).toMatchObject({ alive: false, health: 0, placement: 2 });
    expect(a).toMatchObject({ alive: true, kills: 1, placement: 1 });
    expect(last.flatMap((e) => e.knockOuts)).toEqual([{ playerId: 'b', byId: 'a', placement: 2 }]);
    expect(match).toMatchObject({ ended: true, winnerId: 'a', knockOutOrder: ['b'] });
  });

  it('knocked-out players cannot act and are not targeted', () => {
    const match = duel(['c']);
    knockOut(match, 'b');
    const b = match.players.get('b')!;
    setMoveInput(match, 'b', { x: 1, y: 0 });
    requestAttack(match, 'b', { x: -1, y: 0 });
    stepMatch(match, dt);
    expect(b).toMatchObject({ x: 600, y: 500, ammo: balance.startAmmo });
    expect(match.projectiles.size).toBe(0);
    // a's mudball flies through b's spot without stopping.
    const events = throwAndResolve(match, 'a', { x: 1, y: 0 });
    expect(events.flatMap((e) => e.hits)).toEqual([]);
  });

  it('respects ammo: no mudball once empty', () => {
    const match = duel();
    match.players.get('a')!.ammo = 0;
    const events = throwAndResolve(match, 'a', { x: 1, y: 0 });
    expect(events.flatMap((e) => e.thrown)).toEqual([]);
    expect(match.players.get('b')!.health).toBe(balance.maxHealth);
  });

  it('applies zone damage each interval to players outside, up to a knock-out', () => {
    const zoneBalance = testBalance({
      zoneDamageIntervalMs: 1000,
      zoneStages: [{ waitSeconds: 0, shrinkSeconds: 1, endRadiusFraction: 0.1, damagePerSecond: 50 }]
    });
    const spawnPoints = [{ x: 500, y: 500 }, { x: 950, y: 950 }, { x: 960, y: 50 }];
    const match = createMatch({ arena: openArena(1000, spawnPoints), balance: zoneBalance, playerIds: ['in', 'out1', 'out2'], seed: 'z' });
    spawnPoints.forEach((p, i) => Object.assign([...match.players.values()][i]!, p));
    expect(zoneStartRadius(1000) * 0.1).toBeLessThan(450);

    for (let i = 0; i < zoneBalance.tickRate; i++) stepMatch(match, dt);
    expect(match.players.get('in')!.health).toBe(100);
    expect(match.players.get('out1')!.health).toBe(50);

    const events = [];
    for (let i = 0; i < zoneBalance.tickRate; i++) events.push(stepMatch(match, dt));
    const kos = events.flatMap((e) => e.knockOuts);
    expect(kos.map((k) => k.byId)).toEqual([undefined, undefined]);
    // Same tick: both share the best placement of the tie group (1 left + 1).
    expect(kos.map((k) => [k.playerId, k.placement])).toEqual([['out1', 2], ['out2', 2]]);
    expect(match.players.get('out1')!.placement).toBe(2);
    expect(match.players.get('out2')!.placement).toBe(2);
    expect(match).toMatchObject({ ended: true, winnerId: 'in' });
    expect(match.players.get('in')!.placement).toBe(1);
  });

  it('same-tick knock-outs share a placement regardless of join order', () => {
    const zoneBalance = testBalance({
      zoneDamageIntervalMs: 1000,
      zoneStages: [{ waitSeconds: 0, shrinkSeconds: 1, endRadiusFraction: 0.1, damagePerSecond: 50 }]
    });
    const spawnPoints = [{ x: 950, y: 950 }, { x: 500, y: 500 }, { x: 510, y: 500 }, { x: 960, y: 50 }];
    const ids = ['out1', 'in1', 'in2', 'out2'];
    const match = createMatch({ arena: openArena(1000, spawnPoints), balance: zoneBalance, playerIds: ids, seed: 'z4' });
    spawnPoints.forEach((p, i) => Object.assign([...match.players.values()][i]!, p));
    for (let i = 0; i < 2 * zoneBalance.tickRate; i++) stepMatch(match, dt);
    // 2 still in after the tick: both tied players are 3rd.
    expect(match.players.get('out1')!.placement).toBe(3);
    expect(match.players.get('out2')!.placement).toBe(3);
    expect(match.ended).toBe(false);
  });

  it('everyone left knocked out on the same tick is a draw: no winner, shared first place', () => {
    const zoneBalance = testBalance({
      zoneDamageIntervalMs: 1000,
      zoneStages: [{ waitSeconds: 0, shrinkSeconds: 1, endRadiusFraction: 0.1, damagePerSecond: 50 }]
    });
    const spawnPoints = [{ x: 950, y: 950 }, { x: 960, y: 50 }];
    const match = createMatch({ arena: openArena(1000, spawnPoints), balance: zoneBalance, playerIds: ['a', 'b'], seed: 'draw' });
    spawnPoints.forEach((p, i) => Object.assign([...match.players.values()][i]!, p));
    const events = [];
    for (let i = 0; i < 2 * zoneBalance.tickRate && !match.ended; i++) events.push(stepMatch(match, dt));
    const kos = events.flatMap((e) => e.knockOuts);
    expect(kos.map((k) => [k.playerId, k.placement])).toEqual([['a', 1], ['b', 1]]);
    expect(match).toMatchObject({ ended: true, winnerId: undefined });
    expect(match.players.get('a')).toMatchObject({ alive: false, placement: 1 });
    expect(match.players.get('b')).toMatchObject({ alive: false, placement: 1 });
  });

  it('stops advancing once ended', () => {
    const match = duel();
    knockOut(match, 'b');
    expect(resolveWinCondition(match)).toBe(true);
    const time = match.timeMs;
    expect(stepMatch(match, dt).ended).toBe(true);
    expect(match.timeMs).toBe(time);
  });
});

describe('knockOut', () => {
  it('assigns placements in reverse knock-out order and is idempotent', () => {
    const match = duel(['c', 'd']);
    expect(knockOut(match, 'c', 'a')!.placement).toBe(4);
    expect(knockOut(match, 'c', 'a')).toBeUndefined();
    expect(knockOut(match, 'd')!.placement).toBe(3);
    expect(match.players.get('a')!.kills).toBe(1);
    expect(resolveWinCondition(match)).toBe(false);
  });

  it('gives no credit for a self knock-out or an unknown thrower', () => {
    const match = duel();
    expect(knockOut(match, 'a', 'a')!.byId).toBeUndefined();
    expect(match.players.get('a')!.kills).toBe(0);
  });
});

describe('checkWinCondition', () => {
  it('ends with no winner when nobody is left', () => {
    const match = duel();
    for (const p of match.players.values()) p.alive = false;
    expect(checkWinCondition(match.players.values())).toEqual({ ended: true, winnerId: undefined });
  });

  it('ends with the single player left as the winner', () => {
    const match = duel(['c']);
    knockOut(match, 'b');
    expect(checkWinCondition(match.players.values())).toEqual({ ended: false, winnerId: undefined });
    knockOut(match, 'c');
    expect(checkWinCondition(match.players.values())).toEqual({ ended: true, winnerId: 'a' });
    expect(resolveWinCondition(match)).toBe(true);
    expect(match.winnerId).toBe('a');
    expect([...match.players.values()].map((p) => [p.id, p.placement])).toEqual([['a', 1], ['b', 3], ['c', 2]]);
  });
});
