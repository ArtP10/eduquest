/**
 * Headless battle royale load test (task 1.5). NOT part of `npm test`.
 *
 *   npx tsx scripts/br-load-test.ts [--clients 30] [--seconds 10] [--hz 20] [--url http://host:port]
 *
 * Without `--url` it boots the real wiring in-process (Jumper + battle royale
 * on one http.Server, ephemeral port) and reports process CPU. Note that the
 * in-process CPU figure includes the simulated clients themselves, so it is
 * an upper bound for the server. With `--url` it targets a running server
 * and only reports network figures.
 *
 * Each client sends `move` inputs at `--hz` plus one `ping` per second (RTT).
 * Bytes are counted at the client WebSocket (payload bytes, excluding
 * WebSocket/TCP framing). Against the spike stub room there is no
 * simulation, so state patches are ~empty; rerun once task 3.4 exists to get
 * the real per-client bandwidth with moving entities and projectiles.
 */
import express from 'express';
import cors from 'cors';
import { createServer, type Server as HttpServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { parseArgs } from 'node:util';
import { Client as ColyseusClient, type Room as ColyseusRoom } from '@colyseus/sdk';
import { createRoomDirectory } from '../src/platform/rooms.js';
import { createGameRegistry } from '../src/platform/games.js';
import { createRoomLookupRouter } from '../src/platform/rooms-routes.js';
import type { PlatformServices } from '../src/platform/services.js';
import { jumperGame } from '../src/games/jumper/index.js';
import { battleRoyaleGame, getBattleRoyaleTransport } from '../src/games/battle-royale/index.js';
import { BR_HTTP_PREFIX, BR_ROOM_NAME } from '../src/games/battle-royale/transport.js';

const { values: args } = parseArgs({
  options: {
    clients: { type: 'string', default: '30' },
    seconds: { type: 'string', default: '10' },
    hz: { type: 'string', default: '20' },
    url: { type: 'string' }
  }
});
const CLIENTS = Number(args.clients);
const SECONDS = Number(args.seconds);
const HZ = Number(args.hz);

interface Meter {
  bytesIn: number;
  bytesOut: number;
  messagesIn: number;
  messagesOut: number;
  rtts: number[];
}

function byteLength(data: unknown): number {
  if (data instanceof ArrayBuffer) return data.byteLength;
  if (ArrayBuffer.isView(data)) return data.byteLength;
  if (typeof data === 'string') return Buffer.byteLength(data);
  return 0;
}

/** Counts payload bytes through the SDK connection's event/send hooks. */
function meter(room: ColyseusRoom): Meter {
  const m: Meter = { bytesIn: 0, bytesOut: 0, messagesIn: 0, messagesOut: 0, rtts: [] };
  const connection = room.connection;
  const onmessage = connection.events.onmessage;
  connection.events.onmessage = (event: MessageEvent) => {
    m.bytesIn += byteLength(event.data);
    m.messagesIn++;
    onmessage?.(event);
  };
  const send = connection.send.bind(connection);
  connection.send = (data: Parameters<typeof send>[0]) => {
    m.bytesOut += byteLength(data);
    m.messagesOut++;
    send(data);
  };
  room.onMessage('pong', (sentAt: number) => m.rtts.push(Date.now() - sentAt));
  return m;
}

async function bootInProcess(): Promise<{ url: string; httpServer: HttpServer }> {
  const platform: PlatformServices = {
    auth: { verifyToken: async () => null },
    quizzes: { getForPlay: async () => null },
    matches: {
      persist: async () => {
        throw new Error('not used by the load test');
      },
      getQuizGlobalStats: async () => null
    }
  };
  const clientOrigin = 'http://localhost:4200';
  const rooms = createRoomDirectory({ baseUrl: clientOrigin });
  const games = createGameRegistry([jumperGame, battleRoyaleGame]);
  const app = express();
  app.use(cors({ origin: clientOrigin }));
  app.use(express.json());
  app.use(createRoomLookupRouter({ rooms, games }));
  const httpServer = createServer(app);
  games.attachAll({ httpServer, rooms, platform, clientOrigin });
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  await getBattleRoyaleTransport()!.ready;
  return { url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`, httpServer };
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

async function main(): Promise<void> {
  const inProcess = args.url === undefined;
  const booted = inProcess ? await bootInProcess() : undefined;
  const baseUrl = args.url ?? booted!.url;
  const endpoint = `${baseUrl}${BR_HTTP_PREFIX}`;

  console.log(`Connecting ${CLIENTS} clients to ${endpoint} ...`);
  const connectStart = Date.now();
  const host = await new ColyseusClient(endpoint).create(BR_ROOM_NAME, { displayName: 'p0', quizId: 'load-test' });
  const roomsJoined: ColyseusRoom[] = [host];
  for (let i = 1; i < CLIENTS; i++) {
    roomsJoined.push(await new ColyseusClient(endpoint).joinById(host.roomId, { displayName: `p${i}` }));
  }
  console.log(`Connected in ${Date.now() - connectStart} ms (room ${host.roomId}).`);

  const meters = roomsJoined.map(meter);
  const cpuStart = process.cpuUsage();
  const wallStart = process.hrtime.bigint();

  let tick = 0;
  const inputTimer = setInterval(() => {
    tick++;
    const angle = tick / 10;
    for (const room of roomsJoined) {
      room.send('move', { x: Math.cos(angle), y: Math.sin(angle) });
      if (tick % HZ === 0) room.send('ping', Date.now());
    }
  }, 1000 / HZ);

  await new Promise((resolve) => setTimeout(resolve, SECONDS * 1000));
  clearInterval(inputTimer);
  // Let in-flight pongs arrive.
  await new Promise((resolve) => setTimeout(resolve, 200));

  const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;
  const cpu = process.cpuUsage(cpuStart);
  const seconds = wallMs / 1000;

  const sum = (pick: (m: Meter) => number) => meters.reduce((acc, m) => acc + pick(m), 0);
  const rtts = meters.flatMap((m) => m.rtts).sort((a, b) => a - b);
  const report = {
    clients: CLIENTS,
    inputHz: HZ,
    durationS: Number(seconds.toFixed(2)),
    target: inProcess ? 'in-process (stub room)' : baseUrl,
    perClient: {
      bytesInPerS: Math.round(sum((m) => m.bytesIn) / CLIENTS / seconds),
      bytesOutPerS: Math.round(sum((m) => m.bytesOut) / CLIENTS / seconds),
      messagesInPerS: Number((sum((m) => m.messagesIn) / CLIENTS / seconds).toFixed(1)),
      messagesOutPerS: Number((sum((m) => m.messagesOut) / CLIENTS / seconds).toFixed(1)),
      avgMessageInBytes: Math.round(sum((m) => m.bytesIn) / Math.max(1, sum((m) => m.messagesIn))),
      avgMessageOutBytes: Math.round(sum((m) => m.bytesOut) / Math.max(1, sum((m) => m.messagesOut)))
    },
    rttMs: { samples: rtts.length, p50: percentile(rtts, 50), p95: percentile(rtts, 95), max: rtts.at(-1) ?? NaN },
    ...(inProcess && {
      processCpu: {
        userMs: Math.round(cpu.user / 1000),
        systemMs: Math.round(cpu.system / 1000),
        /** Share of one core over the window; includes the simulated clients. */
        coreUtilizationPct: Number((((cpu.user + cpu.system) / 1000 / wallMs) * 100).toFixed(1))
      }
    })
  };
  console.log(JSON.stringify(report, null, 2));

  await Promise.all(roomsJoined.map((room) => room.leave().catch(() => undefined)));
  if (booted) {
    await getBattleRoyaleTransport()?.shutdown();
    booted.httpServer.closeAllConnections();
    await new Promise<void>((resolve) => booted.httpServer.close(() => resolve()));
  }
}

main().then(
  () => process.exit(0),
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
