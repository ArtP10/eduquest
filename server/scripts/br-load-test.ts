/**
 * Headless battle royale load test (task 1.5). NOT part of `npm test`.
 *
 *   npx tsx scripts/br-load-test.ts [--clients 30] [--seconds 20] [--hz 20] [--ammo 200] [--in-process] [--url http://host:port]
 *
 * Drives the real room: 30 clients join, the host starts the match, then
 * every client sends `move` at `--hz` (a wandering direction), an `attack`
 * every 500 ms (the throw cooldown) in a random direction, and one `ping`
 * per second (RTT).
 *
 * Server CPU: by default the server runs in a forked child process (same
 * wiring as server/src/index.ts: Jumper + battle royale on one http.Server)
 * and reports its own `process.cpuUsage()`, so the figure excludes the
 * simulated clients. `--in-process` boots it in this process instead (CPU is
 * then an upper bound that includes the clients). `--url` targets a running
 * server (network figures only).
 *
 * Bytes are payload bytes counted at the client WebSocket (excluding
 * WebSocket/TCP framing).
 */
import express from 'express';
import cors from 'cors';
import { fork, type ChildProcess } from 'node:child_process';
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
import {
  attachBattleRoyaleTransport,
  BR_HTTP_PREFIX,
  BR_ROOM_NAME,
  type BattleRoyaleTransport
} from '../src/games/battle-royale/transport.js';
import { BALANCE } from '../src/games/battle-royale/balance.js';

const { values: args } = parseArgs({
  options: {
    clients: { type: 'string', default: '30' },
    seconds: { type: 'string', default: '20' },
    hz: { type: 'string', default: '20' },
    url: { type: 'string' },
    /**
     * Starting (and max) mudballs, to keep projectiles flying for the whole
     * run (worst case for bandwidth). Default: the real balance (8 at start,
     * so throws stop after ~4 s without loot).
     */
    ammo: { type: 'string' },
    'in-process': { type: 'boolean', default: false },
    /** Internal: run as the forked server child. */
    serve: { type: 'boolean', default: false }
  }
});
const CLIENTS = Number(args.clients);
const SECONDS = Number(args.seconds);
const HZ = Number(args.hz);
const ATTACK_EVERY_MS = 500;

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

async function bootServer(): Promise<{ url: string; httpServer: HttpServer }> {
  const platform: PlatformServices = {
    auth: { verifyToken: async () => null },
    quizzes: {
      getForPlay: async (quizId) => ({
        id: quizId,
        title: 'Load test quiz',
        questions: [{ text: 'Q?', choices: ['a', 'b', 'c', 'd'], correctIndex: 0, seconds: 10 }]
      })
    },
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
  const ctx = { httpServer, rooms, platform, clientOrigin };
  if (args.ammo === undefined) {
    games.attachAll(ctx);
    brTransport = getBattleRoyaleTransport();
  } else {
    // Same wiring, with an ammo override for the battle royale.
    jumperGame.attach(ctx);
    const ammo = Math.min(255, Number(args.ammo));
    brTransport = attachBattleRoyaleTransport(ctx, { balance: { ...BALANCE, startAmmo: ammo, maxAmmo: ammo } });
  }
  await new Promise<void>((resolve) => httpServer.listen(0, '127.0.0.1', resolve));
  await brTransport!.ready;
  return { url: `http://127.0.0.1:${(httpServer.address() as AddressInfo).port}`, httpServer };
}

let brTransport: BattleRoyaleTransport | undefined;

async function shutdownServer(httpServer: HttpServer): Promise<void> {
  await brTransport?.shutdown();
  httpServer.closeAllConnections();
  await new Promise<void>((resolve) => httpServer.close(() => resolve()));
}

/** Child mode: serve, and answer CPU snapshots over IPC. */
async function serveChild(): Promise<void> {
  const { url, httpServer } = await bootServer();
  let cpuStart = process.cpuUsage();
  let wallStart = process.hrtime.bigint();
  process.on('message', async (msg: { type: string }) => {
    if (msg.type === 'measure-start') {
      cpuStart = process.cpuUsage();
      wallStart = process.hrtime.bigint();
      process.send!({ type: 'measure-started' });
    } else if (msg.type === 'measure-stop') {
      const cpu = process.cpuUsage(cpuStart);
      const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;
      process.send!({ type: 'measure', cpu, wallMs, rssMb: Math.round(process.memoryUsage().rss / 1e6) });
    } else if (msg.type === 'exit') {
      await shutdownServer(httpServer);
      process.exit(0);
    }
  });
  process.send!({ type: 'ready', url });
}

interface CpuReport {
  cpu: NodeJS.CpuUsage;
  wallMs: number;
  rssMb?: number;
}

function request<T>(child: ChildProcess, type: string, reply: string): Promise<T> {
  return new Promise((resolve) => {
    const onMessage = (msg: { type: string }) => {
      if (msg.type !== reply) return;
      child.off('message', onMessage);
      resolve(msg as T);
    };
    child.on('message', onMessage);
    child.send({ type });
  });
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return NaN;
  return sorted[Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length))]!;
}

function waitFor(predicate: () => boolean, timeoutMs = 10_000): Promise<void> {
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

async function main(): Promise<void> {
  if (args.serve) return serveChild();

  const mode = args.url !== undefined ? 'remote' : args['in-process'] ? 'in-process' : 'forked';
  let child: ChildProcess | undefined;
  let inProcess: { url: string; httpServer: HttpServer } | undefined;
  let baseUrl: string;
  if (mode === 'remote') {
    baseUrl = args.url!;
  } else if (mode === 'in-process') {
    inProcess = await bootServer();
    baseUrl = inProcess.url;
  } else {
    const childArgs = ['--serve', ...(args.ammo !== undefined ? ['--ammo', args.ammo] : [])];
    child = fork(process.argv[1]!, childArgs, { execArgv: process.execArgv, stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
    baseUrl = await new Promise<string>((resolve, reject) => {
      child!.once('message', (msg: { type: string; url: string }) => (msg.type === 'ready' ? resolve(msg.url) : reject(new Error(String(msg.type)))));
      child!.once('exit', (code) => reject(new Error(`server child exited with ${code}`)));
    });
  }
  const endpoint = `${baseUrl}${BR_HTTP_PREFIX}`;

  console.log(`Connecting ${CLIENTS} clients to ${endpoint} (${mode}) ...`);
  const connectStart = Date.now();
  const host = await new ColyseusClient(endpoint).create(BR_ROOM_NAME, { displayName: 'p0', quizId: 'load-test' });
  const roomsJoined: ColyseusRoom[] = [host];
  for (let i = 1; i < CLIENTS; i++) {
    roomsJoined.push(await new ColyseusClient(endpoint).joinById(host.roomId, { displayName: `p${i}` }));
  }
  for (const room of roomsJoined) room.reconnection.enabled = false;
  await waitFor(() => host.state?.players?.size === CLIENTS);
  console.log(`Connected in ${Date.now() - connectStart} ms (room ${host.roomId}). Starting the match.`);
  host.send('start');
  await waitFor(() => host.state.phase === 'playing');
  // Skip the start burst (full spawn state) so the numbers are steady state.
  await new Promise((resolve) => setTimeout(resolve, 500));

  const meters = roomsJoined.map(meter);
  const cpuStart = process.cpuUsage();
  const wallStart = process.hrtime.bigint();
  if (child) await request(child, 'measure-start', 'measure-started');

  // Each client wanders: a heading that drifts a little every tick.
  const headings = roomsJoined.map((_, i) => (i / CLIENTS) * 2 * Math.PI);
  const projectileSamples: number[] = [];
  let tick = 0;
  const attackEveryTicks = Math.max(1, Math.round(ATTACK_EVERY_MS / (1000 / HZ)));
  const inputTimer = setInterval(() => {
    tick++;
    roomsJoined.forEach((room, i) => {
      headings[i]! += (Math.random() - 0.5) * 0.4;
      room.send('move', { x: Math.cos(headings[i]!), y: Math.sin(headings[i]!) });
      if ((tick + i) % attackEveryTicks === 0) {
        const angle = Math.random() * 2 * Math.PI;
        room.send('attack', { aimX: Math.cos(angle), aimY: Math.sin(angle) });
      }
      if ((tick + i) % HZ === 0) room.send('ping', Date.now());
    });
    if (tick % HZ === 0) projectileSamples.push(host.state.projectiles.size);
  }, 1000 / HZ);

  await new Promise((resolve) => setTimeout(resolve, SECONDS * 1000));
  clearInterval(inputTimer);
  const serverCpu = child ? await request<CpuReport>(child, 'measure-stop', 'measure') : undefined;
  // Let in-flight pongs arrive.
  await new Promise((resolve) => setTimeout(resolve, 200));

  const wallMs = Number(process.hrtime.bigint() - wallStart) / 1e6;
  const cpu = process.cpuUsage(cpuStart);
  const seconds = wallMs / 1000;

  const sum = (pick: (m: Meter) => number) => meters.reduce((acc, m) => acc + pick(m), 0);
  const rtts = meters.flatMap((m) => m.rtts).sort((a, b) => a - b);
  const pct = (c: NodeJS.CpuUsage, ms: number) => Number((((c.user + c.system) / 1000 / ms) * 100).toFixed(1));
  const report = {
    clients: CLIENTS,
    inputHz: HZ,
    durationS: Number(seconds.toFixed(2)),
    target:
      mode === 'remote'
        ? baseUrl
        : `${mode} (real BattleRoyaleRoom, default map, ${args.ammo === undefined ? 'default balance' : `ammo=${args.ammo}`})`,
    match: {
      phaseAtEnd: host.state.phase,
      aliveAtEnd: host.state.aliveCount,
      liveProjectiles: {
        avg: Number((projectileSamples.reduce((a, b) => a + b, 0) / Math.max(1, projectileSamples.length)).toFixed(1)),
        max: Math.max(0, ...projectileSamples)
      }
    },
    perClient: {
      bytesInPerS: Math.round(sum((m) => m.bytesIn) / CLIENTS / seconds),
      bytesOutPerS: Math.round(sum((m) => m.bytesOut) / CLIENTS / seconds),
      messagesInPerS: Number((sum((m) => m.messagesIn) / CLIENTS / seconds).toFixed(1)),
      messagesOutPerS: Number((sum((m) => m.messagesOut) / CLIENTS / seconds).toFixed(1)),
      avgMessageInBytes: Math.round(sum((m) => m.bytesIn) / Math.max(1, sum((m) => m.messagesIn))),
      avgMessageOutBytes: Math.round(sum((m) => m.bytesOut) / Math.max(1, sum((m) => m.messagesOut)))
    },
    serverTotalBytesOutPerS: Math.round(sum((m) => m.bytesIn) / seconds),
    rttMs: { samples: rtts.length, p50: percentile(rtts, 50), p95: percentile(rtts, 95), max: rtts.at(-1) ?? NaN },
    ...(serverCpu && {
      serverCpu: {
        userMs: Math.round(serverCpu.cpu.user / 1000),
        systemMs: Math.round(serverCpu.cpu.system / 1000),
        /** Share of one core over the window: server process only. */
        coreUtilizationPct: pct(serverCpu.cpu, serverCpu.wallMs),
        rssMb: serverCpu.rssMb
      }
    }),
    ...(mode === 'in-process' && {
      processCpu: {
        userMs: Math.round(cpu.user / 1000),
        systemMs: Math.round(cpu.system / 1000),
        /** Share of one core over the window; includes the simulated clients. */
        coreUtilizationPct: pct(cpu, wallMs)
      }
    })
  };
  console.log(JSON.stringify(report, null, 2));

  await Promise.all(roomsJoined.map((room) => room.leave().catch(() => undefined)));
  if (inProcess) await shutdownServer(inProcess.httpServer);
  if (child) {
    child.send({ type: 'exit' });
    await new Promise((resolve) => child!.once('exit', resolve));
  }
}

main().then(
  () => {
    if (!args.serve) process.exit(0);
  },
  (err) => {
    console.error(err);
    process.exit(1);
  }
);
