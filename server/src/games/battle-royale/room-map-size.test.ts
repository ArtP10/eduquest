import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { Client as ColyseusClient, type Room as ColyseusRoom } from '@colyseus/sdk';
import type { Quiz } from '@eduquest/shared/platform/quiz';
import { createRoomDirectory } from '../../platform/rooms.js';
import type { PlatformServices } from '../../platform/services.js';
import { BALANCE, balanceForPlayers } from './balance.js';
import { attachBattleRoyaleTransport, BR_HTTP_PREFIX, BR_ROOM_NAME, type BattleRoyaleTransport } from './transport.js';

// Integration: with no arena override, each match gets a map sized from its
// player count (balanceForPlayers + createArena), resynced at match start.

const quiz: Quiz = {
  id: 'quiz-1',
  title: 'Planets',
  questions: [{ text: 'Largest planet?', choices: ['Mars', 'Jupiter', 'Venus', 'Earth'], correctIndex: 1, seconds: 15 }]
};
const platform: PlatformServices = {
  auth: { verifyToken: async () => null },
  quizzes: { getForPlay: async () => quiz },
  matches: {
    persist: async () => {
      throw new Error('not used yet');
    },
    getQuizGlobalStats: async () => null
  }
};

const rooms = createRoomDirectory({ baseUrl: 'http://client.test' });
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

async function lobbyWith(count: number): Promise<ColyseusRoom[]> {
  const client = new ColyseusClient(endpoint);
  const host = await client.create(BR_ROOM_NAME, { displayName: 'Host', quizId: quiz.id });
  open.push(host);
  const all = [host];
  for (let i = 1; i < count; i++) {
    const guest = await new ColyseusClient(endpoint).joinById(host.roomId, { displayName: `Player ${i}` });
    open.push(guest);
    all.push(guest);
  }
  await waitFor(() => all.every((r) => r.state?.players?.size === count));
  return all;
}

beforeAll(async () => {
  transport = attachBattleRoyaleTransport({ httpServer, rooms, platform, clientOrigin: 'http://client.test' });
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

describe('battle royale room: per-match map size', () => {
  it('shows the full-lobby map, then resizes it for the players who start', async () => {
    const all = await lobbyWith(2);
    const host = all[0]!;
    expect(host.state.mapSize).toBe(BALANCE.mapSize);

    host.send('start');
    await waitFor(() => host.state.phase === 'playing');
    const expected = balanceForPlayers(BALANCE, 2);
    expect(expected.mapSize).toBeLessThan(BALANCE.mapSize);
    expect(host.state.mapSize).toBe(expected.mapSize);
    expect(host.state.chests.size).toBeGreaterThan(0);
    expect(host.state.chests.size).toBeLessThanOrEqual(expected.chestCount);
    // Everything the client draws lies inside the new map.
    host.state.obstacles.forEach((box: { x: number; y: number; w: number; h: number }) => {
      expect(box.x + box.w).toBeLessThanOrEqual(expected.mapSize);
      expect(box.y + box.h).toBeLessThanOrEqual(expected.mapSize);
    });
    host.state.chests.forEach((chest: { x: number; y: number }) => {
      expect(chest.x).toBeLessThanOrEqual(expected.mapSize);
      expect(chest.y).toBeLessThanOrEqual(expected.mapSize);
    });

    // Two players start one or two screens apart: close enough to meet, beyond mudball range.
    const [a, b] = [...host.state.players.values()] as Array<{ x: number; y: number }>;
    const distance = Math.hypot(a!.x - b!.x, a!.y - b!.y);
    expect(distance).toBeGreaterThan(BALANCE.mudballRange);
    expect(distance).toBeLessThan(2000);
    await Promise.all(all.map((room) => room.leave().catch(() => undefined)));
  });
});
