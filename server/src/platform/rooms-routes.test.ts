import { describe, expect, it, beforeAll, afterAll } from 'vitest';
import express from 'express';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { createRoomDirectory } from './rooms.js';
import { createGameRegistry, type GameRoomStatus } from './games.js';
import { createRoomLookupRouter } from './rooms-routes.js';

const sessionStatus = new Map<string, GameRoomStatus>([['session-1', 'playing']]);

const rooms = createRoomDirectory({ baseUrl: 'http://client' });
const games = createGameRegistry([
  { id: 'fake', attach: () => {}, getStatus: (ref) => sessionStatus.get(ref) },
  { id: 'statusless', attach: () => {} }
]);

rooms.register({ code: 'ABC234', inviteLink: 'http://client/join/ABC234', gameId: 'fake', sessionRef: 'session-1' });
rooms.register({ code: 'STALE2', inviteLink: 'http://client/join/STALE2', gameId: 'fake', sessionRef: 'gone' });
rooms.register({ code: 'NOSTAT', inviteLink: 'http://client/join/NOSTAT', gameId: 'statusless', sessionRef: 'x' });

const app = express();
app.use(createRoomLookupRouter({ rooms, games }));
const server = createServer(app);
let baseUrl: string;

beforeAll(async () => {
  await new Promise<void>((resolve) => {
    server.listen(0, () => {
      baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
      resolve();
    });
  });
});

afterAll(() => {
  server.close();
});

describe('GET /rooms/:code', () => {
  it('returns code, gameId and the game-reported status', async () => {
    const res = await fetch(`${baseUrl}/rooms/ABC234`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ code: 'ABC234', gameId: 'fake', status: 'playing' });
  });

  it('accepts a lowercase code', async () => {
    const res = await fetch(`${baseUrl}/rooms/abc234`);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { code: string }).code).toBe('ABC234');
  });

  it('responds 404 JSON for an unknown code', async () => {
    const res = await fetch(`${baseUrl}/rooms/ZZZZZZ`);
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: 'Room not found.' });
  });

  it('responds 404 when the game no longer knows the session', async () => {
    const res = await fetch(`${baseUrl}/rooms/STALE2`);
    expect(res.status).toBe(404);
  });

  it("reports 'unknown' status for a game without getStatus", async () => {
    const res = await fetch(`${baseUrl}/rooms/NOSTAT`);
    expect(await res.json()).toEqual({ code: 'NOSTAT', gameId: 'statusless', status: 'unknown' });
  });
});

describe('createGameRegistry', () => {
  it('rejects duplicate game ids', () => {
    expect(() => createGameRegistry([{ id: 'a', attach: () => {} }, { id: 'a', attach: () => {} }])).toThrow();
  });

  it('attaches every registered game with the same context', () => {
    const attached: string[] = [];
    const registry = createGameRegistry([
      { id: 'a', attach: () => void attached.push('a') },
      { id: 'b', attach: () => void attached.push('b') }
    ]);
    registry.attachAll({} as never);
    expect(attached).toEqual(['a', 'b']);
    expect(registry.list().map((g) => g.id)).toEqual(['a', 'b']);
  });
});
