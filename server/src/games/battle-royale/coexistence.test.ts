import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { io as ioClient, type Socket } from 'socket.io-client';
import { Client as ColyseusClient, type Room as ColyseusRoom } from '@colyseus/sdk';
import { createRoomDirectory } from '../../platform/rooms.js';
import { createGameRegistry } from '../../platform/games.js';
import { createRoomLookupRouter } from '../../platform/rooms-routes.js';
import type { PlatformServices } from '../../platform/services.js';
import { jumperGame } from '../jumper/index.js';
import { battleRoyaleGame, getBattleRoyaleTransport } from './index.js';
import { BR_HTTP_PREFIX, BR_ROOM_NAME } from './transport.js';

// Spike (tasks 1.3/1.4): Jumper's Socket.IO server and the battle royale's
// Colyseus server on ONE http.Server, wired exactly like server/src/index.ts.

const CLIENT_ORIGIN = 'http://client.test';

const platform: PlatformServices = {
  auth: { verifyToken: async () => null },
  // The battle royale refuses to create a room without a playable quiz.
  quizzes: {
    getForPlay: async (quizId) => ({
      id: quizId,
      title: 'Stub quiz',
      questions: [{ text: 'Q?', choices: ['a', 'b', 'c', 'd'], correctIndex: 0, seconds: 10 }]
    })
  },
  matches: {
    persist: async () => {
      throw new Error('not used');
    },
    getQuizGlobalStats: async () => null
  }
};

const rooms = createRoomDirectory({ baseUrl: CLIENT_ORIGIN });
const games = createGameRegistry([jumperGame, battleRoyaleGame]);

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json());
// Stands in for a platform REST route: proves JSON bodies still reach Express.
app.post('/echo', (req, res) => {
  res.json({ received: req.body });
});
app.use(createRoomLookupRouter({ rooms, games }));

const httpServer = createServer(app);
games.attachAll({ httpServer, rooms, platform, clientOrigin: CLIENT_ORIGIN });

let baseUrl: string;
let jumperSocket: Socket | undefined;
const colyseusRooms: ColyseusRoom[] = [];

function waitFor(predicate: () => boolean, timeoutMs = 3000): Promise<void> {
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

beforeAll(async () => {
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  baseUrl = `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`;
  await getBattleRoyaleTransport()!.ready;
});

afterAll(async () => {
  jumperSocket?.disconnect();
  await Promise.all(colyseusRooms.map((room) => room.leave().catch(() => undefined)));
  await getBattleRoyaleTransport()?.shutdown();
  httpServer.closeAllConnections();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
});

describe('battle royale + Jumper on one HTTP server', () => {
  it('leaves platform REST routes and their CORS untouched', async () => {
    const echo = await fetch(`${baseUrl}/echo`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
      body: JSON.stringify({ hello: 'world' })
    });
    expect(echo.status).toBe(200);
    expect(echo.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN);
    expect(await echo.json()).toEqual({ received: { hello: 'world' } });

    // Preflight on a platform route is answered by the platform's `cors`, not Colyseus.
    const preflight = await fetch(`${baseUrl}/echo`, {
      method: 'OPTIONS',
      headers: { Origin: CLIENT_ORIGIN, 'Access-Control-Request-Method': 'POST' }
    });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN);
    expect(preflight.headers.get('access-control-max-age')).toBeNull();

    expect((await fetch(`${baseUrl}/rooms/ZZZZZZ`)).status).toBe(404);
    // Colyseus adds no `GET /` and no healthcheck to the platform app.
    expect((await fetch(`${baseUrl}/`)).status).toBe(404);
    expect((await fetch(`${baseUrl}/__healthcheck`)).status).toBe(404);
    // Unclaimed paths under the BR prefix fall through to the platform 404.
    expect((await fetch(`${baseUrl}${BR_HTTP_PREFIX}/nope`)).status).toBe(404);
  });

  it('connects a Socket.IO client to /jumper over websocket', async () => {
    jumperSocket = ioClient(`${baseUrl}/jumper`, { transports: ['websocket'], forceNew: true });
    await new Promise<void>((resolve, reject) => {
      jumperSocket!.once('connect', resolve);
      jumperSocket!.once('connect_error', reject);
    });
    expect(jumperSocket.connected).toBe(true);
  });

  it('answers matchmaking preflight with the client origin', async () => {
    const res = await fetch(`${baseUrl}${BR_HTTP_PREFIX}/matchmake/create/${BR_ROOM_NAME}`, {
      method: 'OPTIONS',
      headers: { Origin: CLIENT_ORIGIN, 'Access-Control-Request-Method': 'POST' }
    });
    expect(res.status).toBe(204);
    expect(res.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN);
    expect(res.headers.get('access-control-allow-credentials')).toBe('true');
  });

  // Regression: browsers enforce CORS on the real POST, not just the preflight
  // (Node clients do not), and the matchmaker only added headers to the latter.
  it('adds CORS headers to the real matchmaking POST, on success and on errors', async () => {
    const post = (body: unknown) =>
      fetch(`${baseUrl}${BR_HTTP_PREFIX}/matchmake/create/${BR_ROOM_NAME}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: CLIENT_ORIGIN },
        body: JSON.stringify(body)
      });

    const rejected = await post({ quizId: 'sample' }); // no displayName: the room refuses to be created
    expect(rejected.ok).toBe(false);
    expect(rejected.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN);
    expect(rejected.headers.get('access-control-allow-credentials')).toBe('true');

    const created = await post({ displayName: 'CorsProbe', quizId: 'sample' });
    expect(created.status).toBe(200);
    expect(created.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN);
    expect(created.headers.get('access-control-allow-credentials')).toBe('true');
    expect(created.headers.get('vary')).toContain('Origin');
  });

  it('creates a room registered in the directory and joins it by code', async () => {
    const colyseus = new ColyseusClient(`${baseUrl}${BR_HTTP_PREFIX}`);
    const host = await colyseus.create(BR_ROOM_NAME, { displayName: 'Host', quizId: 'sample' });
    colyseusRooms.push(host);
    await waitFor(() => typeof host.state?.code === 'string' && host.state.code.length > 0);
    const code: string = host.state.code;

    // Platform directory: game-agnostic lookup.
    const lookup = await fetch(`${baseUrl}/rooms/${code}`);
    expect(await lookup.json()).toEqual({ code, gameId: 'battle-royale', status: 'lobby' });
    expect(rooms.get(code)).toMatchObject({
      gameId: 'battle-royale',
      sessionRef: host.roomId,
      inviteLink: `${CLIENT_ORIGIN}/join/${code}`
    });

    // BR-owned resolver: code -> Colyseus room id.
    const resolved = await fetch(`${baseUrl}${BR_HTTP_PREFIX}/rooms/${code.toLowerCase()}`, {
      headers: { Origin: CLIENT_ORIGIN }
    });
    expect(resolved.status).toBe(200);
    expect(resolved.headers.get('access-control-allow-origin')).toBe(CLIENT_ORIGIN);
    const { roomId } = (await resolved.json()) as { roomId: string };
    expect(roomId).toBe(host.roomId);

    const guest = await new ColyseusClient(`${baseUrl}${BR_HTTP_PREFIX}`).joinById(roomId, { displayName: 'Guest' });
    colyseusRooms.push(guest);
    await waitFor(() => host.state.playerCount === 2 && guest.state?.playerCount === 2);
    expect(guest.state.code).toBe(code);
  });

  it('keeps both transports alive past engine.io destroyUpgradeTimeout', async () => {
    await new Promise((resolve) => setTimeout(resolve, 1300));
    expect(jumperSocket?.connected).toBe(true);
    const room = colyseusRooms[0]!;
    const pong = new Promise<unknown>((resolve) => room.onMessage('pong', resolve));
    room.send('ping', { n: 1 });
    expect(await pong).toEqual({ n: 1 });
  });

  it('removes the directory entry when the room is disposed', async () => {
    const code: string = colyseusRooms[0]!.state.code;
    await Promise.all(colyseusRooms.splice(0).map((room) => room.leave()));
    await waitFor(() => rooms.get(code) === undefined);
    expect((await fetch(`${baseUrl}/rooms/${code}`)).status).toBe(404);
    expect((await fetch(`${baseUrl}${BR_HTTP_PREFIX}/rooms/${code}`)).status).toBe(404);
  });

  it('rejects an unknown code on the BR resolver', async () => {
    const res = await fetch(`${baseUrl}${BR_HTTP_PREFIX}/rooms/ZZZZZZ`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Room not found.' });
  });
});
