import 'dotenv/config';
import express from 'express';
import cors from 'cors';
import { createServer } from 'node:http';

import { authRouter } from './auth/routes.js';
import { quizBuilderRouter } from './quiz-builder/routes.js';
import { quizGenerationRouter } from './quiz-generation/routes.js';
import { quizLibraryRouter } from './quiz-library/routes.js';
import { matchHistoryRouter } from './match-history/routes.js';
import { createRoomDirectory } from './platform/rooms.js';
import { createRoomLookupRouter } from './platform/rooms-routes.js';
import { createGameRegistry } from './platform/games.js';
import { createPlatformServices } from './platform/services.js';
// The single place the platform names a game: the registration list below.
import { jumperGame } from './games/jumper/index.js';
import { battleRoyaleGame } from './games/battle-royale/index.js';
import { seedDemoDataIfEnabled } from './demo-seed.js';

const PORT = Number(process.env.PORT) || 3000;
const CLIENT_ORIGIN = process.env.CLIENT_ORIGIN || 'http://localhost:4200';

const rooms = createRoomDirectory({ baseUrl: CLIENT_ORIGIN });
const games = createGameRegistry([jumperGame, battleRoyaleGame]);

const app = express();
app.use(cors({ origin: CLIENT_ORIGIN }));
app.use(express.json());
// New, additive-only auth surface — does not touch any room/match/socket
// route or state below.
app.use('/auth', authRouter);
// Public, unauthenticated browsing/search/filter of published quizzes plus
// the tag catalog — kept out of quizBuilderRouter since it carries no
// ownership/auth middleware at all. Mounted before quizBuilderRouter so
// GET /quizzes/published matches this router's specific route rather than
// quizBuilderRouter's GET /quizzes/:id (which would otherwise treat
// "published" as an id, since Express matches routers in mount order).
app.use(quizLibraryRouter);
// Quiz-builder CRUD (routes already carry their own /quizzes, /questions
// prefixes) — likewise additive, does not touch any room/match/socket route.
app.use(quizBuilderRouter);
// AI quiz generation (POST /quizzes/generate) — writes into the same
// quizzes/questions tables as quizBuilderRouter but via its own module.
app.use(quizGenerationRouter);
// Match history (persisted at game-end, read via requireAuth routes) —
// additive, does not touch any room/match/socket route.
app.use(matchHistoryRouter);
// Game-agnostic room lookup (GET /rooms/:code -> { code, gameId, status }),
// so a code/invite link can be resolved to its game before connecting.
app.use(createRoomLookupRouter({ rooms, games }));

// Demo stack only (DEMO_SEED=true): idempotently creates demo accounts + a quiz.
// Migrations have already run (see the container entrypoint).
await seedDemoDataIfEnabled(process.env);

const httpServer = createServer(app);

// Each game attaches its own transport to the shared HTTP server; the
// platform itself creates no realtime server.
games.attachAll({
  httpServer,
  rooms,
  platform: createPlatformServices(),
  clientOrigin: CLIENT_ORIGIN
});

httpServer.listen(PORT, () => {
  console.log(`Eduquest server listening on http://localhost:${PORT}`);
});
