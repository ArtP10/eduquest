import { Injectable, inject, signal } from '@angular/core';
import type { RoomCreateResponse, RoomJoinResponse, RoomStartResponse } from '@eduquest/shared/platform/events';
import {
  BR_MESSAGE,
  type ChestResultMessage,
  type QuestionMessage,
  type RejectedMessage
} from '@eduquest/shared/games/battle-royale/messages';
import type { BrPhase, BrSyncedState } from '@eduquest/shared/games/battle-royale/state';
import { AuthService } from '../../auth/auth.service';
import { AudioService } from '../../core/audio.service';
import type { GameRoomClient } from '../../core/game-room-client';
import { RoomSession } from '../../core/room-session.service';
import { BR_CONNECTOR, type BrRoomConnection } from './br-connection';
import {
  CONNECTION_LOST,
  GENERIC_ERROR,
  ROOM_NOT_FOUND,
  hudFrom,
  joinErrorMessage,
  lobbyPlayersFrom,
  openChestRejectMessage,
  roomStatusForPhase,
  sameHud,
  sameLobbyPlayers,
  standingsFrom,
  startRejectMessage,
  type BrHud,
  type BrStanding
} from './br-view';

/** How long create/join waits for the first full state, and start for the phase change. */
const STATE_TIMEOUT_MS = 8000;
/** How long the result of a chest question stays on screen. */
const FEEDBACK_MS = 3500;
/** How long a rejection notice (e.g. "too far from the chest") stays on screen. */
const NOTICE_MS = 2200;
/**
 * If the patch with `answering = true` never shows up (e.g. a reconnect in
 * between), the question still closes this long after its deadline.
 */
const QUESTION_GRACE_MS = 2000;

/** The open chest question plus what the player did with it. */
export interface OpenQuestion extends QuestionMessage {
  /** Choice sent with `answer`, or null while undecided. */
  chosenIndex: number | null;
}

/** Resolution of a chest question, kept on screen for a moment. */
export interface ChestFeedback {
  result: ChestResultMessage;
  /** The question it answers, when the client still had it (to show the correct choice). */
  question: OpenQuestion | null;
}

type PatchListener = (state: BrSyncedState) => void;

/**
 * Battle royale client transport (design §7): a Colyseus room through
 * `@colyseus/sdk` (see br-connection.ts). Room code, invite link, host, lobby
 * players and status go into the platform `RoomSession`; match-only state
 * (HUD, chest question, feedback, standings) lives in signals here, and the
 * Phaser scene reads the live synced state through `state` and `onPatch`.
 */
@Injectable({ providedIn: 'root' })
export class BattleRoyaleClient implements GameRoomClient {
  private readonly connector = inject(BR_CONNECTOR);
  private readonly session = inject(RoomSession);
  private readonly audio = inject(AudioService);
  private readonly auth = inject(AuthService);

  readonly phase = signal<BrPhase>('lobby');
  readonly hud = signal<BrHud | null>(null, { equal: sameHud });
  readonly question = signal<OpenQuestion | null>(null);
  readonly feedback = signal<ChestFeedback | null>(null);
  /** Short-lived notice (rejected chest, etc.). */
  readonly notice = signal<string | null>(null);
  /** Filled while playing (live ranking) and kept at the end. */
  readonly standings = signal<BrStanding[]>([]);
  readonly winnerId = signal<string>('');
  readonly quizTitle = signal<string>('');
  /** Chest questions this player was served / answered correctly in this match (counted client-side). */
  readonly questionsServed = signal(0);
  readonly questionsCorrect = signal(0);
  /** Match time of the last patch, for countdowns on the same clock as `QuestionMessage.deadline`. */
  readonly timeMs = signal(0);
  readonly connectionLost = signal(false);

  private connection: BrRoomConnection | null = null;
  private patchListeners = new Set<PatchListener>();
  private leaving = false;
  /** True once a patch showed `answering` for the open question (it then closes on the next false). */
  private sawAnswering = false;
  private feedbackTimer: ReturnType<typeof setTimeout> | null = null;
  private noticeTimer: ReturnType<typeof setTimeout> | null = null;
  private pendingStart: ((res: RoomStartResponse) => void) | null = null;
  /** The last question that closed without a result yet (its `chestResult` arrives after the patch). */
  private closedQuestion: OpenQuestion | null = null;

  /** Session id of the local player, or '' outside a room. */
  get sessionId(): string {
    return this.connection?.sessionId ?? '';
  }

  /** Live synced state (mutated in place by the SDK on every patch). */
  get state(): BrSyncedState | undefined {
    return this.connection?.state;
  }

  /** Subscribes to every applied patch; returns the unsubscribe function. */
  onPatch(listener: PatchListener): () => void {
    this.patchListeners.add(listener);
    return () => this.patchListeners.delete(listener);
  }

  async createRoom(displayName: string, quizId?: string): Promise<RoomCreateResponse> {
    if (!quizId) return this.fail(joinErrorMessage(new Error('A quiz is required.')));
    try {
      const connection = await this.connector.create({ displayName, quizId, authToken: this.token() });
      return await this.attach(connection);
    } catch (err) {
      return this.fail(joinErrorMessage(err));
    }
  }

  async joinRoom(roomCode: string, displayName: string): Promise<RoomJoinResponse> {
    try {
      const connection = await this.connector.join(roomCode, { displayName, authToken: this.token() });
      if (!connection) return this.fail(ROOM_NOT_FOUND);
      return await this.attach(connection);
    } catch (err) {
      return this.fail(joinErrorMessage(err));
    }
  }

  /** Asks the server to start; resolves when the match starts or the server rejects the start. */
  startMatch(): Promise<RoomStartResponse> {
    const connection = this.connection;
    if (!connection) return Promise.resolve(this.fail(GENERIC_ERROR));
    if (this.phase() !== 'lobby') return Promise.resolve({ ok: true });
    return new Promise((resolve) => {
      const timer = setTimeout(() => settle(this.fail(GENERIC_ERROR)), STATE_TIMEOUT_MS);
      const settle = (res: RoomStartResponse) => {
        clearTimeout(timer);
        this.pendingStart = null;
        resolve(res);
      };
      this.pendingStart = settle;
      connection.send(BR_MESSAGE.start);
    });
  }

  /** Movement direction (normalized server-side); ignored while answering or knocked out. */
  sendMove(x: number, y: number): void {
    this.connection?.send(BR_MESSAGE.move, { x, y });
  }

  /** Throws a mudball toward the aim vector (relative to the player). */
  sendAttack(aimX: number, aimY: number): void {
    if (this.question()) return;
    this.connection?.send(BR_MESSAGE.attack, { aimX, aimY });
  }

  openChest(chestId: string): void {
    if (this.question()) return;
    this.connection?.send(BR_MESSAGE.openChest, { chestId });
  }

  /** Sends the answer to the open question; only the first one counts (server-side too). */
  answer(choiceIndex: 0 | 1 | 2 | 3): void {
    const question = this.question();
    if (!question || question.chosenIndex !== null) return;
    this.question.set({ ...question, chosenIndex: choiceIndex });
    this.connection?.send(BR_MESSAGE.answer, { chestId: question.chestId, choiceIndex });
  }

  leaveRoom(): void {
    const connection = this.connection;
    this.leaving = true;
    this.connection = null;
    if (connection) void connection.leave(true).catch(() => undefined);
    this.pendingStart?.({ ok: false, error: GENERIC_ERROR });

    this.audio.stopLoop('game-song');
    this.audio.loop('lobby-song');

    this.reset();
  }

  private reset(): void {
    if (this.feedbackTimer) clearTimeout(this.feedbackTimer);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.feedbackTimer = null;
    this.noticeTimer = null;
    this.pendingStart = null;
    this.sawAnswering = false;
    this.closedQuestion = null;
    this.phase.set('lobby');
    this.hud.set(null);
    this.question.set(null);
    this.feedback.set(null);
    this.notice.set(null);
    this.standings.set([]);
    this.winnerId.set('');
    this.quizTitle.set('');
    this.questionsServed.set(0);
    this.questionsCorrect.set(0);
    this.timeMs.set(0);
    this.connectionLost.set(false);
  }

  /** Wires a freshly joined room and waits for its first full state (the room code). */
  private async attach(connection: BrRoomConnection): Promise<RoomCreateResponse> {
    if (this.connection) {
      // A previous room was never left (shouldn't happen): leave it quietly.
      void this.connection.leave(true).catch(() => undefined);
    }
    this.reset();
    this.leaving = false;
    this.connection = connection;

    connection.onMessage(BR_MESSAGE.question, (payload) => this.handleQuestion(payload as QuestionMessage));
    connection.onMessage(BR_MESSAGE.chestResult, (payload) => this.handleChestResult(payload as ChestResultMessage));
    connection.onMessage(BR_MESSAGE.rejected, (payload) => this.handleRejected(payload as RejectedMessage));
    connection.onLeave(() => {
      if (this.connection !== connection || this.leaving) return;
      this.connectionLost.set(true);
      this.session.errorMessage.set(CONNECTION_LOST);
    });

    const firstState = new Promise<BrSyncedState>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No room state received')), STATE_TIMEOUT_MS);
      const ready = (state: BrSyncedState | undefined) => {
        if (!state?.code) return false;
        clearTimeout(timer);
        resolve(state);
        return true;
      };
      connection.onStateChange((state) => {
        if (this.connection !== connection) return;
        this.applyState(state);
        ready(state);
      });
      ready(connection.state);
    });

    try {
      const state = await firstState;
      this.applyState(state);
    } catch {
      this.connection = null;
      void connection.leave(true).catch(() => undefined);
      return this.fail(GENERIC_ERROR);
    }

    this.session.errorMessage.set(null);
    return {
      ok: true,
      roomCode: this.session.roomCode() ?? undefined,
      inviteLink: this.session.inviteLink() ?? undefined,
      playerId: connection.sessionId,
      isHost: this.session.isHost()
    };
  }

  /** Mirrors one patch into the platform session and the HUD signals. */
  private applyState(state: BrSyncedState): void {
    const session = this.session;
    const sessionId = this.sessionId;
    if (state.code && session.roomCode() !== state.code) session.roomCode.set(state.code);
    if (state.inviteLink && session.inviteLink() !== state.inviteLink) session.inviteLink.set(state.inviteLink);
    if (session.playerId() !== sessionId) session.playerId.set(sessionId);
    session.isHost.set(state.hostId === sessionId);
    const players = lobbyPlayersFrom(state);
    if (!sameLobbyPlayers(players, session.lobbyPlayers())) session.lobbyPlayers.set(players);
    if (state.quizTitle) this.quizTitle.set(state.quizTitle);

    this.setPhase(state.phase);
    this.timeMs.set(state.timeMs);
    const hud = hudFrom(state, sessionId);
    this.hud.set(hud);
    if (state.phase !== 'lobby') {
      this.standings.set(standingsFrom(state, sessionId));
      this.winnerId.set(state.winnerId);
    }
    this.syncQuestion(hud, state.timeMs);

    for (const listener of this.patchListeners) listener(state);
  }

  private setPhase(phase: BrPhase): void {
    this.session.status.set(roomStatusForPhase(phase));
    if (phase === this.phase()) return;
    this.phase.set(phase);
    if (phase === 'playing') {
      this.pendingStart?.({ ok: true });
      this.audio.stopLoop('lobby-song');
      this.audio.loop('game-song');
    } else if (phase === 'ended') {
      this.audio.stopLoop('game-song');
      this.audio.loop('lobby-song');
    }
  }

  /**
   * Closes the question UI whenever the server says this player is no longer
   * answering (design §4): a `chestResult` sent while the player was dropped
   * is never redelivered. The `question` message arrives before the patch
   * that sets `answering`, so only a true -> false transition closes it.
   */
  private syncQuestion(hud: BrHud | null, timeMs: number): void {
    const question = this.question();
    if (!question) return;
    const answering = !!hud?.answering && hud.alive;
    if (answering) {
      this.sawAnswering = true;
      return;
    }
    const expired = timeMs > question.deadline + QUESTION_GRACE_MS;
    if (this.sawAnswering || expired || !hud?.alive || this.phase() === 'ended') this.closeQuestion();
  }

  private closeQuestion(): void {
    this.closedQuestion = this.question();
    this.question.set(null);
    this.sawAnswering = false;
  }

  private handleQuestion(message: QuestionMessage): void {
    this.sawAnswering = false;
    this.closedQuestion = null;
    this.question.set({ ...message, chosenIndex: null });
    this.questionsServed.update((n) => n + 1);
  }

  private handleChestResult(result: ChestResultMessage): void {
    const open = this.question();
    const question = open?.chestId === result.chestId ? open : this.closedQuestion?.chestId === result.chestId ? this.closedQuestion : null;
    if (open?.chestId === result.chestId) this.closeQuestion();
    this.closedQuestion = null;
    if (result.outcome === 'correct') this.questionsCorrect.update((n) => n + 1);
    if (result.outcome === 'correct') this.audio.play('success-sound');
    else if (result.outcome === 'wrong' || result.outcome === 'timeout') this.audio.play('error-sound');

    this.feedback.set({ result, question });
    if (this.feedbackTimer) clearTimeout(this.feedbackTimer);
    this.feedbackTimer = setTimeout(() => this.feedback.set(null), FEEDBACK_MS);
  }

  private handleRejected(message: RejectedMessage): void {
    if (message.type === BR_MESSAGE.start) {
      const error = startRejectMessage(message.reason);
      this.session.errorMessage.set(error);
      this.pendingStart?.({ ok: false, error });
      return;
    }
    if (message.type === BR_MESSAGE.openChest) this.showNotice(openChestRejectMessage(message.reason));
  }

  private showNotice(text: string): void {
    this.notice.set(text);
    if (this.noticeTimer) clearTimeout(this.noticeTimer);
    this.noticeTimer = setTimeout(() => this.notice.set(null), NOTICE_MS);
  }

  private token(): string | undefined {
    return this.auth.getToken() ?? undefined;
  }

  private fail(error: string): { ok: false; error: string } {
    this.session.errorMessage.set(error);
    return { ok: false, error };
  }
}
