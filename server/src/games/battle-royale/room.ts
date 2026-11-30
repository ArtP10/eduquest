import { ErrorCode, Room, ServerError, type AuthContext, type Client } from '@colyseus/core';
import type {
  BR_JOIN_ERROR as SharedJoinError,
  BR_MESSAGE as SharedMessage,
  RejectedMessage,
  RejectReason
} from '@eduquest/shared/games/battle-royale/messages';
import type { Quiz } from '@eduquest/shared/platform/quiz';
import type { GameRoomStatus } from '../../platform/games.js';
import type { RoomDirectory } from '../../platform/rooms.js';
import type { PlatformServices } from '../../platform/services.js';
import { BALANCE, type Balance } from './balance.js';
import { createArena, type Arena } from './map/arena.js';
import { sanitizeAim, sanitizeDisplayName, sanitizeMove } from './sim/input.js';
import {
  createMatch,
  knockOut,
  requestAttack,
  resolveWinCondition,
  setMoveInput,
  stepMatch,
  type MatchSim
} from './sim/match.js';
import { BattleRoyaleState, Player, Projectile, type BattleRoyalePhase } from './state.js';

export const BATTLE_ROYALE_GAME_ID = 'battle-royale';
export const BATTLE_ROYALE_MAX_PLAYERS = BALANCE.maxPlayers;

// Declared here rather than imported as values so the server never loads a
// `.ts` file from the shared package at runtime; `typeof` keeps them in sync
// with the shared contract at compile time.
const MSG: Pick<typeof SharedMessage, 'start' | 'move' | 'attack' | 'rejected'> = {
  start: 'start',
  move: 'move',
  attack: 'attack',
  rejected: 'rejected'
};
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
 * 20 `move`/s plus a few `attack`s; attacks are also limited by the cooldown.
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
  /** Map override for tests and scripts; defaults to `createArena(balance.mapSize)`. */
  arena?: Arena;
  /** Simulation step override for tests (fault injection); defaults to `sim/match` `stepMatch`. */
  step?: typeof stepMatch;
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
 * until everyone leaves). The chest/question flow and result persistence
 * plug into `onCreate` (quiz is already loaded) and `endMatch` in phases 4-5.
 */
export function createBattleRoyaleRoom({ rooms, platform, balance = BALANCE, arena, step = stepMatch }: BattleRoyaleRoomDeps) {
  const map = arena ?? createArena(balance.mapSize);
  if (map.spawnPoints.length < balance.maxPlayers) {
    throw new Error(`Arena has ${map.spawnPoints.length} spawn points for up to ${balance.maxPlayers} players`);
  }
  const tickMs = 1000 / balance.tickRate;

  return class BattleRoyaleRoom extends Room<{ state: BattleRoyaleState }> {
    state = new BattleRoyaleState();
    maxClients = balance.maxPlayers + JOIN_HEADROOM;
    patchRate = tickMs;
    maxMessagesPerSecond = MAX_MESSAGES_PER_SECOND;

    private code = '';
    /** Kept server-side only: correct answers never reach a client. Used by the chest flow (phase 4). */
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
      rooms.register({
        code: this.code,
        inviteLink: rooms.buildInviteLink(this.code),
        gameId: BATTLE_ROYALE_GAME_ID,
        sessionRef: this.roomId,
        quizId: quiz.id
      });
      sessions.set(this.roomId, { code: this.code, status: 'lobby' });

      this.state.code = this.code;
      this.state.quizId = quiz.id;
      this.state.quizTitle = quiz.title;
      this.state.mapSize = toUint16(map.size);
      this.state.minPlayers = balance.minPlayers;
      this.state.maxPlayers = balance.maxPlayers;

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
      // Diagnostic echo for RTT measurement (load-test script, coexistence test).
      this.onMessage('ping', (client, payload: unknown) => client.send('pong', payload));
      this.onMessage('*', () => {
        // Other message types (`openChest`, `answer`, `useItem`) are dropped
        // until the chest flow exists (phase 4). Without this fallback Colyseus
        // would disconnect the sender.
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
      setMoveInput(this.match!, client.sessionId, { x: 0, y: 0 });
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
          knockOut(match, sessionId);
          resolveWinCondition(match);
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

    private reject(client: Client, reason: RejectReason): void {
      const message: RejectedMessage = { type: MSG.start, reason };
      client.send(MSG.rejected, message);
    }

    private handleStart(client: Client): void {
      if (this.state.phase !== 'lobby') return this.reject(client, 'not-lobby');
      if (client.sessionId !== this.state.hostId) return this.reject(client, 'not-host');
      if (this.state.players.size < balance.minPlayers) return this.reject(client, 'not-enough-players');
      this.startMatch();
    }

    private startMatch(): void {
      this.match = createMatch({ arena: map, balance, playerIds: this.joinOrder, seed: this.roomId });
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
        step(match, dtSeconds);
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
