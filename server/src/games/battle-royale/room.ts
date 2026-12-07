import { ErrorCode, Room, ServerError, type AuthContext, type Client } from '@colyseus/core';
import type {
  BR_JOIN_ERROR as SharedJoinError,
  BR_MESSAGE as SharedMessage,
  BrMessageType,
  ChestResultMessage,
  QuestionMessage,
  RejectedMessage,
  RejectReason
} from '@eduquest/shared/games/battle-royale/messages';
import type { Quiz } from '@eduquest/shared/platform/quiz';
import type { GameRoomStatus } from '../../platform/games.js';
import type { RoomDirectory } from '../../platform/rooms.js';
import type { PlatformServices } from '../../platform/services.js';
import { BALANCE, balanceForPlayers, type Balance } from './balance.js';
import { createArena, scatterChestPositions, type Arena } from './map/arena.js';
import type { ChestState } from './sim/chests.js';
import { sanitizeAim, sanitizeAnswer, sanitizeChestId, sanitizeDisplayName, sanitizeMove } from './sim/input.js';
import {
  answerChest,
  clearInputs,
  createMatch,
  discardAnswer,
  knockOut,
  openChest,
  requestAttack,
  resolveWinCondition,
  setMoveInput,
  stepMatch,
  takeChestResults,
  type ChestResolution,
  type MatchSim
} from './sim/match.js';
import {
  BattleRoyaleState,
  Chest,
  CHEST_STATE,
  Obstacle,
  Player,
  Projectile,
  type BattleRoyalePhase,
  type ChestStateCode
} from './state.js';

export const BATTLE_ROYALE_GAME_ID = 'battle-royale';
export const BATTLE_ROYALE_MAX_PLAYERS = BALANCE.maxPlayers;

// Declared here rather than imported as values so the server never loads a
// `.ts` file from the shared package at runtime; `typeof` keeps them in sync
// with the shared contract at compile time.
const MSG: Pick<
  typeof SharedMessage,
  'start' | 'move' | 'attack' | 'openChest' | 'answer' | 'question' | 'chestResult' | 'rejected'
> = {
  start: 'start',
  move: 'move',
  attack: 'attack',
  openChest: 'openChest',
  answer: 'answer',
  question: 'question',
  chestResult: 'chestResult',
  rejected: 'rejected'
};

const CHEST_STATE_CODE: Record<ChestState, ChestStateCode> = CHEST_STATE;
export const BR_JOIN_ERROR: typeof SharedJoinError = {
  displayNameRequired: 'A display name is required.',
  quizRequired: 'A quiz is required.',
  quizNotFound: 'The selected quiz could not be loaded.',
  roomFull: 'Room is full.',
  notInLobby: 'The match has already started.'
};

/**
 * Seats above `maxPlayers` that Colyseus may reserve, so the 31st join
 * reaches `onAuth` and is told "Room is full." instead of the matchmaker's
 * generic "room is locked". The real cap is enforced in `onAuth`/`onJoin`.
 */
const JOIN_HEADROOM = 10;

/**
 * Flood guard: Colyseus disconnects a client above this rate. Normal play is
 * 20 `move`/s plus a few `attack`s; attacks are also limited by the cooldown,
 * and `openChest`/`answer` are a handful per minute.
 */
const MAX_MESSAGES_PER_SECOND = 120;

const QUIZ_ID_MAX_LENGTH = 128;
/** Longer tokens are ignored (the player joins as a guest) instead of being verified. */
const AUTH_TOKEN_MAX_LENGTH = 4096;
const UINT16_MAX = 0xffff;
const UINT32_MAX = 0xffffffff;

/**
 * Live sessions owned by this game, keyed by Colyseus room id (the directory
 * `sessionRef`). The platform reaches it only through `getStatus`.
 */
const sessions = new Map<string, { code: string; status: GameRoomStatus }>();

export function getSessionStatus(roomId: string): GameRoomStatus | undefined {
  return sessions.get(roomId)?.status;
}

export interface BattleRoyaleRoomDeps {
  rooms: RoomDirectory;
  platform: PlatformServices;
  /** Tuning override for tests and scripts; defaults to `BALANCE`. */
  balance?: Balance;
  /**
   * Map override for tests and scripts, used as is for every match. By
   * default each match gets its own map, sized from its player count
   * (`balanceForPlayers` + `createArena`). Its `chestPositions`, if set,
   * replace the seeded chest scatter.
   */
  arena?: Arena;
  /** Simulation step override for tests (fault injection); defaults to `sim/match` `stepMatch`. */
  step?: typeof stepMatch;
  /** Fixed RNG salt for reproducible tests; defaults to a random secret per match (see `createMatch`). */
  seedSalt?: string;
}

interface PlayerAuth {
  displayName: string;
  /** Set for logged-in players; undefined for guests. */
  userId: string | undefined;
}

function option(options: unknown, key: string): unknown {
  return typeof options === 'object' && options !== null ? (options as Record<string, unknown>)[key] : undefined;
}

function toUint16(value: number): number {
  return Math.max(0, Math.min(UINT16_MAX, Math.round(value)));
}

function toUint32(value: number): number {
  return Math.max(0, Math.min(UINT32_MAX, Math.round(value)));
}

/**
 * Builds the room class with its dependencies closed over, instead of passing
 * them through Colyseus `defaultOptions`: those are merged with client-sent
 * options, so a client could override them.
 *
 * Lifecycle: `lobby` (players join; the host starts) → `playing` (fixed-tick
 * authoritative simulation, see sim/) → `ended` (results stay in the state
 * until everyone leaves). Chests and the per-player question queues are
 * created at match start; result persistence plugs into `endMatch` (phase 5).
 *
 * Chest questions are private: the question goes only to the opener
 * (`client.send`), the synced state only carries the chest `state` and the
 * player's `answering` flag, and the correct index is only ever sent to the
 * answering player inside their `chestResult`, after resolution.
 */
export function createBattleRoyaleRoom({ rooms, platform, balance = BALANCE, arena, step = stepMatch, seedSalt }: BattleRoyaleRoomDeps) {
  /**
   * Map and balance of a match with `playerCount` players. Without an arena
   * override the map is sized from the player count; `balance.mapSize` (which
   * `BR_MAP_CROSSING_SECONDS` sets) is the cap, for a full lobby.
   */
  const matchSetup = (playerCount: number): { map: Arena; matchBalance: Balance } => {
    if (arena) return { map: arena, matchBalance: balance };
    const matchBalance = balanceForPlayers(balance, playerCount);
    return { map: createArena(matchBalance.mapSize, playerCount), matchBalance };
  };
  // The lobby shows the full-lobby map until the match starts and resizes it.
  const lobbySetup = matchSetup(balance.maxPlayers);
  if (lobbySetup.map.spawnPoints.length < balance.maxPlayers) {
    throw new Error(`Arena has ${lobbySetup.map.spawnPoints.length} spawn points for up to ${balance.maxPlayers} players`);
  }
  const tickMs = 1000 / balance.tickRate;

  return class BattleRoyaleRoom extends Room<{ state: BattleRoyaleState }> {
    state = new BattleRoyaleState();
    maxClients = balance.maxPlayers + JOIN_HEADROOM;
    patchRate = tickMs;
    maxMessagesPerSecond = MAX_MESSAGES_PER_SECOND;

    private code = '';
    /**
     * Kept server-side only: a question reaches its opener without the
     * correct index, which is revealed to that player only after resolution.
     */
    private quiz: Quiz | undefined;
    private match: MatchSim | undefined;
    /** Session ids in join order: host succession and spawn order. */
    private joinOrder: string[] = [];
    private identities = new Map<string, PlayerAuth>();
    /** Last aim written to the schema per player, to skip unchanged writes. */
    private syncedAim = new Map<string, { x: number; y: number }>();

    async onCreate(options: unknown) {
      // The creator's name is checked again in onAuth; checking it here too
      // means a bad request never creates (and registers) a room.
      if (!sanitizeDisplayName(option(options, 'displayName'), balance.displayNameMaxLength)) {
        throw new ServerError(ErrorCode.APPLICATION_ERROR, BR_JOIN_ERROR.displayNameRequired);
      }
      const rawQuizId = option(options, 'quizId');
      const quizId = typeof rawQuizId === 'string' ? rawQuizId.trim() : '';
      if (!quizId || quizId.length > QUIZ_ID_MAX_LENGTH) {
        throw new ServerError(ErrorCode.APPLICATION_ERROR, BR_JOIN_ERROR.quizRequired);
      }
      const quiz = await platform.quizzes.getForPlay(quizId);
      if (!quiz) throw new ServerError(ErrorCode.APPLICATION_ERROR, BR_JOIN_ERROR.quizNotFound);
      this.quiz = quiz;

      // The lobby code is the only way in: a private room is skipped by
      // `join`/`joinOrCreate` (and their HTTP matchmake routes), so it can
      // only be joined with `joinById` and the room id from
      // `GET /games/battle-royale/rooms/:code`. Set before the listing is
      // first recorded (onCreate runs before the room is CREATED).
      await this.setPrivate(true);

      this.code = rooms.generateCode();
      const inviteLink = rooms.buildInviteLink(this.code);
      rooms.register({
        code: this.code,
        inviteLink,
        gameId: BATTLE_ROYALE_GAME_ID,
        sessionRef: this.roomId,
        quizId: quiz.id
      });
      sessions.set(this.roomId, { code: this.code, status: 'lobby' });

      this.state.code = this.code;
      this.state.inviteLink = inviteLink;
      this.state.quizId = quiz.id;
      this.state.quizTitle = quiz.title;
      this.state.minPlayers = balance.minPlayers;
      this.state.maxPlayers = balance.maxPlayers;
      this.state.playerRadius = balance.playerRadius;
      this.state.mudballRadius = balance.mudballRadius;
      this.state.chestRange = toUint16(balance.chestInteractionRange);
      this.state.maxHealth = balance.maxHealth;
      this.state.maxAmmo = balance.maxAmmo;
      this.syncMap(lobbySetup.map);

      this.onMessage(MSG.start, (client) => this.handleStart(client));
      // Inputs only: every other field a client puts in these payloads
      // (positions, health, ammo...) is never read.
      this.onMessage(MSG.move, (client, payload: unknown) => {
        if (this.match) setMoveInput(this.match, client.sessionId, sanitizeMove(payload));
      });
      this.onMessage(MSG.attack, (client, payload: unknown) => {
        const aim = sanitizeAim(payload);
        if (this.match && aim) requestAttack(this.match, client.sessionId, aim);
      });
      this.onMessage(MSG.openChest, (client, payload: unknown) => this.handleOpenChest(client, payload));
      this.onMessage(MSG.answer, (client, payload: unknown) => this.handleAnswer(client, payload));
      // Diagnostic echo for RTT measurement (load-test script, coexistence test).
      this.onMessage('ping', (client, payload: unknown) => client.send('pong', payload));
      this.onMessage('*', () => {
        // Other message types (e.g. `useItem`: loot applies at once, there is
        // no inventory) are dropped. Without this fallback Colyseus would
        // disconnect the sender.
      });
    }

    async onAuth(_client: Client, options: unknown, context: AuthContext): Promise<PlayerAuth> {
      const displayName = sanitizeDisplayName(option(options, 'displayName'), balance.displayNameMaxLength);
      if (!displayName) throw new ServerError(ErrorCode.AUTH_FAILED, BR_JOIN_ERROR.displayNameRequired);
      this.assertJoinable();
      // Token from the join options (as Jumper does) or the SDK's auth header.
      const optionToken = option(options, 'authToken');
      const token = typeof optionToken === 'string' && optionToken ? optionToken : context?.token;
      // Missing, oversized or invalid token: joins as a guest (parity with Jumper).
      const usable = typeof token === 'string' && token.length > 0 && token.length <= AUTH_TOKEN_MAX_LENGTH;
      const user = usable ? await platform.auth.verifyToken(token) : null;
      return { displayName, userId: user?.userId };
    }

    onJoin(client: Client, _options: unknown, auth: PlayerAuth) {
      // Checked again here, synchronously: several onAuth calls may have been
      // awaiting at once, and a match may have started meanwhile.
      this.assertJoinable();
      const player = new Player();
      player.id = client.sessionId;
      player.name = auth.displayName;
      player.health = balance.maxHealth;
      player.ammo = balance.startAmmo;
      this.state.players.set(client.sessionId, player);
      this.identities.set(client.sessionId, auth);
      this.joinOrder.push(client.sessionId);
      if (!this.state.hostId) this.state.hostId = client.sessionId;
      this.updateCounts();
    }

    onDrop(client: Client) {
      const player = this.state.players.get(client.sessionId);
      const simPlayer = this.match?.players.get(client.sessionId);
      if (this.state.phase !== 'playing' || !player || !simPlayer?.alive) return; // Colyseus calls onLeave next.

      player.connected = false;
      const match = this.match!;
      clearInputs(match, client.sessionId);
      // A disconnect while answering discards the question (no loot, chest
      // consumed), even if the player comes back within the grace period.
      this.guarded(() => {
        discardAnswer(match, client.sessionId);
        this.sendChestResults(takeChestResults(match));
        this.syncState();
      });
      // Seat held for the grace period; if it expires, Colyseus calls onLeave
      // and the player is knocked out there. They stay in the match (and can
      // be hit) meanwhile.
      this.allowReconnection(client, balance.reconnectGraceSeconds).catch(() => undefined);
    }

    onReconnect(client: Client) {
      const player = this.state.players.get(client.sessionId);
      if (player) player.connected = true;
    }

    onLeave(client: Client) {
      const sessionId = client.sessionId;
      const player = this.state.players.get(sessionId);
      if (!player) return;

      if (this.state.phase === 'lobby') {
        this.state.players.delete(sessionId);
        this.identities.delete(sessionId);
        this.joinOrder = this.joinOrder.filter((id) => id !== sessionId);
        if (this.state.hostId === sessionId) this.state.hostId = this.joinOrder[0] ?? '';
        this.updateCounts();
        return;
      }

      player.connected = false;
      const match = this.match;
      if (this.state.phase === 'playing' && match) {
        // Left on purpose, or the reconnection grace period ran out: knocked
        // out of the match with no credit to anyone.
        this.guarded(() => {
          knockOut(match, sessionId); // also discards an open chest question
          resolveWinCondition(match);
          this.sendChestResults(takeChestResults(match));
          this.syncState();
          if (match.ended) this.endMatch();
        });
      }
    }

    onDispose() {
      sessions.delete(this.roomId);
      if (this.code) rooms.remove(this.code);
    }

    private assertJoinable(): void {
      if (this.state.phase !== 'lobby') throw new ServerError(ErrorCode.APPLICATION_ERROR, BR_JOIN_ERROR.notInLobby);
      if (this.state.players.size >= balance.maxPlayers) {
        throw new ServerError(ErrorCode.APPLICATION_ERROR, BR_JOIN_ERROR.roomFull);
      }
    }

    private reject(client: Client, type: BrMessageType, reason: RejectReason): void {
      const message: RejectedMessage = { type, reason };
      client.send(MSG.rejected, message);
    }

    private handleStart(client: Client): void {
      if (this.state.phase !== 'lobby') return this.reject(client, MSG.start, 'not-lobby');
      if (client.sessionId !== this.state.hostId) return this.reject(client, MSG.start, 'not-host');
      if (this.state.players.size < balance.minPlayers) return this.reject(client, MSG.start, 'not-enough-players');
      this.startMatch();
    }

    /**
     * `openChest`: validated by the simulation (alive, not answering, chest
     * closed, in range). On success the question goes to this client only,
     * built field by field so the correct index can't ride along.
     */
    private handleOpenChest(client: Client, payload: unknown): void {
      const match = this.match;
      const quiz = this.quiz;
      if (this.state.phase !== 'playing' || !match || match.ended || !quiz) {
        return this.reject(client, MSG.openChest, 'not-playing');
      }
      const chestId = sanitizeChestId(payload);
      if (!chestId) return this.reject(client, MSG.openChest, 'chest-unavailable');
      this.guarded(() => {
        const result = openChest(match, client.sessionId, chestId);
        if (!result.ok) return this.reject(client, MSG.openChest, result.reason);
        const { questionIndex, seconds, deadlineMs } = result.question;
        const question = quiz.questions[questionIndex]!;
        const message: QuestionMessage = {
          chestId,
          text: question.text,
          choices: [question.choices[0], question.choices[1], question.choices[2], question.choices[3]],
          seconds,
          deadline: Math.round(deadlineMs)
        };
        client.send(MSG.question, message);
        this.syncState();
      });
    }

    /** `answer`: only the first valid answer to the open question counts; anything else is ignored. */
    private handleAnswer(client: Client, payload: unknown): void {
      const match = this.match;
      if (this.state.phase !== 'playing' || !match || match.ended) return;
      const answer = sanitizeAnswer(payload);
      if (!answer) return;
      this.guarded(() => {
        if (!answerChest(match, client.sessionId, answer.chestId, answer.choiceIndex)) return;
        this.sendChestResults(takeChestResults(match));
        this.syncState();
      });
    }

    /**
     * Private `chestResult` to each answering player. Sent after the next
     * state patch, so the loot is already in the client's state when the
     * message arrives. A send to a dropped client must not end the match.
     */
    private sendChestResults(results: readonly ChestResolution[]): void {
      for (const result of results) {
        const message: ChestResultMessage = {
          chestId: result.chestId,
          outcome: result.outcome,
          correctIndex: result.correctIndex as ChestResultMessage['correctIndex']
        };
        if (result.loot) message.loot = { ...result.loot };
        try {
          this.clients.get(result.playerId)?.send(MSG.chestResult, message, { afterNextPatch: true });
        } catch {
          // The player left meanwhile; the state already shows the chest as opened.
        }
      }
    }

    /**
     * The map is static during a match: synced once (at creation, and again at
     * match start when the player count resizes it) so clients can draw what
     * blocks them.
     */
    private syncMap(map: Arena): void {
      this.state.mapSize = toUint16(map.size);
      this.state.obstacles.clear();
      for (const box of map.obstacles) {
        const obstacle = new Obstacle();
        obstacle.x = toUint16(box.x);
        obstacle.y = toUint16(box.y);
        obstacle.w = toUint16(box.w);
        obstacle.h = toUint16(box.h);
        obstacle.kind = box.kind;
        this.state.obstacles.push(obstacle);
      }
    }

    private startMatch(): void {
      const { map, matchBalance } = matchSetup(this.joinOrder.length);
      this.syncMap(map);
      const chestPositions =
        map.chestPositions ??
        scatterChestPositions(map, { count: matchBalance.chestCount, minSpacing: matchBalance.chestMinSpacing, seed: this.roomId });
      this.match = createMatch({
        arena: map,
        balance: matchBalance,
        playerIds: this.joinOrder,
        seed: this.roomId,
        seedSalt,
        questions: this.quiz?.questions ?? [],
        chestPositions
      });
      for (const sim of this.match.chests.values()) {
        const chest = new Chest();
        chest.id = sim.id;
        chest.x = toUint16(sim.x);
        chest.y = toUint16(sim.y);
        chest.state = CHEST_STATE_CODE[sim.state];
        this.state.chests.set(sim.id, chest);
      }
      this.setPhase('playing');
      this.syncState();
      // Colyseus' fixed-timestep accumulator: every step advances the
      // simulation by exactly `ctx.dt` = 1/tickRate s (deterministic), and the
      // measured wall-clock delta only decides how many steps run per timer
      // frame, so a late timer catches up and match time stays near wall
      // time. Colyseus caps catch-up at 5 steps per frame and then drops the
      // backlog (no spiral of death): under heavier load match time falls
      // behind wall time instead.
      this.setFixedTimestep((ctx) => this.tick(ctx.dt), balance.tickRate);
    }

    private tick(dtSeconds: number): void {
      const match = this.match;
      if (!match || this.state.phase !== 'playing') return;
      this.guarded(() => {
        const events = step(match, dtSeconds);
        this.sendChestResults(events.chestResults);
        this.syncState();
        if (match.ended) this.endMatch();
      });
    }

    /**
     * Runs simulation work so that a bug can never throw out of a timer or
     * Colyseus callback: the process is shared with Jumper and an uncaught
     * exception would take it down. On error the match ends (logged once, the
     * loop is stopped) and the room stays up until everyone leaves.
     */
    private guarded(work: () => void): void {
      try {
        work();
      } catch (err) {
        if (this.state.phase === 'ended') return;
        console.error(`[battle-royale] simulation error in room ${this.code}; ending the match:`, err);
        if (this.match) this.match.ended = true;
        this.endMatch();
      }
    }

    private endMatch(): void {
      if (this.state.phase === 'ended') return;
      this.setTimestep(); // no callback: stops the loop
      this.setPhase('ended');
      // Phase 5: build the MatchResult and call platform.matches.persist here.
    }

    private setPhase(phase: BattleRoyalePhase): void {
      this.state.phase = phase;
      const session = sessions.get(this.roomId);
      if (session) session.status = phase;
    }

    private updateCounts(): void {
      this.state.playerCount = this.state.players.size;
      if (!this.match) this.state.aliveCount = this.state.players.size;
    }

    /** Mirrors the simulation into the synced schema, rounded to wire types. */
    private syncState(): void {
      const match = this.match;
      if (!match) return;
      const state = this.state;
      let alive = 0;

      for (const sim of match.players.values()) {
        const player = state.players.get(sim.id);
        if (!player) continue;
        if (sim.alive) alive++;
        player.x = toUint16(sim.x);
        player.y = toUint16(sim.y);
        const last = this.syncedAim.get(sim.id);
        if (!last || last.x !== sim.aimX || last.y !== sim.aimY) {
          player.aim = Math.atan2(sim.aimY, sim.aimX);
          this.syncedAim.set(sim.id, { x: sim.aimX, y: sim.aimY });
        }
        player.health = Math.max(0, Math.min(255, Math.round(sim.health)));
        player.ammo = Math.max(0, Math.min(255, sim.ammo));
        player.boostUntil = toUint32(sim.boostUntilMs);
        player.alive = sim.alive;
        player.answering = sim.answering !== undefined;
        player.kills = Math.min(255, sim.kills);
        player.placement = sim.placement;
      }

      for (const id of [...state.projectiles.keys()]) {
        if (!match.projectiles.has(id)) state.projectiles.delete(id);
      }
      for (const sim of match.projectiles.values()) {
        let projectile = state.projectiles.get(sim.id);
        if (!projectile) {
          projectile = new Projectile();
          projectile.ownerId = sim.ownerId;
          projectile.vx = Math.round(sim.vx);
          projectile.vy = Math.round(sim.vy);
          state.projectiles.set(sim.id, projectile);
        }
        projectile.x = toUint16(sim.x);
        projectile.y = toUint16(sim.y);
      }

      // Static after the start; only `state` changes (and is only written then).
      for (const sim of match.chests.values()) {
        const chest = state.chests.get(sim.id);
        const code = CHEST_STATE_CODE[sim.state];
        if (chest && chest.state !== code) chest.state = code;
      }

      const zone = state.zone;
      zone.x = toUint16(match.zone.centerX);
      zone.y = toUint16(match.zone.centerY);
      zone.radius = toUint16(match.zone.radius);
      zone.targetRadius = toUint16(match.zone.targetRadius);
      zone.stage = match.zone.stageIndex + 1;
      zone.shrinking = match.zone.shrinking;
      zone.phaseEndsAt = toUint32(match.zone.phaseEndsAtMs ?? 0);
      zone.damagePerSecond = Math.min(255, match.zone.damagePerSecond);

      state.timeMs = toUint32(match.timeMs);
      state.aliveCount = alive;
      state.winnerId = match.winnerId ?? '';
    }
  };
}
