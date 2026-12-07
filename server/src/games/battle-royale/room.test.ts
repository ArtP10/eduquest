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
/** A 1 s question, for timeouts. */
const fastQuiz: Quiz = {
  id: 'quiz-fast',
  title: 'Quick',
  questions: [{ text: 'Red planet?', choices: ['Venus', 'Earth', 'Mars', 'Saturn'], correctIndex: 2, seconds: 1 }]
};
/**
 * A 30 s question, for tests that keep a question open through a sequence of
 * hits (each hit waits out the throw cooldown), so the window never depends
 * on load.
 */
const longQuiz: Quiz = {
  id: 'quiz-long',
  title: 'Long',
  questions: [{ text: 'Closest star?', choices: ['Sirius', 'Vega', 'Rigel', 'The Sun'], correctIndex: 3, seconds: 30 }]
};
const quizzes = new Map([quiz, fastQuiz, longQuiz].map((q) => [q.id, q]));

const verifyToken = vi.fn(async (token: string) => (token === 'good-token' ? { userId: 'user-1' } : null));
const platform: PlatformServices = {
  auth: { verifyToken },
  quizzes: { getForPlay: async (quizId) => quizzes.get(quizId) ?? null },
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
  zoneStages: [{ waitSeconds: 3600, shrinkSeconds: 1, endRadiusFraction: 1, damagePerSecond: 10 }],
  // Keeps the timeout test short (production minimum is 3 s; the clamp is unit-tested in sim/chests.test.ts).
  minQuestionSeconds: 1,
  // Loot is always ammo here so its effect can be asserted (weights are unit-tested in sim/loot.test.ts).
  lootWeights: { ammo: 1, health: 0, speed: 0 }
};
const ring = (radius: number) =>
  Array.from({ length: 32 }, (_, i) => ({
    x: Math.round(500 + radius * Math.cos((i / 32) * 2 * Math.PI)),
    y: Math.round(500 + radius * Math.sin((i / 32) * 2 * Math.PI))
  }));
const arena: Arena = {
  size: 1000,
  // In a corner, away from the spawn ring and every mudball path between spawns.
  obstacles: [{ kind: 'rock', x: 10, y: 20, w: 100, h: 80 }],
  spawnPoints: ring(150),
  // One chest 40 px outside every spawn point.
  chestPositions: ring(190)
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

function waitFor(predicate: () => boolean, timeoutMs = 4000, describe?: () => string): Promise<void> {
  const started = Date.now();
  // Created here so the stack points at the caller, not the timer.
  const timeout = new Error('waitFor timed out');
  return new Promise((resolve, reject) => {
    const tick = () => {
      if (predicate()) return resolve();
      if (Date.now() - started > timeoutMs) {
        if (describe) timeout.message += `: ${describe()}`;
        return reject(timeout);
      }
      setTimeout(tick, 10);
    };
    tick();
  });
}

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Waits until the room's match clock has advanced by `ticks` ticks. Use it
 * instead of a fixed sleep for "nothing else happens" checks and cooldowns:
 * under load match time can fall behind wall time. Returns at once if the
 * match is not running (its clock is stopped).
 */
async function waitTicks(room: ColyseusRoom, ticks: number): Promise<void> {
  const from = room.state.timeMs;
  await waitFor(() => room.state.phase !== 'playing' || room.state.timeMs >= from + ticks * tickMs, 8000);
}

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

async function lobbyWith(count: number, options: Record<string, unknown> = {}): Promise<ColyseusRoom[]> {
  const host = await createRoom(options);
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

/**
 * Beyond this distance from the center a player can't be touched by a
 * mudball thrown between two spawn points: every such path is a chord of the
 * spawn ring (radius 150), which stays inside it.
 */
const CLEAR_OF_FIRE_RADIUS = 150 + balance.playerRadius + balance.mudballRadius + 10;

/**
 * Walks a bystander radially out of the spawn ring and stops it there. Needed
 * before any `hit()` in a match with 3+ players: spawns are shuffled and only
 * ~29 px apart, so a third player next to the thrower or the target can take
 * the mudball instead (about 5% of layouts).
 */
async function stepAside(room: ColyseusRoom): Promise<void> {
  const center = arena.size / 2;
  const fromCenter = () => Math.hypot(me(room).x - center, me(room).y - center);
  room.send('move', { x: me(room).x - center, y: me(room).y - center });
  await waitFor(() => fromCenter() >= CLEAR_OF_FIRE_RADIUS, 8000);
  room.send('move', { x: 0, y: 0 });
  await waitTicks(room, 2);
}

/** Throws a mudball from `from` straight at `target` and waits for the hit to sync. */
async function hit(from: ColyseusRoom, target: ColyseusRoom): Promise<void> {
  const self = me(from);
  const other = me(target);
  const health = other.health;
  from.send('attack', { aimX: other.x - self.x, aimY: other.y - self.y });
  await waitFor(
    () => other.health < health || !other.alive,
    4000,
    () =>
      `no hit from ${from.sessionId} on ${target.sessionId}; players ` +
      JSON.stringify([...from.state.players.values()].map((p: { id: string; x: number; y: number; health: number; alive: boolean }) => [p.id, p.x, p.y, p.health, p.alive]))
  );
  // Let the throw cooldown pass (in match time).
  await waitTicks(from, Math.ceil(balance.throwCooldownMs / tickMs) + 1);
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
    // Static map data the client needs to draw the lobby's arena and invite others.
    expect(host.state.inviteLink).toBe(entry.inviteLink);
    expect(host.state.obstacles.length).toBe(1);
    expect(host.state).toMatchObject({
      playerRadius: balance.playerRadius,
      mudballRadius: balance.mudballRadius,
      chestRange: balance.chestInteractionRange,
      maxHealth: balance.maxHealth,
      maxAmmo: balance.maxAmmo
    });
    expect(host.state.obstacles[0]).toMatchObject({ kind: 'rock', x: 10, y: 20, w: 100, h: 80 });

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
    await stepAside(third!);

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

describe('battle royale room: chests', () => {
  interface Inbox {
    question: Array<Record<string, unknown>>;
    chestResult: Array<Record<string, unknown>>;
    rejected: Array<Record<string, unknown>>;
  }

  function inbox(room: ColyseusRoom): Inbox {
    const box: Inbox = { question: [], chestResult: [], rejected: [] };
    room.onMessage('question', (m) => box.question.push(m));
    room.onMessage('chestResult', (m) => box.chestResult.push(m));
    room.onMessage('rejected', (m) => box.rejected.push(m));
    return box;
  }

  /** Every message a client receives (no specific handlers registered), for leak checks. */
  function allMessages(room: ColyseusRoom): Array<[unknown, unknown]> {
    const seen: Array<[unknown, unknown]> = [];
    room.onMessage('*', (type, m) => seen.push([type, m]));
    return seen;
  }

  interface ChestView {
    id: string;
    x: number;
    y: number;
    state: number;
  }

  const distance = (room: ColyseusRoom, c: ChestView) => Math.hypot(c.x - me(room).x, c.y - me(room).y);

  /** Closed chests sorted by distance from this player. */
  function chestsByDistance(room: ColyseusRoom): ChestView[] {
    return ([...room.state.chests.values()] as ChestView[])
      .filter((c) => c.state === 0)
      .sort((a, b) => distance(room, a) - distance(room, b));
  }

  async function openNearest(room: ColyseusRoom, box: Inbox): Promise<string> {
    const chest = chestsByDistance(room)[0]!;
    const count = box.question.length;
    room.send('openChest', { chestId: chest.id });
    await waitFor(() => box.question.length > count);
    await waitFor(() => me(room).answering === true && room.state.chests.get(chest.id).state === 1);
    return chest.id;
  }

  async function expectRejected(box: Inbox, reason: string): Promise<void> {
    await waitFor(() => box.rejected.length > 0);
    expect(box.rejected.shift()).toEqual({ type: 'openChest', reason });
  }

  it('starts with every chest closed; only the opener gets the question, with no correct index anywhere', async () => {
    const [host, guest] = await lobbyWith(2);
    const box = inbox(host!);
    const guestSeen = allMessages(guest!);
    await start(host!);
    await waitFor(() => host!.state.chests.size === arena.chestPositions!.length);
    expect(([...host!.state.chests.values()] as ChestView[]).every((c) => c.state === 0)).toBe(true);

    const chestId = await openNearest(host!, box);
    const question = box.question[0]!;
    expect(question).toEqual({
      chestId,
      text: 'Largest planet?',
      choices: ['Mars', 'Jupiter', 'Venus', 'Earth'],
      seconds: 15,
      deadline: expect.any(Number)
    });
    expect(question.deadline as number).toBeGreaterThan(host!.state.timeMs);
    expect(question.deadline as number).toBeLessThanOrEqual(host!.state.timeMs + 15_000);

    // The synced state carries only the flag and the chest state.
    await waitTicks(host!, 2);
    for (const room of [host!, guest!]) {
      const json = JSON.stringify(room.state.toJSON());
      expect(json).not.toContain('correctIndex');
      expect(json).not.toContain('Largest planet?');
      expect(json).not.toContain('Jupiter');
    }
    expect(guest!.state.players.get(host!.sessionId).answering).toBe(true);
    expect(guestSeen).toEqual([]);
    await leaveAll([host!, guest!]);
  });

  it('a correct answer gives loot (ammo here) and consumes the chest; only then is the correct index revealed', async () => {
    const [host, guest] = await lobbyWith(2);
    const box = inbox(host!);
    const guestSeen = allMessages(guest!);
    await start(host!);
    const chestId = await openNearest(host!, box);
    host!.send('answer', { chestId, choiceIndex: 1 });
    await waitFor(() => box.chestResult.length === 1);
    expect(box.chestResult[0]).toEqual({ chestId, outcome: 'correct', correctIndex: 1, loot: { kind: 'ammo', amount: balance.ammoLoot } });
    // Sent after the patch: the state already shows the loot.
    expect(me(host!)).toMatchObject({ ammo: balance.startAmmo + balance.ammoLoot, answering: false });
    expect(host!.state.chests.get(chestId).state).toBe(2);
    expect(guestSeen).toEqual([]);
    await leaveAll([host!, guest!]);
  });

  it('a wrong answer gives no loot and consumes the chest; a second answer is ignored', async () => {
    const [host, guest] = await lobbyWith(2);
    const box = inbox(host!);
    await start(host!);
    const chestId = await openNearest(host!, box);
    host!.send('answer', { chestId, choiceIndex: 3 });
    host!.send('answer', { chestId, choiceIndex: 1 });
    await waitFor(() => box.chestResult.length === 1);
    await waitTicks(host!, 4);
    expect(box.chestResult).toEqual([{ chestId, outcome: 'wrong', correctIndex: 1 }]);
    expect(me(host!)).toMatchObject({ ammo: balance.startAmmo, answering: false });
    expect(host!.state.chests.get(chestId).state).toBe(2);
    await leaveAll([host!, guest!]);
  });

  it('no answer before the time limit is a timeout: no loot, chest consumed', async () => {
    const host = await createRoom({ quizId: fastQuiz.id });
    const guest = await join(host, 'Guest');
    await waitFor(() => host.state.players.size === 2);
    const box = inbox(host);
    await start(host);
    const chestId = await openNearest(host, box);
    expect(box.question[0]).toMatchObject({ seconds: 1 });
    // Generous wall-clock bound: the 1 s limit runs on match time, which lags under load.
    await waitFor(() => box.chestResult.length === 1, 10_000);
    expect(box.chestResult[0]).toEqual({ chestId, outcome: 'timeout', correctIndex: 2 });
    expect(me(host)).toMatchObject({ ammo: balance.startAmmo, answering: false });
    expect(host.state.chests.get(chestId).state).toBe(2);
    // Too late to answer now.
    host.send('answer', { chestId, choiceIndex: 2 });
    await waitTicks(host, 3);
    expect(box.chestResult).toHaveLength(1);
    await leaveAll([host, guest]);
  });

  it('rejects out of range, locked, opened, already answering, wrong phase, malformed and knocked-out requests', async () => {
    const lobby = await createRoom();
    const lobbyBox = inbox(lobby);
    lobby.send('openChest', { chestId: 'c0' });
    await expectRejected(lobbyBox, 'not-playing');
    await leaveAll([lobby]);

    const [host, guest, third] = await lobbyWith(3);
    const box = inbox(host!);
    const guestBox = inbox(guest!);
    await start(host!);

    const far = chestsByDistance(host!).at(-1)!;
    expect(distance(host!, far)).toBeGreaterThan(balance.chestInteractionRange);
    host!.send('openChest', { chestId: far.id });
    await expectRejected(box, 'out-of-range');

    for (const bad of ['garbage', { chestId: 5 }, { chestId: 'c'.repeat(200) }, { chestId: 'nope' }, null]) {
      host!.send('openChest', bad);
      await expectRejected(box, 'chest-unavailable');
    }

    const chestId = await openNearest(host!, box);
    // Locked to the host.
    guest!.send('openChest', { chestId });
    await expectRejected(guestBox, 'chest-unavailable');
    // The host can't open another one while answering.
    const second = chestsByDistance(host!).find((c) => distance(host!, c) <= balance.chestInteractionRange)!;
    host!.send('openChest', { chestId: second.id });
    await expectRejected(box, 'already-answering');
    // Malformed answers are ignored and don't use up the answer.
    for (const bad of [{ chestId, choiceIndex: '1' }, { chestId, choiceIndex: 1.5 }, { chestId, choiceIndex: 7 }, { chestId: 'c999', choiceIndex: 1 }, 'x']) {
      host!.send('answer', bad);
    }
    await waitTicks(host!, 3);
    expect(box.chestResult).toEqual([]);
    expect(me(host!).answering).toBe(true);
    host!.send('answer', { chestId, choiceIndex: 0 });
    await waitFor(() => box.chestResult.length === 1);
    // Opened now.
    host!.send('openChest', { chestId });
    await expectRejected(box, 'chest-unavailable');
    expect(box.question).toHaveLength(1);
    expect(guestBox.question).toHaveLength(0);

    // A knocked-out player can't open chests.
    await stepAside(third!);
    for (let i = 0; i < 5; i++) await hit(host!, guest!);
    expect(me(guest!).alive).toBe(false);
    guest!.send('openChest', { chestId: chestsByDistance(guest!)[0]!.id });
    await expectRejected(guestBox, 'knocked-out');

    // A huge payload is cut off by the transport (that socket drops); the match goes on.
    third!.send('openChest', { chestId: 'x'.repeat(1_000_000) });
    await waitFor(() => host!.state.players.get(third!.sessionId).connected === false, 8000);
    await waitTicks(host!, 2);
    expect(host!.state.phase).toBe('playing');
    await leaveAll([host!, guest!, third!]);
  }, 15_000);

  it('while answering, move and attack are ignored but hits still lower health', async () => {
    const [host, guest] = await lobbyWith(2, { quizId: longQuiz.id });
    const box = inbox(host!);
    await start(host!);
    await openNearest(host!, box);
    const pos = { x: me(host!).x, y: me(host!).y };
    host!.send('move', { x: 1, y: 0 });
    host!.send('attack', { aimX: me(guest!).x - pos.x, aimY: me(guest!).y - pos.y });
    await waitTicks(host!, 6);
    expect({ x: me(host!).x, y: me(host!).y }).toEqual(pos);
    expect(me(host!).ammo).toBe(balance.startAmmo);
    expect(me(guest!).health).toBe(balance.maxHealth);

    await hit(guest!, host!);
    expect(me(host!)).toMatchObject({ health: balance.maxHealth - balance.heartHp, answering: true });
    await leaveAll([host!, guest!]);
  });

  it('knocked out while answering: the question is discarded, no loot, chest consumed', async () => {
    const [host, guest, third] = await lobbyWith(3, { quizId: longQuiz.id });
    const box = inbox(host!);
    await start(host!);
    await stepAside(third!);
    const chestId = await openNearest(host!, box);
    expect(box.question[0]).toMatchObject({ seconds: 30 });
    for (let i = 0; i < 5; i++) await hit(guest!, host!);
    await waitFor(() => box.chestResult.length === 1);
    expect(box.chestResult[0]).toEqual({ chestId, outcome: 'discarded', correctIndex: 3 });
    expect(me(host!)).toMatchObject({ alive: false, answering: false, ammo: balance.startAmmo });
    expect(host!.state.chests.get(chestId).state).toBe(2);
    // Answering after the knock-out does nothing.
    host!.send('answer', { chestId, choiceIndex: 3 });
    await waitTicks(host!, 3);
    expect(box.chestResult).toHaveLength(1);
    await leaveAll([host!, guest!, third!]);
  }, 15_000);

  it('a disconnect while answering discards the question; without a return the player is knocked out', async () => {
    const [host, guest, third] = await lobbyWith(3);
    const box = inbox(guest!);
    await start(host!);
    const chestId = await openNearest(guest!, box);
    const sessionId = guest!.sessionId;
    await guest!.leave(false);
    await waitFor(() => host!.state.players.get(sessionId).connected === false);
    await waitFor(() => host!.state.chests.get(chestId).state === 2);
    expect(host!.state.players.get(sessionId)).toMatchObject({ alive: true, answering: false, ammo: balance.startAmmo });
    await waitFor(() => host!.state.players.get(sessionId).alive === false, balance.reconnectGraceSeconds * 1000 + 2000);
    expect(host!.state.players.get(sessionId).placement).toBe(3);
    await leaveAll([host!, third!]);
  }, 10_000);

  it('a consented leave while answering consumes the chest too', async () => {
    const [host, guest, third] = await lobbyWith(3);
    const box = inbox(guest!);
    await start(host!);
    const chestId = await openNearest(guest!, box);
    const sessionId = guest!.sessionId;
    await guest!.leave();
    await waitFor(() => host!.state.players.get(sessionId).alive === false);
    expect(host!.state.chests.get(chestId).state).toBe(2);
    expect(host!.state.players.get(sessionId).answering).toBe(false);
    await leaveAll([host!, third!]);
  });
});
