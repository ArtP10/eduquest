import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { provideRouter } from '@angular/router';
import { vi } from 'vitest';
import type { BrPlayerView, BrSyncedState } from '@eduquest/shared/games/battle-royale/state';
import type { ChestResultMessage, QuestionMessage } from '@eduquest/shared/games/battle-royale/messages';
import { AudioService } from '../../core/audio.service';
import { RoomSession } from '../../core/room-session.service';
import { AuthService } from '../../auth/auth.service';
import { BattleRoyaleClient } from './battle-royale-client';
import { BR_CONNECTOR, type BrConnector, type BrRoomConnection } from './br-connection';

type Mutable<T> = { -readonly [K in keyof T]: T[K] };

function player(id: string, overrides: Partial<BrPlayerView> = {}): Mutable<BrPlayerView> {
  return {
    id,
    name: id.toUpperCase(),
    x: 100,
    y: 100,
    aim: 0,
    health: 100,
    ammo: 8,
    boostUntil: 0,
    alive: true,
    connected: true,
    answering: false,
    kills: 0,
    placement: 0,
    ...overrides
  };
}

interface FakeState extends Omit<Mutable<BrSyncedState>, 'players'> {
  players: Map<string, Mutable<BrPlayerView>>;
}

function fakeState(overrides: Partial<FakeState> = {}): FakeState {
  return {
    code: 'BRX123',
    inviteLink: 'http://client.test/join/BRX123',
    phase: 'lobby',
    hostId: 'me',
    quizId: 'quiz-1',
    quizTitle: 'Planetas',
    mapSize: 24000,
    minPlayers: 2,
    maxPlayers: 30,
    playerRadius: 20,
    mudballRadius: 6,
    chestRange: 80,
    maxHealth: 100,
    maxAmmo: 20,
    playerCount: 1,
    aliveCount: 1,
    timeMs: 0,
    winnerId: '',
    players: new Map([['me', player('me')]]),
    projectiles: new Map(),
    chests: new Map(),
    obstacles: [],
    zone: { x: 12000, y: 12000, radius: 17000, targetRadius: 10000, stage: 0, shrinking: false, phaseEndsAt: 0, damagePerSecond: 10 },
    ...overrides
  };
}

/** A fake Colyseus room: tests push patches and messages through it. */
class FakeRoom implements BrRoomConnection {
  readonly roomId = 'colyseus-room-1';
  readonly sessionId = 'me';
  state: BrSyncedState | undefined;
  readonly sent: { type: string; payload: unknown }[] = [];
  readonly leave = vi.fn(async () => 1000);
  private stateListeners: ((state: BrSyncedState) => void)[] = [];
  private messageListeners = new Map<string, (payload: unknown) => void>();
  private leaveListeners: ((code: number) => void)[] = [];

  constructor(state?: FakeState) {
    this.state = state as unknown as BrSyncedState;
  }

  onStateChange(cb: (state: BrSyncedState) => void) {
    this.stateListeners.push(cb);
  }
  onMessage(type: string, cb: (payload: unknown) => void) {
    this.messageListeners.set(type, cb);
  }
  onLeave(cb: (code: number) => void) {
    this.leaveListeners.push(cb);
  }
  send(type: string, payload?: unknown) {
    this.sent.push({ type, payload });
  }

  patch(state: FakeState): void {
    this.state = state as unknown as BrSyncedState;
    for (const cb of this.stateListeners) cb(this.state);
  }
  message(type: string, payload: unknown): void {
    this.messageListeners.get(type)?.(payload);
  }
  drop(code = 1006): void {
    for (const cb of this.leaveListeners) cb(code);
  }
}

describe('BattleRoyaleClient', () => {
  let client: BattleRoyaleClient;
  let session: RoomSession;
  let audio: { play: ReturnType<typeof vi.fn>; loop: ReturnType<typeof vi.fn>; stopLoop: ReturnType<typeof vi.fn> };
  let connector: { create: ReturnType<typeof vi.fn>; join: ReturnType<typeof vi.fn> };
  let room: FakeRoom;

  beforeEach(() => {
    room = new FakeRoom(fakeState());
    audio = { play: vi.fn(), loop: vi.fn(), stopLoop: vi.fn() };
    connector = { create: vi.fn(async () => room), join: vi.fn(async () => room) };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        { provide: AudioService, useValue: audio },
        { provide: AuthService, useValue: { getToken: () => null } },
        { provide: BR_CONNECTOR, useValue: connector as unknown as BrConnector }
      ]
    });
    session = TestBed.inject(RoomSession);
    client = TestBed.inject(BattleRoyaleClient);
  });

  async function created(): Promise<void> {
    const res = await client.createRoom('Ana', 'quiz-1');
    expect(res.ok).toBe(true);
  }

  it('creates a room and mirrors code, invite link, host and lobby players into RoomSession', async () => {
    const res = await client.createRoom('Ana', 'quiz-1');

    expect(connector.create).toHaveBeenCalledWith({ displayName: 'Ana', quizId: 'quiz-1', authToken: undefined });
    expect(res).toMatchObject({ ok: true, roomCode: 'BRX123', inviteLink: 'http://client.test/join/BRX123', playerId: 'me', isHost: true });
    expect(session.roomCode()).toBe('BRX123');
    expect(session.inviteLink()).toBe('http://client.test/join/BRX123');
    expect(session.playerId()).toBe('me');
    expect(session.isHost()).toBe(true);
    expect(session.status()).toBe('lobby');
    expect(session.lobbyPlayers()).toEqual([{ playerId: 'me', displayName: 'ME', isHost: true }]);
  });

  it('waits for the first state when the room has none yet', async () => {
    room = new FakeRoom(undefined);
    connector.create.mockResolvedValue(room);
    const pending = client.createRoom('Ana', 'quiz-1');
    await new Promise((resolve) => setTimeout(resolve, 0));
    room.patch(fakeState());
    expect((await pending).ok).toBe(true);
    expect(session.roomCode()).toBe('BRX123');
  });

  it('requires a quiz to create a room', async () => {
    const res = await client.createRoom('Ana', undefined);
    expect(res.ok).toBe(false);
    expect(connector.create).not.toHaveBeenCalled();
  });

  it('maps join errors to Spanish copy', async () => {
    connector.join.mockResolvedValueOnce(null);
    expect(await client.joinRoom('ZZZZZZ', 'Ana')).toEqual({ ok: false, error: 'Sala no encontrada.' });

    connector.join.mockRejectedValueOnce(new Error('Room is full.'));
    expect(await client.joinRoom('BRX123', 'Ana')).toEqual({ ok: false, error: 'La sala está llena.' });

    connector.join.mockRejectedValueOnce(new Error('The match has already started.'));
    expect(await client.joinRoom('BRX123', 'Ana')).toEqual({ ok: false, error: 'La partida ya comenzó.' });
    expect(session.errorMessage()).toBe('La partida ya comenzó.');

    connector.join.mockRejectedValueOnce(Object.assign(new Error('room "x" not found'), { code: 522 }));
    expect((await client.joinRoom('BRX123', 'Ana')).error).toBe('Sala no encontrada.');
  });

  it('joins by code and marks a non-creator as guest, not host', async () => {
    const state = fakeState({ hostId: 'other' });
    state.players.set('other', player('other'));
    room = new FakeRoom(state);
    connector.join.mockResolvedValue(room);

    const res = await client.joinRoom('BRX123', 'Ana');
    expect(connector.join).toHaveBeenCalledWith('BRX123', { displayName: 'Ana', authToken: undefined });
    expect(res.ok).toBe(true);
    expect(session.isHost()).toBe(false);
    expect(session.lobbyPlayers().map((p) => [p.playerId, p.isHost])).toEqual([
      ['me', false],
      ['other', true]
    ]);
  });

  it('starts: resolves ok when the phase turns to playing, and switches music', async () => {
    await created();
    const started = client.startMatch();
    expect(room.sent).toEqual([{ type: 'start', payload: undefined }]);

    room.patch(fakeState({ phase: 'playing' }));
    expect(await started).toEqual({ ok: true });
    expect(session.status()).toBe('playing');
    expect(audio.loop).toHaveBeenCalledWith('game-song');
  });

  it('starts: a rejected start resolves with a Spanish error', async () => {
    await created();
    const started = client.startMatch();
    room.message('rejected', { type: 'start', reason: 'not-enough-players' });
    expect(await started).toEqual({ ok: false, error: 'Se necesitan al menos 2 jugadores para empezar.' });
  });

  it('builds the HUD from the local player and the zone', async () => {
    await created();
    room.patch(
      fakeState({
        phase: 'playing',
        timeMs: 10_000,
        aliveCount: 3,
        playerCount: 4,
        players: new Map([['me', player('me', { health: 50, ammo: 3, boostUntil: 12_500 })]]),
        zone: { x: 1, y: 1, radius: 100, targetRadius: 50, stage: 2, shrinking: true, phaseEndsAt: 15_000, damagePerSecond: 15 }
      })
    );
    expect(client.hud()).toMatchObject({
      health: 50,
      ammo: 3,
      maxAmmo: 20,
      boostSeconds: 3,
      aliveCount: 3,
      playerCount: 4,
      zoneStage: 2,
      zoneShrinking: true,
      zoneSeconds: 5
    });
  });

  describe('chest questions', () => {
    const question: QuestionMessage = {
      chestId: 'c1',
      text: '¿Planeta más grande?',
      choices: ['Marte', 'Júpiter', 'Venus', 'Tierra'],
      seconds: 15,
      deadline: 25_000
    };
    const playing = (answering: boolean, timeMs = 10_000) =>
      fakeState({ phase: 'playing', timeMs, players: new Map([['me', player('me', { answering })]]) });

    beforeEach(async () => {
      await created();
      room.patch(playing(false));
    });

    it('keeps the question open until the server shows answering, then closes it when answering turns false', () => {
      room.message('question', question);
      expect(client.question()).toMatchObject({ chestId: 'c1', chosenIndex: null });
      expect(client.questionsServed()).toBe(1);

      // The question message arrives before the patch with answering = true.
      room.patch(playing(false));
      expect(client.question()).not.toBeNull();

      room.patch(playing(true));
      client.answer(1);
      expect(room.sent.at(-1)).toEqual({ type: 'answer', payload: { chestId: 'c1', choiceIndex: 1 } });
      client.answer(2); // only the first answer is sent
      expect(room.sent.filter((m) => m.type === 'answer')).toHaveLength(1);

      // Resolved: answering false closes the UI even if no chestResult ever arrives.
      room.patch(playing(false));
      expect(client.question()).toBeNull();
    });

    it('shows the result with the loot and the question it belonged to', () => {
      room.message('question', question);
      room.patch(playing(true));
      room.patch(playing(false));
      const result: ChestResultMessage = { chestId: 'c1', outcome: 'correct', correctIndex: 1, loot: { kind: 'ammo', amount: 6 } };
      room.message('chestResult', result);

      expect(client.feedback()).toEqual({ result, question: expect.objectContaining({ chestId: 'c1', text: question.text }) });
      expect(client.questionsCorrect()).toBe(1);
      expect(audio.play).toHaveBeenCalledWith('success-sound');
    });

    it('closes a question whose answering patch never came once its deadline has passed', () => {
      room.message('question', question);
      room.patch(playing(false, question.deadline + 5_000));
      expect(client.question()).toBeNull();
    });

    it('closes the question when the player is knocked out', () => {
      room.message('question', question);
      room.patch(playing(true));
      room.patch(fakeState({ phase: 'playing', players: new Map([['me', player('me', { alive: false, answering: false })]]) }));
      expect(client.question()).toBeNull();
      expect(client.hud()?.alive).toBe(false);
    });

    it('blocks throws and chest opening while a question is open', () => {
      room.message('question', question);
      const before = room.sent.length;
      client.sendAttack(1, 0);
      client.openChest('c2');
      expect(room.sent.length).toBe(before);
    });

    it('shows a notice when opening a chest is rejected', () => {
      room.message('rejected', { type: 'openChest', reason: 'out-of-range' });
      expect(client.notice()).toBe('Acercate más al cofre.');
    });
  });

  it('builds standings at the end with the winner first', async () => {
    await created();
    const state = fakeState({ phase: 'ended', winnerId: 'other' });
    state.players.set('me', player('me', { alive: false, placement: 2, kills: 1 }));
    state.players.set('other', player('other', { placement: 1, kills: 3 }));
    room.patch(state);

    expect(session.status()).toBe('ended');
    expect(client.standings().map((s) => [s.playerId, s.placement, s.isWinner, s.isMe])).toEqual([
      ['other', 1, true, false],
      ['me', 2, false, true]
    ]);
    expect(audio.loop).toHaveBeenLastCalledWith('lobby-song');
  });

  it('flags an unexpected disconnect, but not its own leave', async () => {
    await created();
    room.drop();
    expect(client.connectionLost()).toBe(true);

    client.leaveRoom();
    expect(room.leave).toHaveBeenCalledWith(true);
    expect(client.connectionLost()).toBe(false);
    room.drop();
    expect(client.connectionLost()).toBe(false);
    expect(client.phase()).toBe('lobby');
  });
});
