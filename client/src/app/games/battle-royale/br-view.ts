import type { LobbyPlayer } from '@eduquest/shared/platform/events';
import { BR_JOIN_ERROR, type RejectReason } from '@eduquest/shared/games/battle-royale/messages';
import {
  BR_CHEST_STATE,
  type BrChestView,
  type BrPhase,
  type BrPlayerView,
  type BrSyncedState
} from '@eduquest/shared/games/battle-royale/state';
import type { RoomStatus } from '../../core/room-session.service';

// Pure mapping from the synced battle royale state (and server messages) to
// what the UI shows. No Angular, no Phaser: unit-tested in br-view.spec.ts.

export const ROOM_NOT_FOUND = 'Sala no encontrada.';
export const GENERIC_ERROR = 'No se pudo conectar con la sala. Intentá de nuevo.';
export const CONNECTION_LOST = 'Se perdió la conexión con la sala.';

/** Colyseus `ErrorCode.MATCHMAKE_INVALID_ROOM_ID`: the room id no longer exists. */
const MATCHMAKE_INVALID_ROOM_ID = 522;

const JOIN_ERROR_COPY: Record<string, string> = {
  [BR_JOIN_ERROR.roomFull]: 'La sala está llena.',
  [BR_JOIN_ERROR.notInLobby]: 'La partida ya comenzó.',
  [BR_JOIN_ERROR.quizNotFound]: 'No se pudo cargar el cuestionario elegido.',
  [BR_JOIN_ERROR.quizRequired]: 'Elegí un cuestionario para crear la sala.',
  [BR_JOIN_ERROR.displayNameRequired]: 'Ingresá un nombre para mostrar.'
};

/** Spanish UI copy for a rejected Colyseus `create`/`joinById` (or a failed lookup). */
export function joinErrorMessage(err: unknown): string {
  const message = err instanceof Error ? err.message : typeof err === 'string' ? err : '';
  const copy = JOIN_ERROR_COPY[message];
  if (copy) return copy;
  const code = typeof err === 'object' && err !== null ? (err as { code?: unknown }).code : undefined;
  if (code === MATCHMAKE_INVALID_ROOM_ID) return ROOM_NOT_FOUND;
  return GENERIC_ERROR;
}

const START_REJECT_COPY: Partial<Record<RejectReason, string>> = {
  'not-enough-players': 'Se necesitan al menos 2 jugadores para empezar.',
  'not-host': 'Solo el anfitrión puede iniciar la partida.',
  'not-lobby': 'La partida ya comenzó.'
};

export function startRejectMessage(reason: RejectReason): string {
  return START_REJECT_COPY[reason] ?? GENERIC_ERROR;
}

const OPEN_CHEST_REJECT_COPY: Partial<Record<RejectReason, string>> = {
  'out-of-range': 'Acercate más al cofre.',
  'chest-unavailable': 'Ese cofre ya no está disponible.',
  'already-answering': 'Ya estás respondiendo una pregunta.',
  'knocked-out': 'Estás fuera de juego.',
  'not-playing': 'La partida no está en curso.'
};

export function openChestRejectMessage(reason: RejectReason): string {
  return OPEN_CHEST_REJECT_COPY[reason] ?? 'No se pudo abrir el cofre.';
}

export function roomStatusForPhase(phase: BrPhase | string | undefined): RoomStatus {
  return phase === 'playing' || phase === 'ended' ? phase : 'lobby';
}

/** Players in join order (the order of the synced map), host flagged. */
export function lobbyPlayersFrom(state: BrSyncedState): LobbyPlayer[] {
  const players: LobbyPlayer[] = [];
  state.players.forEach((player, id) => {
    players.push({ playerId: id, displayName: player.name, isHost: id === state.hostId });
  });
  return players;
}

export function sameLobbyPlayers(a: readonly LobbyPlayer[], b: readonly LobbyPlayer[]): boolean {
  return (
    a.length === b.length &&
    a.every((p, i) => p.playerId === b[i].playerId && p.displayName === b[i].displayName && p.isHost === b[i].isHost)
  );
}

export type HeartFill = 'full' | 'half' | 'empty';

/** Five hearts of `heartHp` each; a partly lost heart (e.g. zone damage) shows as half. */
export function heartsFor(health: number, heartHp = 20, hearts = 5): HeartFill[] {
  return Array.from({ length: hearts }, (_, i): HeartFill => {
    const inHeart = health - i * heartHp;
    if (inHeart >= heartHp) return 'full';
    if (inHeart > 0) return 'half';
    return 'empty';
  });
}

/** What the HUD shows for the local player; a plain object so signal equality can skip unchanged patches. */
export interface BrHud {
  health: number;
  maxHealth: number;
  ammo: number;
  maxAmmo: number;
  /** Whole seconds of speed boost left; 0 when not boosted. */
  boostSeconds: number;
  alive: boolean;
  answering: boolean;
  kills: number;
  placement: number;
  aliveCount: number;
  playerCount: number;
  zoneStage: number;
  zoneShrinking: boolean;
  /** Whole seconds until the zone's current wait/shrink ends; 0 when final. */
  zoneSeconds: number;
}

export function hudFrom(state: BrSyncedState, sessionId: string): BrHud | null {
  const me = state.players.get(sessionId);
  if (!me) return null;
  const zone = state.zone;
  return {
    health: me.health,
    maxHealth: state.maxHealth || 100,
    ammo: me.ammo,
    maxAmmo: state.maxAmmo,
    boostSeconds: Math.max(0, Math.ceil((me.boostUntil - state.timeMs) / 1000)),
    alive: me.alive,
    answering: me.answering,
    kills: me.kills,
    placement: me.placement,
    aliveCount: state.aliveCount,
    playerCount: state.playerCount,
    zoneStage: zone?.stage ?? 0,
    zoneShrinking: zone?.shrinking ?? false,
    zoneSeconds: zone && zone.phaseEndsAt > 0 ? Math.max(0, Math.ceil((zone.phaseEndsAt - state.timeMs) / 1000)) : 0
  };
}

export function sameHud(a: BrHud | null, b: BrHud | null): boolean {
  if (a === b) return true;
  if (!a || !b) return false;
  return (Object.keys(a) as (keyof BrHud)[]).every((key) => a[key] === b[key]);
}

/** Whole seconds left on a chest question (deadline and `timeMs` are both match time). */
export function questionSecondsLeft(deadline: number, timeMs: number): number {
  return Math.max(0, Math.ceil((deadline - timeMs) / 1000));
}

/**
 * The closest closed chest the player can open from where they stand, or
 * undefined. A small margin under the server's range absorbs position
 * rounding, so the hint never offers a chest the server would reject.
 */
export function nearestOpenableChest(
  state: BrSyncedState,
  x: number,
  y: number,
  margin = 4
): BrChestView | undefined {
  const range = Math.max(0, state.chestRange - margin);
  const rangeSq = range * range;
  let best: BrChestView | undefined;
  let bestSq = Infinity;
  state.chests.forEach((chest) => {
    if (chest.state !== BR_CHEST_STATE.closed) return;
    const d = (chest.x - x) ** 2 + (chest.y - y) ** 2;
    if (d <= rangeSq && d < bestSq) {
      best = chest;
      bestSq = d;
    }
  });
  return best;
}

export interface BrStanding {
  playerId: string;
  name: string;
  placement: number;
  kills: number;
  isMe: boolean;
  isWinner: boolean;
}

/** Final (or current) standings: placed players by placement, players still in the match first. */
export function standingsFrom(state: BrSyncedState, sessionId: string): BrStanding[] {
  const rows: BrStanding[] = [];
  state.players.forEach((player: BrPlayerView, id) => {
    rows.push({
      playerId: id,
      name: player.name,
      placement: player.placement,
      kills: player.kills,
      isMe: id === sessionId,
      isWinner: !!state.winnerId && id === state.winnerId
    });
  });
  const rank = (p: BrStanding) => (p.placement === 0 ? 0 : p.placement);
  return rows.sort((a, b) => rank(a) - rank(b) || b.kills - a.kills || a.name.localeCompare(b.name));
}

/**
 * 30 hues spread around the color wheel, interleaved so neighbours in the
 * list differ a lot, at two lightness levels: distinct tints for a full room.
 */
export const PLAYER_TINTS: readonly number[] = Array.from({ length: 30 }, (_, i) => {
  const hue = ((i * 7) % 30) * 12; // 7 is coprime with 30: visits every hue once
  const lightness = i % 2 === 0 ? 0.58 : 0.45;
  return hslToRgb(hue / 360, 0.75, lightness);
});

/**
 * Deterministic per-player tint from the set of ids in the match: every
 * client sees the same ids, so sorting them gives everyone the same colors,
 * and up to 30 players never share one.
 */
export function tintsFor(ids: readonly string[]): Map<string, number> {
  const sorted = [...ids].sort();
  return new Map(sorted.map((id, i) => [id, PLAYER_TINTS[i % PLAYER_TINTS.length]]));
}

function hslToRgb(h: number, s: number, l: number): number {
  const q = l < 0.5 ? l * (1 + s) : l + s - l * s;
  const p = 2 * l - q;
  const channel = (t: number) => {
    let x = t;
    if (x < 0) x += 1;
    if (x > 1) x -= 1;
    if (x < 1 / 6) return p + (q - p) * 6 * x;
    if (x < 1 / 2) return q;
    if (x < 2 / 3) return p + (q - p) * (2 / 3 - x) * 6;
    return p;
  };
  const r = Math.round(channel(h + 1 / 3) * 255);
  const g = Math.round(channel(h) * 255);
  const b = Math.round(channel(h - 1 / 3) * 255);
  return (r << 16) | (g << 8) | b;
}
