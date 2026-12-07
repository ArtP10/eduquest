import type { IncomingMessage, Server as HttpServer, ServerResponse } from 'node:http';
import { Server as ColyseusServer, createNodeMatchmakingMiddleware, matchMaker } from '@colyseus/core';
// Not re-exported from the package root. The matchmaking route reads the
// active transport from this module-level slot; `Server.listen()` sets it, but
// we never call `listen()` (see below), so we set it ourselves.
import { setTransport } from '@colyseus/core/Transport';
import { WebSocketTransport } from '@colyseus/ws-transport';
import type {
  BATTLE_ROYALE_HTTP_PREFIX,
  BATTLE_ROYALE_ROOM_NAME,
  BrRoomLookupResponse
} from '@eduquest/shared/games/battle-royale/messages';
import type { GameContext } from '../../platform/games.js';
import { BATTLE_ROYALE_GAME_ID, createBattleRoyaleRoom, getSessionStatus, type BattleRoyaleRoomDeps } from './room.js';

// Declared here rather than imported as values so the server never loads a
// `.ts` file from the shared package at runtime; `typeof` keeps them in sync
// with the shared contract at compile time.
export const BR_HTTP_PREFIX: typeof BATTLE_ROYALE_HTTP_PREFIX = '/games/battle-royale';
export const BR_ROOM_NAME: typeof BATTLE_ROYALE_ROOM_NAME = 'battle_royale';

const ROOM_LOOKUP_PATH = /^\/rooms\/([^/]+)\/?$/;

export interface BattleRoyaleTransport {
  /** Resolves once the matchmaker accepts requests. */
  ready: Promise<void>;
  /** Disposes rooms and closes Colyseus sockets; leaves the shared HTTP server open. */
  shutdown(): Promise<void>;
}

/**
 * Attaches Colyseus to the shared HTTP server, scoped to `BR_HTTP_PREFIX`.
 *
 * Why not `colyseus.listen()` / `serverless()`: both bind Colyseus' router to
 * the whole server — they unwrap the Express app, answer every OPTIONS
 * preflight with Colyseus' own CORS headers, add CORS headers to every
 * response and may add a `GET /` route, and `serverless()` also pre-reads
 * every POST body (which would starve `express.json()`/multer). That would
 * change platform and Jumper behavior. Instead:
 *  - WebSocket: the transport is created with `noServer` and attached with a
 *    filter, so it only takes upgrades under the prefix. Without the filter
 *    it would also take `/socket.io/` upgrades and break Jumper's websocket
 *    transport.
 *  - HTTP: the existing `request` listeners are wrapped (the same technique
 *    engine.io uses), so only `${prefix}/matchmake/*` and `${prefix}/rooms/:code`
 *    are answered here; everything else reaches the previous listeners
 *    untouched, in either attach order with Jumper.
 *
 * Socket.IO's `destroyUpgrade` (engine.io ends an upgrade it doesn't own
 * after 1 s only if nothing was written to the socket) doesn't affect us: the
 * ws handshake response is written synchronously. It would matter if a slow
 * async `beforeUpgrade` were added here — then set `destroyUpgrade: false` on
 * the Jumper server.
 */
export function attachBattleRoyaleTransport(
  ctx: GameContext,
  /** Balance/map/step overrides for tests and scripts; production passes none. */
  overrides: Pick<BattleRoyaleRoomDeps, 'balance' | 'arena' | 'step' | 'seedSalt'> = {}
): BattleRoyaleTransport {
  const transport = new WebSocketTransport({ noServer: true });
  const colyseus = new ColyseusServer({
    transport,
    // The platform owns the process: no SIGINT/SIGTERM handler calling process.exit.
    gracefullyShutdown: false,
    greet: false
  });

  transport.attachToServer(ctx.httpServer, { filter: (req) => isUnderPrefix(req.url) });

  // CORS for matchmaking requests (the SDK sends them with credentials).
  matchMaker.controller.getCorsHeaders = () => ({
    'Access-Control-Allow-Origin': ctx.clientOrigin,
    Vary: 'Origin'
  });

  colyseus.define(BR_ROOM_NAME, createBattleRoyaleRoom({ rooms: ctx.rooms, platform: ctx.platform, ...overrides }));

  const ready = (async () => {
    setTransport(transport);
    await matchMaker.accept();
  })();
  ready.catch((err) => console.error('[battle-royale] Colyseus failed to start:', err));

  const matchmaking = createNodeMatchmakingMiddleware();

  interceptRequests(ctx.httpServer, (req, res) => {
    const path = stripPrefix(req.url);
    if (path === undefined) return false;

    if (path.startsWith('/matchmake/')) {
      // The matchmaker only adds CORS headers to some of its responses (the
      // preflight), not to the real POST. Browsers reject the POST without them
      // (Node clients do not enforce CORS, so tests alone would not catch it).
      // `writeHead` calls made later by the middleware keep these headers.
      res.setHeader('Access-Control-Allow-Origin', ctx.clientOrigin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Vary', 'Origin');
      // The middleware expects a prefix-less url.
      const originalUrl = req.url;
      req.url = path;
      void ready.then(
        () => matchmaking(req, res, () => notFound(res, ctx.clientOrigin)),
        () => sendJson(res, 503, { error: 'Battle royale is unavailable.' }, ctx.clientOrigin)
      ).finally(() => {
        req.url = originalUrl;
      });
      return true;
    }

    const lookup = ROOM_LOOKUP_PATH.exec(path.split('?')[0] ?? '');
    if (lookup) {
      if (req.method === 'OPTIONS') {
        res.writeHead(204, corsHeaders(ctx.clientOrigin));
        res.end();
        return true;
      }
      if (req.method !== 'GET') return false;
      const code = decodeURIComponent(lookup[1] ?? '').toUpperCase();
      const entry = ctx.rooms.get(code);
      if (!entry || entry.gameId !== BATTLE_ROYALE_GAME_ID || !getSessionStatus(entry.sessionRef)) {
        sendJson(res, 404, { error: 'Room not found.' }, ctx.clientOrigin);
        return true;
      }
      const body: BrRoomLookupResponse = { roomId: entry.sessionRef };
      sendJson(res, 200, body, ctx.clientOrigin);
      return true;
    }

    // Anything else under the prefix: let the platform answer (its 404).
    return false;
  });

  return {
    ready,
    async shutdown() {
      await ready.catch(() => undefined);
      await matchMaker.gracefullyShutdown().catch(() => undefined);
      transport.shutdown();
    }
  };
}

function isUnderPrefix(url: string | undefined): boolean {
  return stripPrefix(url) !== undefined;
}

/** The url relative to the prefix (always starting with `/`), or undefined if outside it. */
function stripPrefix(url: string | undefined): string | undefined {
  if (!url || !url.startsWith(BR_HTTP_PREFIX)) return undefined;
  const rest = url.slice(BR_HTTP_PREFIX.length);
  return rest.startsWith('/') ? rest : undefined;
}

type RequestHandler = (req: IncomingMessage, res: ServerResponse) => boolean;

/** Runs `handle` first; requests it doesn't claim go to the listeners registered before. */
function interceptRequests(server: HttpServer, handle: RequestHandler): void {
  const previous = server.listeners('request') as Array<(req: IncomingMessage, res: ServerResponse) => void>;
  server.removeAllListeners('request');
  server.on('request', (req: IncomingMessage, res: ServerResponse) => {
    if (handle(req, res)) return;
    for (const listener of previous) listener.call(server, req, res);
  });
}

function corsHeaders(origin: string): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Credentials': 'true',
    'Access-Control-Allow-Methods': 'GET,OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type, Authorization',
    Vary: 'Origin'
  };
}

function sendJson(res: ServerResponse, status: number, body: unknown, origin: string): void {
  const json = JSON.stringify(body);
  res.writeHead(status, {
    ...corsHeaders(origin),
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(json)
  });
  res.end(json);
}

function notFound(res: ServerResponse, origin: string): void {
  if (!res.headersSent) sendJson(res, 404, { error: 'Not found.' }, origin);
}
