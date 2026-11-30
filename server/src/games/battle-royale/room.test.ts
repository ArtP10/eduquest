import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { matchMaker } from '@colyseus/core';
import { Client as ColyseusClient, type Room as ColyseusRoom } from '@colyseus/sdk';
import type { Quiz } from '@eduquest/shared/platform/quiz';
import { createRoomDirectory } from '../../platform/rooms.js';
import type { PlatformServices } from '../../platform/services.js';
import { createBalance } from './balance.js';
import type { Arena } from './map/arena.js';
import { BR_JOIN_ERROR, getSessionStatus } from './room.js';
import { stepMatch, type MatchSim } from './sim/match.js';
import { attachBattleRoyaleTransport, BR_HTTP_PREFIX, BR_ROOM_NAME, type BattleRoyaleTransport } from './transport.js';

// Integration: real Colyseus server on an ephemeral port, real SDK clients.
// A small open arena keeps every spawn within mudball range of the others so
// combat can be driven from the client side.

const CLIENT_ORIGIN = 'http://client.test';

const quiz: Quiz = {
  id: 'quiz-1',
  title: 'Planets',
  questions: [{ text: 'Largest planet?', choices: ['Mars', 'Jupiter', 'Venus', 'Earth'], correctIndex: 1, seconds: 15 }]
};

const verifyToken = vi.fn(async (token: string) => (token === 'good-token' ? { userId: 'user-1' } : null));
const platform: PlatformServices = {
  auth: { verifyToken },
  quizzes: { getForPlay: async (quizId) => (quizId === quiz.id ? quiz : null) },
  matches: {
    persist: async () => {
      throw new Error('not used yet');
    },
    getQuizGlobalStats: async () => null
  }
};

const balance = {
  ...createBalance(),
  reconnectGraceSeconds: 1,
  // No zone pressure during these tests.
  zoneStages: [{ waitSeconds: 3600, shrinkSeconds: 1, endRadiusFraction: 1, damagePerSecond: 10 }]
};
const arena: Arena = {
  size: 1000,
  obstacles: [],
  spawnPoints: Array.from({ length: 32 }, (_, i) => ({
    x: Math.round(500 + 150 * Math.cos((i / 32) * 2 * Math.PI)),
    y: Math.round(500 + 150 * Math.sin((i / 32) * 2 * Math.PI))
  }))
};

const tickMs = 1000 / balance.tickRate;

/** Fault injection: the simulation step throws for matches with one of these players. */
const faultySessions = new Set<string>();
function step(match: MatchSim, dtSeconds: number) {
  for (const id of match.players.keys()) if (faultySessions.has(id)) throw new Error('injected step failure');
  return stepMatch(match, dtSeconds);
}

const rooms = createRoomDirectory({ baseUrl: CLIENT_ORIGIN });
const httpServer = createServer((_req, res) => {
  res.statusCode = 404;
  res.end();
});
let transport: BattleRoyaleTransport;
let endpoint: string;
const open: ColyseusRoom[] = [];

function waitFor(predicate: () => boolean, timeoutMs = 4000): Promise<void> {
  const started = Date.now();
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) return reject(new Error('waitFor timed out'));
      setTimeout(tick, 10);
    };
    tick();
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function track(room: ColyseusRoom): ColyseusRoom {
  // Tests drive drops/reconnects explicitly.
  room.reconnection.enabled = false;
  open.push(room);
  return room;
}

async function createRoom(options: Record<string, unknown> = {}): Promise<ColyseusRoom> {
  const room = track(await new ColyseusClient(endpoint).create(BR_ROOM_NAME, { displayName: 'Host', quizId: quiz.id, ...options }));
  await waitFor(() => !!room.state?.code && room.state.players?.size === 1);
  return room;
}

async function join(host: ColyseusRoom, displayName: string, options: Record<string, unknown> = {}): Promise<ColyseusRoom> {
  return track(await new ColyseusClient(endpoint).joinById(host.roomId, { displayName, ...options }));
}

async function lobbyWith(count: number): Promise<ColyseusRoom[]> {
  const host = await createRoom();
  const all = [host];
  for (let i = 1; i < count; i++) all.push(await join(host, `Player ${i}`));
  await waitFor(() => all.every((r) => r.state?.players?.size === count));
  return all;
}

async function start(host: ColyseusRoom): Promise<void> {
  host.send('start');
  await waitFor(() => host.state.phase === 'playing');
}

function me(room: ColyseusRoom) {
  return room.state.players.get(room.sessionId);
}

/** Throws a mudball from `from` straight at `target` and waits for the hit to sync. */
async function hit(from: ColyseusRoom, target: ColyseusRoom): Promise<void> {
  const self = me(from);
  const other = me(target);
  const health = other.health;
  from.send('attack', { aimX: other.x - self.x, aimY: other.y - self.y });
  await waitFor(() => other.health < health || !other.alive);
  // Let the throw cooldown pass.
  await sleep(balance.throwCooldownMs + 50);
}

beforeAll(async () => {
  transport = attachBattleRoyaleTransport({ httpServer, rooms, platform, clientOrigin: CLIENT_ORIGIN }, { balance, arena, step });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  endpoint = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}${BR_HTTP_PREFIX}`;
  await transport.ready;
});

afterAll(async () => {
  await Promise.all(open.map((room) => room.leave().catch(() => undefined)));
  await transport.shutdown();
  httpServer.closeAllConnections();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

async function leaveAll(list: ColyseusRoom[]): Promise<void> {
  await Promise.all(list.map((room) => room.leave().catch(() => undefined)));
}

describe('battle royale room: creation and lobby', () => {
  it('rejects creation when the quiz cannot be loaded or no name is given', async () => {
    const client = new ColyseusClient(endpoint);
    await expect(client.create(BR_ROOM_NAME, { displayName: 'Host', quizId: 'missing' })).rejects.toThrow(BR_JOIN_ERROR.quizNotFound);
    await expect(client.create(BR_ROOM_NAME, { displayName: 'Host' })).rejects.toThrow(BR_JOIN_ERROR.quizRequired);
    await expect(client.create(BR_ROOM_NAME, { displayName: '   ', quizId: quiz.id })).rejects.toThrow(BR_JOIN_ERROR.displayNameRequired);
  });

  it('creates a lobby registered in the directory, with the creator as host', async () => {
    const host = await createRoom({ displayName: '  Ana  ' });
    const entry = rooms.get(host.state.code)!;
    expect(entry).toMatchObject({ gameId: 'battle-royale', sessionRef: host.roomId, quizId: quiz.id });
    expect(getSessionStatus(host.roomId)).toBe('lobby');
    expect(host.state).toMatchObject({ phase: 'lobby', hostId: host.sessionId, quizId: quiz.id, quizTitle: 'Planets', playerCount: 1 });
    expect(me(host)).toMatchObject({ name: 'Ana', health: balance.maxHealth, ammo: balance.startAmmo, alive: true });

    await host.leave();
    await waitFor(() => rooms.get(entry.code) === undefined);
    expect(getSessionStatus(host.roomId)).toBeUndefined();
  });

  it('is private: only the room id from the code lookup gets into a lobby', async () => {
    const host = await createRoom();
    const [listing] = await matchMaker.query({ roomId: host.roomId });
    expect(listing?.private).toBe(true);

    // By room name, without the room id: never lands in the existing lobby.
    const client = new ColyseusClient(endpoint);
    await expect(client.join(BR_ROOM_NAME, { displayName: 'Sneak' })).rejects.toThrow();
    await expect(client.joinOrCreate(BR_ROOM_NAME, { displayName: 'Sneak' })).rejects.toThrow(BR_JOIN_ERROR.quizRequired);
    const other = track(await client.joinOrCreate(BR_ROOM_NAME, { displayName: 'Sneak', quizId: quiz.id }));
    expect(other.roomId).not.toBe(host.roomId);

    // The raw matchmaking HTTP route behaves the same.
    const res = await fetch(`${endpoint}/matchmake/join/${BR_ROOM_NAME}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ displayName: 'Sneak' })
    });
    const body = (await res.json()) as { roomId?: string; error?: string };
    expect(res.status).toBeGreaterThanOrEqual(400);
    expect(body.roomId).toBeUndefined();

    await sleep(100);
    expect(host.state.players.size).toBe(1);

    // The code lookup + joinById still works for guests.
    const lookup = await fetch(`${endpoint}/rooms/${host.state.code}`);
    const { roomId } = (await lookup.json()) as { roomId: string };
    expect(roomId).toBe(host.roomId);
    const guest = track(await new ColyseusClient(endpoint).joinById(roomId, { displayName: 'Guest' }));
    await waitFor(() => host.state.players.size === 2);
    await leaveAll([host, guest, other]);
  });

  it('requires a display name to join; an invalid token joins as a guest; a valid one is verified', async () => {
    const host = await createRoom();
    await expect(join(host, '')).rejects.toThrow(BR_JOIN_ERROR.displayNameRequired);
    const guest = await join(host, 'Guest', { authToken: 'bad-token' });
    const member = await join(host, 'Member', { authToken: 'good-token' });
    expect(verifyToken).toHaveBeenCalledWith('bad-token');
    expect(verifyToken).toHaveBeenCalledWith('good-token');
    // An oversized token is never verified: joins as a guest.
    const huge = 'x'.repeat(5000);
    const big = await join(host, 'Big', { authToken: huge });
    expect(verifyToken).not.toHaveBeenCalledWith(huge);
    // Zero-width-only names are rejected like blank ones.
    await expect(join(host, '​‍﻿')).rejects.toThrow(BR_JOIN_ERROR.displayNameRequired);
    await waitFor(() => host.state.players.size === 4);
    expect(guest.state.players.get(member.sessionId).name).toBe('Member');
    await leaveAll([host, guest, member, big]);
  });

  it('only the host can start, and only with at least 2 players', async () => {
    const host = await createRoom();
    const rejections: unknown[] = [];
    host.onMessage('rejected', (m) => rejections.push(m));
    host.send('start');
    await waitFor(() => rejections.length === 1);
    expect(rejections[0]).toEqual({ type: 'start', reason: 'not-enough-players' });
    expect(host.state.phase).toBe('lobby');

    const guest = await join(host, 'Guest');
    const guestRejections: unknown[] = [];
    guest.onMessage('rejected', (m) => guestRejections.push(m));
    guest.send('start');
    await waitFor(() => guestRejections.length === 1);
    expect(guestRejections[0]).toEqual({ type: 'start', reason: 'not-host' });
    expect(host.state.phase).toBe('lobby');

    await start(host);
    expect(getSessionStatus(host.roomId)).toBe('playing');
    await leaveAll([host, guest]);
  });

  it('hands the host role to the next player when the host leaves the lobby', async () => {
    const [host, second, third] = await lobbyWith(3);
    await host!.leave();
    await waitFor(() => second!.state.players.size === 2);
    expect(second!.state.hostId).toBe(second!.sessionId);
    await leaveAll([second!, third!]);
  });

  it('rejects joining once the match has started', async () => {
    const [host, guest] = await lobbyWith(2);
    await start(host!);
    await expect(join(host!, 'Late')).rejects.toThrow(BR_JOIN_ERROR.notInLobby);
    await leaveAll([host!, guest!]);
  });

  it('accepts 30 players, rejects the 31st as full, and spawns all 30 apart', async () => {
    const all = await lobbyWith(balance.maxPlayers);
    const host = all[0]!;
    expect(host.state.playerCount).toBe(30);
    await expect(join(host, 'Thirty-first')).rejects.toThrow(BR_JOIN_ERROR.roomFull);

    await start(host);
    await waitFor(() => host.state.timeMs > 0);
    const spots = new Set([...host.state.players.values()].map((p: { x: number; y: number }) => `${p.x},${p.y}`));
    expect(spots.size).toBe(30);
    await leaveAll(all);
  }, 30_000);
});

describe('battle royale room: simulation', () => {
  it('moves a player from inputs and ignores client-sent state', async () => {
    const [host, guest] = await lobbyWith(2);
    await start(host!);
    const before = { x: me(host!).x, y: me(host!).y };
    // Smuggled state fields must be ignored; only the direction counts.
    host!.send('move', { x: 0, y: -1, health: 1, ammo: 99, posX: 0, alive: false });
    host!.send('setHealth', { health: 1 });
    await waitFor(() => me(host!).y < before.y - 20);
    host!.send('move', { x: 0, y: 0 });
    expect(me(host!).x).toBe(before.x);
    expect(me(host!)).toMatchObject({ health: balance.maxHealth, ammo: balance.startAmmo, alive: true });

    // Malformed inputs are treated as "no input".
    await sleep(100);
    const stopped = { x: me(host!).x, y: me(host!).y };
    host!.send('move', { x: Number.NaN, y: 'up' });
    host!.send('move', 'garbage');
    await sleep(200);
    expect({ x: me(host!).x, y: me(host!).y }).toEqual(stopped);
    await leaveAll([host!, guest!]);
  });

  it('a mudball hit costs one heart; throws on later ticks inside the cooldown are ignored', async () => {
    const [host, guest] = await lobbyWith(2);
    await start(host!);
    const aim = () => ({ aimX: me(guest!).x - me(host!).x, aimY: me(guest!).y - me(host!).y });

    const t0 = host!.state.timeMs; // the first throw runs at or after this match time
    host!.send('attack', aim());
    await waitFor(() => me(host!).ammo === balance.startAmmo - 1);
    // Throw again, each time at least two ticks after the previous one, while
    // still well inside the cooldown (margin for patch lag and the next tick).
    let spam = 0;
    while (host!.state.timeMs < t0 + balance.throwCooldownMs - 3 * tickMs) {
      const sentAt = host!.state.timeMs;
      host!.send('attack', aim());
      spam++;
      await waitFor(() => host!.state.timeMs >= sentAt + 2 * tickMs);
    }
    expect(spam).toBeGreaterThanOrEqual(2);
    await waitFor(() => me(guest!).health < balance.maxHealth);
    await sleep(300); // any further mudball would have landed by now
    expect(me(guest!).health).toBe(balance.maxHealth - balance.heartHp);
    expect(me(host!).ammo).toBe(balance.startAmmo - 1);

    // After the cooldown a throw lands again.
    await waitFor(() => host!.state.timeMs >= t0 + balance.throwCooldownMs + 2 * tickMs);
    host!.send('attack', aim());
    await waitFor(() => me(guest!).health === balance.maxHealth - 2 * balance.heartHp);
    expect(me(host!).ammo).toBe(balance.startAmmo - 2);
    await leaveAll([host!, guest!]);
  });

  it('five hits knock out; the last player standing wins and the match ends', async () => {
    const [host, guest] = await lobbyWith(2);
    await start(host!);
    for (let i = 0; i < 5; i++) await hit(host!, guest!);
    await waitFor(() => host!.state.phase === 'ended');
    expect(me(guest!)).toMatchObject({ alive: false, health: 0, placement: 2 });
    expect(me(host!)).toMatchObject({ alive: true, kills: 1, placement: 1 });
    expect(host!.state.winnerId).toBe(host!.sessionId);
    expect(getSessionStatus(host!.roomId)).toBe('ended');
    await leaveAll([host!, guest!]);
  }, 15_000);

  it('a knocked-out player cannot act while the match goes on', async () => {
    const [host, guest, third] = await lobbyWith(3);
    await start(host!);
    // Spawns are on a circle; walking the third player outward keeps them
    // clear of the line between the other two.
    const out = { x: me(third!).x - arena.size / 2, y: me(third!).y - arena.size / 2 };
    third!.send('move', out);
    await sleep(300);
    third!.send('move', { x: 0, y: 0 });
    await sleep(100);

    for (let i = 0; i < 5; i++) await hit(host!, guest!);
    expect(me(guest!)).toMatchObject({ alive: false, placement: 3 });
    expect(host!.state.phase).toBe('playing');

    const pos = { x: me(guest!).x, y: me(guest!).y };
    guest!.send('move', { x: 1, y: 0 });
    guest!.send('attack', { aimX: me(host!).x - pos.x, aimY: me(host!).y - pos.y });
    await sleep(200);
    expect({ x: me(guest!).x, y: me(guest!).y }).toEqual(pos);
    expect(me(guest!).ammo).toBe(balance.startAmmo);
    expect(host!.state.projectiles.size).toBe(0);
    expect(me(host!).health).toBe(balance.maxHealth);
    expect(host!.state.phase).toBe('playing');
    await leaveAll([host!, guest!, third!]);
  }, 15_000);

  it('a simulation error ends the match and leaves the process serving', async () => {
    const errors = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const uncaught = vi.fn();
    process.on('uncaughtException', uncaught);
    try {
      const [host, guest] = await lobbyWith(2);
      await start(host!);
      faultySessions.add(host!.sessionId);
      await waitFor(() => host!.state.phase === 'ended');
      expect(getSessionStatus(host!.roomId)).toBe('ended');
      await sleep(200); // the loop is stopped: no further errors
      const logged = errors.mock.calls.filter((args) => String(args[0]).includes(host!.state.code));
      expect(logged).toHaveLength(1);
      expect(uncaught).not.toHaveBeenCalled();

      // Other rooms keep working.
      const next = await createRoom();
      const nextGuest = await join(next, 'Guest');
      await start(next);
      await waitFor(() => next.state.timeMs > 0);
      await leaveAll([host!, guest!, next, nextGuest]);
    } finally {
      faultySessions.clear();
      process.off('uncaughtException', uncaught);
      errors.mockRestore();
    }
  });
});

describe('battle royale room: disconnects', () => {
  it('a player who reconnects within the grace period stays in the match', async () => {
    const [host, guest] = await lobbyWith(2);
    await start(host!);
    const token = guest!.reconnectionToken;
    const sessionId = guest!.sessionId;
    await guest!.leave(false);
    await waitFor(() => host!.state.players.get(sessionId).connected === false);
    const back = track(await new ColyseusClient(endpoint).reconnect(token));
    expect(back.sessionId).toBe(sessionId);
    await waitFor(() => host!.state.players.get(sessionId).connected === true);
    await sleep(balance.reconnectGraceSeconds * 1000 + 300);
    expect(host!.state.players.get(sessionId).alive).toBe(true);
    expect(host!.state.phase).toBe('playing');
    await leaveAll([host!, back]);
  }, 10_000);

  it('a player who does not return is knocked out after the grace period', async () => {
    const [host, guest, third] = await lobbyWith(3);
    await start(host!);
    const sessionId = guest!.sessionId;
    await guest!.leave(false);
    await waitFor(() => host!.state.players.get(sessionId).connected === false);
    expect(host!.state.players.get(sessionId).alive).toBe(true);
    await waitFor(() => host!.state.players.get(sessionId).alive === false, balance.reconnectGraceSeconds * 1000 + 2000);
    expect(host!.state.players.get(sessionId).placement).toBe(3);
    expect(host!.state.phase).toBe('playing');

    // A consented leave mid-match knocks out at once; one player left wins.
    await third!.leave();
    await waitFor(() => host!.state.phase === 'ended');
    expect(host!.state.winnerId).toBe(host!.sessionId);
    expect(me(host!).placement).toBe(1);
    await leaveAll([host!]);
  }, 10_000);
});
