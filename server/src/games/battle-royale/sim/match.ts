import type { Balance } from '../balance.js';
import type { Arena } from '../map/arena.js';
import type { Vec2 } from './geometry.js';
import { applyDamage } from './health.js';
import { currentSpeed, movePlayer } from './movement.js';
import { stepProjectile, tryThrow } from './projectiles.js';
import { createRng, shuffled } from './rng.js';
import type { SimPlayer, SimProjectile } from './types.js';
import { checkWinCondition, nextKnockOutPlacement } from './win.js';
import { isOutsideZone, zoneAt, zoneDamagePerInterval, type ZoneSnapshot } from './zone.js';

/**
 * One match of the battle royale as plain data plus a `stepMatch` that
 * advances it. No Colyseus here: the room feeds sanitized inputs in, steps
 * it on the fixed tick and mirrors the result into the synced schema.
 */
export interface MatchSim {
  arena: Arena;
  balance: Balance;
  /** Match time, ms since start (advanced by `stepMatch`, not the wall clock). */
  timeMs: number;
  /** In join order. */
  players: Map<string, SimPlayer>;
  projectiles: Map<string, SimProjectile>;
  zone: ZoneSnapshot;
  /** Match time of the next zone damage application. */
  nextZoneDamageMs: number;
  knockOutOrder: string[];
  /**
   * Players of the latest knock-out batch (one tick's resolution, or a single
   * `knockOut` call outside a tick). They share a placement; in a draw they
   * share first place.
   */
  lastKnockOuts: string[];
  ended: boolean;
  winnerId: string | undefined;
  nextProjectileSeq: number;
}

export interface KnockOutEvent {
  playerId: string;
  /** Who threw the mudball; undefined for the zone or a disconnect. */
  byId: string | undefined;
  placement: number;
}

export interface StepEvents {
  thrown: string[];
  hits: Array<{ projectileId: string; ownerId: string; targetId: string }>;
  removedProjectiles: string[];
  knockOuts: KnockOutEvent[];
  ended: boolean;
}

export interface CreateMatchOptions {
  arena: Arena;
  balance: Balance;
  /** Player ids in join order. */
  playerIds: readonly string[];
  /** Spawn shuffle seed (e.g. the Colyseus room id). */
  seed: string | number;
}

export function createMatch({ arena, balance, playerIds, seed }: CreateMatchOptions): MatchSim {
  if (playerIds.length > arena.spawnPoints.length) {
    throw new Error(`Arena has ${arena.spawnPoints.length} spawn points for ${playerIds.length} players`);
  }
  const spawns = shuffled(arena.spawnPoints, createRng(`spawns:${seed}`));
  const center = arena.size / 2;
  const players = new Map<string, SimPlayer>();
  playerIds.forEach((id, i) => {
    const spawn = spawns[i]!;
    // Face the middle of the map.
    const dx = center - spawn.x;
    const dy = center - spawn.y;
    const len = Math.hypot(dx, dy) || 1;
    players.set(id, {
      id,
      x: spawn.x,
      y: spawn.y,
      aimX: dx / len,
      aimY: dy / len,
      health: balance.maxHealth,
      ammo: balance.startAmmo,
      alive: true,
      kills: 0,
      boostUntilMs: 0,
      lastThrowMs: -Infinity,
      placement: 0,
      knockedOutAtMs: undefined,
      moveX: 0,
      moveY: 0,
      pendingAttack: undefined
    });
  });
  return {
    arena,
    balance,
    timeMs: 0,
    players,
    projectiles: new Map(),
    zone: zoneAt(0, arena.size, balance.zoneStages),
    nextZoneDamageMs: balance.zoneDamageIntervalMs,
    knockOutOrder: [],
    lastKnockOuts: [],
    ended: false,
    winnerId: undefined,
    nextProjectileSeq: 1
  };
}

/** Stores the latest movement input (already sanitized). Ignored for knocked-out players. */
export function setMoveInput(match: MatchSim, playerId: string, move: Vec2): void {
  const player = match.players.get(playerId);
  if (!player?.alive || match.ended) return;
  player.moveX = move.x;
  player.moveY = move.y;
}

/** Queues a throw for the next tick (latest aim wins); cooldown and ammo are checked when it runs. */
export function requestAttack(match: MatchSim, playerId: string, aim: Vec2): void {
  const player = match.players.get(playerId);
  if (!player?.alive || match.ended) return;
  player.pendingAttack = aim;
}

/**
 * Knocks a player out of the match outside a tick (e.g. an expired
 * disconnect): placement = players still in the match before it, credit to
 * `byId` (if another player), inputs cleared. Returns the event, or
 * undefined if they were already out.
 */
export function knockOut(match: MatchSim, playerId: string, byId?: string): KnockOutEvent | undefined {
  const ko = knockOutWithPlacement(match, playerId, byId, nextKnockOutPlacement(match.players.values()));
  if (ko) match.lastKnockOuts = [playerId];
  return ko;
}

function knockOutWithPlacement(
  match: MatchSim,
  playerId: string,
  byId: string | undefined,
  placement: number
): KnockOutEvent | undefined {
  const player = match.players.get(playerId);
  if (!player?.alive) return undefined;
  player.alive = false;
  player.health = 0;
  player.placement = placement;
  player.knockedOutAtMs = match.timeMs;
  player.moveX = 0;
  player.moveY = 0;
  player.pendingAttack = undefined;
  match.knockOutOrder.push(playerId);
  const credited = byId !== undefined && byId !== playerId ? match.players.get(byId) : undefined;
  if (credited) credited.kills += 1;
  return { playerId, byId: credited?.id, placement };
}

/**
 * Ends the match if at most one player is left: the survivor gets
 * placement 1. If nobody is left (everyone remaining knocked out together)
 * it is a draw: no winner, and the last knock-out batch shares placement 1.
 * Safe to call repeatedly.
 */
export function resolveWinCondition(match: MatchSim): boolean {
  if (match.ended) return true;
  const { ended, winnerId } = checkWinCondition(match.players.values());
  if (!ended) return false;
  match.ended = true;
  match.winnerId = winnerId;
  if (winnerId) {
    const winner = match.players.get(winnerId)!;
    winner.placement = 1;
    winner.moveX = 0;
    winner.moveY = 0;
    winner.pendingAttack = undefined;
  } else {
    for (const id of match.lastKnockOuts) match.players.get(id)!.placement = 1;
  }
  return true;
}

/**
 * Advances the match by `dtSeconds`: movement, throws, mudball flight and
 * hits, zone shrink and damage, then the win condition. Order within a tick:
 * players move first, then new and existing mudballs fly, so a throw and a
 * dodge on the same tick resolve against the new positions.
 */
export function stepMatch(match: MatchSim, dtSeconds: number): StepEvents {
  const events: StepEvents = { thrown: [], hits: [], removedProjectiles: [], knockOuts: [], ended: match.ended };
  if (match.ended || !(dtSeconds > 0)) return events;
  const { balance, arena } = match;
  match.timeMs += dtSeconds * 1000;
  // Everyone knocked out during this tick shares one placement, taken before
  // any of them is out, so the result never depends on iteration order.
  const tickPlacement = nextKnockOutPlacement(match.players.values());
  const tickKnockOuts: string[] = [];
  const knockOutThisTick = (playerId: string, byId?: string) => {
    const ko = knockOutWithPlacement(match, playerId, byId, tickPlacement);
    if (!ko) return;
    tickKnockOuts.push(playerId);
    events.knockOuts.push(ko);
  };

  for (const player of match.players.values()) {
    if (!player.alive) continue;
    const speed = currentSpeed(player, match.timeMs, balance);
    const next = movePlayer(player, { x: player.moveX, y: player.moveY }, speed, dtSeconds, balance.playerRadius, arena);
    player.x = next.x;
    player.y = next.y;
  }

  for (const player of match.players.values()) {
    const aim = player.pendingAttack;
    player.pendingAttack = undefined;
    if (!aim) continue;
    const result = tryThrow(player, aim, match.timeMs, `m${match.nextProjectileSeq}`, balance);
    if (!result.ok) continue;
    match.nextProjectileSeq++;
    match.projectiles.set(result.projectile.id, result.projectile);
    events.thrown.push(result.projectile.id);
  }

  for (const projectile of match.projectiles.values()) {
    const outcome = stepProjectile(projectile, dtSeconds, match.players.values(), arena, balance);
    if (outcome.kind === 'flying') continue;
    match.projectiles.delete(projectile.id);
    events.removedProjectiles.push(projectile.id);
    if (outcome.kind !== 'hit') continue;
    events.hits.push({ projectileId: projectile.id, ownerId: projectile.ownerId, targetId: outcome.targetId });
    const target = match.players.get(outcome.targetId)!;
    if (applyDamage(target, balance.mudballDamage)) knockOutThisTick(target.id, projectile.ownerId);
  }

  match.zone = zoneAt(match.timeMs, arena.size, balance.zoneStages);
  while (match.timeMs >= match.nextZoneDamageMs) {
    match.nextZoneDamageMs += balance.zoneDamageIntervalMs;
    const damage = zoneDamagePerInterval(match.zone.damagePerSecond, balance.zoneDamageIntervalMs);
    for (const player of match.players.values()) {
      if (!player.alive || !isOutsideZone(match.zone, player.x, player.y)) continue;
      if (applyDamage(player, damage)) knockOutThisTick(player.id);
    }
  }

  if (tickKnockOuts.length > 0) match.lastKnockOuts = tickKnockOuts;
  events.ended = resolveWinCondition(match);
  // A draw: the events report the shared first place.
  if (events.ended && match.winnerId === undefined) {
    for (const ko of events.knockOuts) ko.placement = match.players.get(ko.playerId)!.placement;
  }
  return events;
}
