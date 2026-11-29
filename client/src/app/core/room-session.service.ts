import { Injectable, Injector, inject, signal } from '@angular/core';
import { HttpClient, HttpErrorResponse } from '@angular/common/http';
import { Router } from '@angular/router';
import { firstValueFrom } from 'rxjs';
import { environment } from '../../environments/environment';
import { AudioService } from './audio.service';
import { findGame, type ClientGameDefinition } from './games';
import type { GameRoomClient } from './game-room-client';
import type {
  LobbyPlayer,
  LeaderboardEntry,
  PlacementEntry,
  MatchQuestionStat,
  QuizGlobalStats,
  MatchEndedPlayer,
  RoomCreateResponse,
  RoomJoinResponse,
  RoomStartResponse
} from '@eduquest/shared/platform/events';

/** Phase-agnostic room status; each game maps its own phases onto it. */
export type RoomStatus = 'lobby' | 'playing' | 'ended';

/** Body of the platform's `GET /rooms/:code`. */
interface RoomLookupResponse {
  code: string;
  gameId: string;
  status: RoomStatus | 'unknown';
}

const ROOM_NOT_FOUND = 'Sala no encontrada.';
const GENERIC_ERROR = 'No se pudo conectar con la sala. Intentá de nuevo.';

/**
 * Platform room-session store: the game-agnostic room, lobby, leaderboard
 * and end-of-match state that the lobby, leaderboard, victory sequence and
 * end-stats panel read. Games write into it from their own transport (see
 * `GameRoomClient`); the platform never talks to a game transport directly.
 */
@Injectable({ providedIn: 'root' })
export class RoomSession {
  private readonly audioService = inject(AudioService);
  private readonly http = inject(HttpClient);
  private readonly router = inject(Router);
  private readonly injector = inject(Injector);

  /** Registry id of the game the current room belongs to; null outside a room. */
  readonly gameId = signal<string | null>(null);
  readonly roomCode = signal<string | null>(null);
  readonly inviteLink = signal<string | null>(null);
  readonly playerId = signal<string | null>(null);
  readonly isHost = signal(false);

  readonly lobbyPlayers = signal<LobbyPlayer[]>([]);

  readonly status = signal<RoomStatus>('lobby');
  readonly totalQuestions = signal(0);

  readonly leaderboard = signal<LeaderboardEntry[]>([]);
  readonly finalPlacements = signal<PlacementEntry[]>([]);
  // Populated only once the match ends — lets the live end screen mirror
  // the historical match-detail page (same averages, same per-question
  // breakdown) without a separate HTTP round-trip.
  readonly endedQuizTitle = signal<string | null>(null);
  readonly matchAverageGrade = signal<number | null>(null);
  readonly questionStats = signal<MatchQuestionStat[]>([]);
  readonly quizGlobalStats = signal<QuizGlobalStats | null>(null);
  // Null when match persistence failed — drill-down into individual
  // player answers isn't available for this match in that case.
  readonly matchId = signal<string | null>(null);
  readonly matchPlayers = signal<MatchEndedPlayer[]>([]);

  readonly errorMessage = signal<string | null>(null);

  private client: GameRoomClient | null = null;

  constructor() {
    // The room status is 'lobby' from page load, before any room is created
    // or joined — so lobby-song's initial loop() call has to happen here
    // rather than in a game's phase-transition handler.
    this.audioService.loop('lobby-song');
  }

  /** Creates a room for `gameId` through that game's client, then enters the game's route. */
  async createRoom(gameId: string, displayName: string, quizId?: string): Promise<RoomCreateResponse> {
    const game = findGame(gameId);
    if (!game) return this.fail(GENERIC_ERROR);
    try {
      const client = await this.clientFor(game);
      const res = await client.createRoom(displayName, quizId);
      if (res.ok) await this.enter(game);
      return res;
    } catch {
      // e.g. the lazy game chunk failed to load after a redeploy.
      return this.fail(GENERIC_ERROR);
    }
  }

  /** Resolves the room's game with `GET /rooms/:code`, joins through that game's client, then enters its route. */
  async joinRoom(roomCode: string, displayName: string): Promise<RoomJoinResponse> {
    let lookup: RoomLookupResponse | null;
    try {
      lookup = await this.lookupRoom(roomCode);
    } catch {
      return this.fail(GENERIC_ERROR);
    }
    const game = findGame(lookup?.gameId);
    if (!game) return this.fail(ROOM_NOT_FOUND);
    try {
      const client = await this.clientFor(game);
      const res = await client.joinRoom(roomCode, displayName);
      if (res.ok) await this.enter(game);
      return res;
    } catch {
      return this.fail(GENERIC_ERROR);
    }
  }

  startMatch(): Promise<RoomStartResponse> {
    if (!this.client) return Promise.resolve(this.fail(GENERIC_ERROR));
    return this.client.startMatch();
  }

  /** Leaves the finished room, resets all room state and returns to the lobby entry screen. */
  leaveRoom(): void {
    this.client?.leaveRoom();

    this.gameId.set(null);
    this.roomCode.set(null);
    this.inviteLink.set(null);
    this.playerId.set(null);
    this.isHost.set(false);
    this.lobbyPlayers.set([]);
    this.status.set('lobby');
    this.totalQuestions.set(0);
    this.leaderboard.set([]);
    this.finalPlacements.set([]);
    this.endedQuizTitle.set(null);
    this.matchAverageGrade.set(null);
    this.questionStats.set([]);
    this.quizGlobalStats.set(null);
    this.matchId.set(null);
    this.matchPlayers.set([]);
    this.errorMessage.set(null);

    void this.router.navigate(['/']);
  }

  /** Route of the game the current room belongs to, or null when not in a room. */
  activeGameRoute(): string | null {
    if (!this.roomCode()) return null;
    return findGame(this.gameId())?.route ?? null;
  }

  private async clientFor(game: ClientGameDefinition): Promise<GameRoomClient> {
    const client = this.injector.get(await game.loadClient());
    this.client = client;
    return client;
  }

  private async enter(game: ClientGameDefinition): Promise<void> {
    this.gameId.set(game.id);
    await this.router.navigate([game.route]);
  }

  /** Null when the server reports the code as unknown (404). */
  private async lookupRoom(roomCode: string): Promise<RoomLookupResponse | null> {
    try {
      return await firstValueFrom(
        this.http.get<RoomLookupResponse>(`${environment.apiUrl}/rooms/${encodeURIComponent(roomCode)}`)
      );
    } catch (err) {
      if (err instanceof HttpErrorResponse && err.status === 404) return null;
      throw err;
    }
  }

  private fail(error: string): { ok: false; error: string } {
    this.errorMessage.set(error);
    return { ok: false, error };
  }
}
