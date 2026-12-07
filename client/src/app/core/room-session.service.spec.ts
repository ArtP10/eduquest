import { TestBed } from '@angular/core/testing';
import { provideHttpClient } from '@angular/common/http';
import { HttpTestingController, provideHttpClientTesting } from '@angular/common/http/testing';
import { Router, provideRouter } from '@angular/router';
import { vi } from 'vitest';
import { environment } from '../../environments/environment';
import { AudioService } from './audio.service';
import { RoomSession } from './room-session.service';
import { GAME_REGISTRY, findGame } from './games';
import { JumperSocketService } from '../games/jumper/jumper-socket.service';
import { BattleRoyaleClient } from '../games/battle-royale/battle-royale-client';

/** Lets pending promise continuations (dynamic import, injector lookup) run. */
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('RoomSession', () => {
  let session: RoomSession;
  let http: HttpTestingController;
  let navigate: ReturnType<typeof vi.fn>;
  let jumper: {
    createRoom: ReturnType<typeof vi.fn>;
    joinRoom: ReturnType<typeof vi.fn>;
    startMatch: ReturnType<typeof vi.fn>;
    leaveRoom: ReturnType<typeof vi.fn>;
  };
  let battleRoyale: typeof jumper;

  beforeEach(() => {
    jumper = {
      createRoom: vi.fn().mockResolvedValue({ ok: true, roomCode: 'ABC123' }),
      joinRoom: vi.fn().mockResolvedValue({ ok: true, roomCode: 'ABC123' }),
      startMatch: vi.fn().mockResolvedValue({ ok: true }),
      leaveRoom: vi.fn()
    };
    battleRoyale = {
      createRoom: vi.fn().mockResolvedValue({ ok: true, roomCode: 'BRX123' }),
      joinRoom: vi.fn().mockResolvedValue({ ok: true, roomCode: 'BRX123' }),
      startMatch: vi.fn().mockResolvedValue({ ok: true }),
      leaveRoom: vi.fn()
    };
    TestBed.configureTestingModule({
      providers: [
        provideRouter([]),
        provideHttpClient(),
        provideHttpClientTesting(),
        { provide: AudioService, useValue: { play: vi.fn(), loop: vi.fn(), stopLoop: vi.fn() } },
        { provide: JumperSocketService, useValue: jumper },
        { provide: BattleRoyaleClient, useValue: battleRoyale }
      ]
    });
    navigate = vi.spyOn(TestBed.inject(Router), 'navigate').mockResolvedValue(true) as unknown as ReturnType<typeof vi.fn>;
    session = TestBed.inject(RoomSession);
    http = TestBed.inject(HttpTestingController);
  });

  afterEach(() => http.verify());

  it('registers jumper (the default) and battle-royale, with their lazy routes and player limits', () => {
    expect(GAME_REGISTRY.map((g) => g.id)).toEqual(['jumper', 'battle-royale']);
    const jumperGame = findGame('jumper')!;
    expect(jumperGame.route).toBe('/games/jumper');
    expect(jumperGame.minPlayers).toBe(1);
    expect(jumperGame.maxPlayers).toBeGreaterThanOrEqual(jumperGame.minPlayers);
    const br = findGame('battle-royale')!;
    expect(br.route).toBe('/games/battle-royale');
    expect(br.minPlayers).toBe(2);
    expect(br.maxPlayers).toBe(30);
  });

  it('shows "Sala no encontrada." and does not join when the code is unknown', async () => {
    const result = session.joinRoom('ZZZZZZ', 'Ana');
    http.expectOne(`${environment.apiUrl}/rooms/ZZZZZZ`).flush({ error: 'Room not found.' }, { status: 404, statusText: 'Not Found' });

    expect(await result).toEqual({ ok: false, error: 'Sala no encontrada.' });
    expect(session.errorMessage()).toBe('Sala no encontrada.');
    expect(jumper.joinRoom).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('resolves the game by code, joins through its client and enters its route', async () => {
    const result = session.joinRoom('ABC123', 'Ana');
    http.expectOne(`${environment.apiUrl}/rooms/ABC123`).flush({ code: 'ABC123', gameId: 'jumper', status: 'lobby' });

    expect((await result).ok).toBe(true);
    expect(jumper.joinRoom).toHaveBeenCalledWith('ABC123', 'Ana');
    expect(session.gameId()).toBe('jumper');
    expect(navigate).toHaveBeenCalledWith(['/games/jumper']);
  });

  it('keeps the user on the lobby when the game rejects the join', async () => {
    jumper.joinRoom.mockResolvedValue({ ok: false, error: 'Esta sala ya comenzó y ya no se puede unir.' });
    const result = session.joinRoom('ABC123', 'Ana');
    http.expectOne(`${environment.apiUrl}/rooms/ABC123`).flush({ code: 'ABC123', gameId: 'jumper', status: 'playing' });

    expect((await result).ok).toBe(false);
    expect(session.gameId()).toBeNull();
    expect(navigate).not.toHaveBeenCalled();
  });

  it('creates a room through the chosen game client and enters its route', async () => {
    const result = await session.createRoom('jumper', 'Ana', 'quiz-1');
    await flush();

    expect(result.ok).toBe(true);
    expect(jumper.createRoom).toHaveBeenCalledWith('Ana', 'quiz-1');
    expect(navigate).toHaveBeenCalledWith(['/games/jumper']);
  });

  it('creates a battle royale room through its own client, not Jumper', async () => {
    const result = await session.createRoom('battle-royale', 'Ana', 'quiz-1');
    await flush();

    expect(result.ok).toBe(true);
    expect(battleRoyale.createRoom).toHaveBeenCalledWith('Ana', 'quiz-1');
    expect(jumper.createRoom).not.toHaveBeenCalled();
    expect(session.gameId()).toBe('battle-royale');
    expect(navigate).toHaveBeenCalledWith(['/games/battle-royale']);
  });

  it('joins a battle royale room when the code belongs to that game', async () => {
    const result = session.joinRoom('BRX123', 'Ana');
    http.expectOne(`${environment.apiUrl}/rooms/BRX123`).flush({ code: 'BRX123', gameId: 'battle-royale', status: 'lobby' });

    expect((await result).ok).toBe(true);
    expect(battleRoyale.joinRoom).toHaveBeenCalledWith('BRX123', 'Ana');
    expect(jumper.joinRoom).not.toHaveBeenCalled();
    expect(navigate).toHaveBeenCalledWith(['/games/battle-royale']);
  });

  it('delegates start/leave to the active game client and resets room state on leave', async () => {
    await session.createRoom('jumper', 'Ana', 'quiz-1');
    session.roomCode.set('ABC123');
    session.status.set('ended');

    await session.startMatch();
    expect(jumper.startMatch).toHaveBeenCalled();

    session.leaveRoom();
    expect(jumper.leaveRoom).toHaveBeenCalled();
    expect(session.roomCode()).toBeNull();
    expect(session.gameId()).toBeNull();
    expect(session.status()).toBe('lobby');
    expect(navigate).toHaveBeenLastCalledWith(['/']);
  });
});
