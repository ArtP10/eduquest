import { Injectable, inject, signal } from '@angular/core';
import { io, Socket } from 'socket.io-client';
import { environment } from '../../../environments/environment';
import { AuthService } from '../../auth/auth.service';
import { AudioService } from '../../core/audio.service';
import { RoomSession, type RoomStatus } from '../../core/room-session.service';
import type { GameRoomClient } from '../../core/game-room-client';
import type {
  ClientToServerEvents,
  ServerToClientEvents,
  MatchPhase,
  QuestionPayload,
  AnswerResult,
  JumperRoomCreateResponse,
  JumperRoomJoinResponse,
  RoomStartResponse,
  AnswerSubmitResponse,
  PlayerPosition
} from '@eduquest/shared/games/jumper/events';

/** How each Jumper phase maps onto the platform's phase-agnostic room status. */
const ROOM_STATUS_BY_PHASE: Record<MatchPhase, RoomStatus> = {
  lobby: 'lobby',
  climbing: 'playing',
  frozen: 'playing',
  results: 'playing',
  ended: 'ended'
};

/**
 * Jumper's client transport: the Socket.IO connection to the `/jumper`
 * namespace plus the Jumper-only match state (phases, question, modifiers,
 * shared platform seed, ghost positions). Room, lobby, leaderboard and
 * end-of-match state are written into the platform `RoomSession` store.
 */
@Injectable({ providedIn: 'root' })
export class JumperSocketService implements GameRoomClient {
  private readonly authService = inject(AuthService);
  private readonly audioService = inject(AudioService);
  private readonly session = inject(RoomSession);

  private readonly socket: Socket<ServerToClientEvents, ClientToServerEvents> = io(`${environment.apiUrl}/jumper`, {
    autoConnect: true
  });

  readonly matchPhase = signal<MatchPhase>('lobby');
  // True while `climbing` is the extra post-last-question climb, i.e. this
  // climb phase's timer running out ends the match rather than leading into
  // another question.
  readonly isFinalClimb = signal(false);
  readonly questionIndex = signal(0);
  readonly currentQuestion = signal<QuestionPayload | null>(null);
  readonly phaseEndsAt = signal<number | null>(null);

  readonly lastCorrectIndex = signal<number | null>(null);
  readonly lastAnswers = signal<Record<string, AnswerResult>>({});
  readonly myModifier = signal<'boost' | 'slowdown' | 'none'>('none');

  /** Seed for the room's shared platform layout; null until room:create/room:join resolves. */
  readonly platformSeed = signal<number | null>(null);
  /** Latest `players:positions` snapshot — every *other* connected player, keyed by playerId. */
  readonly playerPositions = signal<Record<string, PlayerPosition>>({});

  constructor() {
    const session = this.session;

    this.socket.on('lobby:update', ({ players }) => {
      session.lobbyPlayers.set(players);
      const me = players.find((p) => p.playerId === session.playerId());
      if (me) session.isHost.set(me.isHost);
    });

    this.socket.on('match:climb-start', (event) => {
      this.setPhase('climbing');
      this.isFinalClimb.set(event.isFinal);
      this.questionIndex.set(event.questionIndex);
      session.totalQuestions.set(event.totalQuestions);
      this.phaseEndsAt.set(event.phaseEndsAt);
      this.currentQuestion.set(null);
      session.leaderboard.set(event.leaderboard);
      this.audioService.stopLoop('lobby-song');
      this.audioService.loop('game-song');
    });

    this.socket.on('leaderboard:update', ({ leaderboard }) => {
      session.leaderboard.set(leaderboard);
    });

    this.socket.on('players:positions', ({ positions }) => {
      this.playerPositions.set(positions);
    });

    this.socket.on('match:freeze-start', (event) => {
      this.setPhase('frozen');
      this.questionIndex.set(event.questionIndex);
      session.totalQuestions.set(event.totalQuestions);
      this.phaseEndsAt.set(event.phaseEndsAt);
      this.currentQuestion.set(event.question);
    });

    this.socket.on('match:results', (event) => {
      this.setPhase('results');
      this.lastCorrectIndex.set(event.correctIndex);
      this.lastAnswers.set(event.answers);
      session.leaderboard.set(event.leaderboard);
      this.phaseEndsAt.set(event.phaseEndsAt);
      const mine = session.playerId();
      const myResult = mine ? event.answers[mine] : undefined;
      this.myModifier.set(myResult?.modifier ?? 'slowdown');
      if (myResult) this.audioService.play(myResult.isCorrect ? 'success-sound' : 'error-sound');
    });

    this.socket.on('match:ended', (event) => {
      this.setPhase('ended');
      session.leaderboard.set(event.leaderboard);
      session.finalPlacements.set(event.placements);
      session.endedQuizTitle.set(event.quizTitle);
      session.matchAverageGrade.set(event.matchAverageGrade);
      session.questionStats.set(event.questionStats);
      session.quizGlobalStats.set(event.quizGlobalStats);
      session.matchId.set(event.matchId);
      session.matchPlayers.set(event.players);
      this.audioService.stopLoop('game-song');
      this.audioService.loop('lobby-song');
    });
  }

  createRoom(displayName: string, quizId?: string): Promise<JumperRoomCreateResponse> {
    return new Promise((resolve) => {
      this.socket.emit('room:create', { displayName, quizId, authToken: this.authService.getToken() ?? undefined }, (res) => {
        this.applyJoinResult(res);
        resolve(res);
      });
    });
  }

  joinRoom(roomCode: string, displayName: string): Promise<JumperRoomJoinResponse> {
    return new Promise((resolve) => {
      this.socket.emit('room:join', { roomCode, displayName, authToken: this.authService.getToken() ?? undefined }, (res) => {
        this.applyJoinResult(res);
        resolve(res);
      });
    });
  }

  startMatch(): Promise<RoomStartResponse> {
    return new Promise((resolve) => {
      this.socket.emit('room:start', (res) => {
        if (!res.ok) this.session.errorMessage.set(res.error ?? 'Could not start the match.');
        resolve(res);
      });
    });
  }

  submitAnswer(choiceIndex: number): Promise<AnswerSubmitResponse> {
    return new Promise((resolve) => {
      this.socket.emit('answer:submit', { choiceIndex }, (res) => resolve(res));
    });
  }

  reportClimbProgress(progress: number): void {
    this.socket.emit('climb:progress', { progress });
  }

  reportPlayerPosition(position: PlayerPosition): void {
    this.socket.emit('player:move', position);
  }

  /**
   * Leaves the finished room and resets Jumper's own state (the platform
   * `RoomSession.leaveRoom` resets the rest). Reconnecting (rather than just
   * resetting local state) gives a fresh socket id, so the server sees this
   * as a clean departure instead of a stale connection lingering in the
   * now-`ended` room.
   */
  leaveRoom(): void {
    this.socket.disconnect();
    this.socket.connect();

    this.audioService.stopLoop('game-song');
    this.audioService.loop('lobby-song');

    this.matchPhase.set('lobby');
    this.isFinalClimb.set(false);
    this.questionIndex.set(0);
    this.currentQuestion.set(null);
    this.phaseEndsAt.set(null);
    this.lastCorrectIndex.set(null);
    this.lastAnswers.set({});
    this.myModifier.set('none');
    this.platformSeed.set(null);
    this.playerPositions.set({});
  }

  private setPhase(phase: MatchPhase): void {
    this.matchPhase.set(phase);
    this.session.status.set(ROOM_STATUS_BY_PHASE[phase]);
  }

  private applyJoinResult(res: JumperRoomCreateResponse | JumperRoomJoinResponse): void {
    const session = this.session;
    if (!res.ok) {
      session.errorMessage.set(res.error ?? 'Something went wrong.');
      return;
    }
    session.errorMessage.set(null);
    if (res.roomCode) session.roomCode.set(res.roomCode);
    if (res.playerId) session.playerId.set(res.playerId);
    if (res.isHost !== undefined) session.isHost.set(res.isHost);
    if ('inviteLink' in res && res.inviteLink) session.inviteLink.set(res.inviteLink);
    if (res.platformSeed !== undefined) this.platformSeed.set(res.platformSeed);
  }
}
