import { randomBytes } from 'node:crypto';
import type { Balance } from '../balance.js';
import type { Arena } from '../map/arena.js';
import type { Vec2 } from './geometry.js';
import { consumeChest, createChests, lockChest, validateOpenChest, type OpenChestRejection, type SimChest } from './chests.js';
import { applyDamage } from './health.js';
import { applyLoot, lootTable, rollLoot, type LootGrant } from './loot.js';
import { currentSpeed, movePlayer } from './movement.js';
import { stepProjectile, tryThrow } from './projectiles.js';
import { createQuestionQueue, nextQuestionIndex, type QuestionQueue } from './questions.js';
import { createRng, shuffled, type Rng } from './rng.js';
import type { ChestOutcome, SimPlayer, SimProjectile } from './types.js';
import { checkWinCondition, knockOutBatchPlacement } from './win.js';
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
  ended: boolean;
  winnerId: string | undefined;
  nextProjectileSeq: number;
  /** Quiz questions, server-side only (correct indexes never leave the server). */
  questions: readonly SimQuestion[];
  chests: Map<string, SimChest>;
  /** Per-player question order. */
  questionQueues: Map<string, QuestionQueue>;
  /** Seeded loot roll stream of this match. */
  lootRng: Rng;
  /**
   * Chest questions resolved since the last drain. `stepMatch` drains it into
   * its events; after calls outside a tick (answer, disconnect, leave) the
   * room drains it with `takeChestResults`.
   */
  chestResults: ChestResolution[];
}

/** The part of a quiz question the simulation needs. */
export interface SimQuestion {
  correctIndex: number;
  /** Time limit, s. */
  seconds: number;
}

/**
 * A resolved chest question. Contains the correct index: it may only be sent
 * to `playerId` (as feedback after resolution), never broadcast or synced.
 */
export interface ChestResolution {
  playerId: string;
  chestId: string;
  questionIndex: number;
  outcome: ChestOutcome;
  correctIndex: number;
  /** Only for `correct`. */
  loot?: LootGrant;
}

/** A question handed to a player who opened a chest. */
export interface ServedQuestion {
  chestId: string;
  questionIndex: number;
  /** Time limit used, s. */
  seconds: number;
  /** Match time after which it times out. */
  deadlineMs: number;
}

export type OpenChestResult = { ok: true; question: ServedQuestion } | { ok: false; reason: OpenChestRejection };

/** Used when a quiz question has no usable time limit (then clamped like any other). */
export const FALLBACK_QUESTION_SECONDS = 20;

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
  /** Chest questions resolved this tick (timeouts, knock-out discards) and any queued since the last drain. */
  chestResults: ChestResolution[];
  ended: boolean;
}

export interface CreateMatchOptions {
  arena: Arena;
  balance: Balance;
  /** Player ids in join order. */
  playerIds: readonly string[];
  /** Spawn shuffle seed (e.g. the Colyseus room id); also seeds question order and loot. */
  seed: string | number;
  /**
   * Server-side secret mixed into the spawn, question-order and loot seeds,
   * so clients (who know the room id and their session id) can't predict
   * them. Never synced or sent. Defaults to 16 random bytes per match; tests
   * pass a fixed value for reproducibility.
   */
  seedSalt?: string;
  /** The room's quiz questions; no chest can be opened without any. */
  questions?: readonly SimQuestion[];
  /** Chest positions (from `scatterChestPositions` or a hand-placed list). */
  chestPositions?: readonly Vec2[];
}

export function createMatch({
  arena,
  balance,
  playerIds,
  seed,
  seedSalt = randomBytes(16).toString('hex'),
  questions = [],
  chestPositions = []
}: CreateMatchOptions): MatchSim {
  if (playerIds.length > arena.spawnPoints.length) {
    throw new Error(`Arena has ${arena.spawnPoints.length} spawn points for ${playerIds.length} players`);
  }
  const spawns = shuffled(arena.spawnPoints, createRng(`spawns:${seedSalt}:${seed}`));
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
      pendingAttack: undefined,
      answering: undefined,
      questionsServed: 0,
      questionsCorrect: 0,
      answerLog: []
    });
  });
  const questionQueues = new Map<string, QuestionQueue>();
  for (const id of playerIds) questionQueues.set(id, createQuestionQueue(questions.length, createRng(`questions:${seedSalt}:${seed}:${id}`)));
  return {
    arena,
    balance,
    timeMs: 0,
    players,
    projectiles: new Map(),
    zone: zoneAt(0, arena.size, balance.zoneStages),
    nextZoneDamageMs: balance.zoneDamageIntervalMs,
    knockOutOrder: [],
    ended: false,
    winnerId: undefined,
    nextProjectileSeq: 1,
    questions,
    chests: createChests(chestPositions),
    questionQueues,
    lootRng: createRng(`loot:${seedSalt}:${seed}`),
    chestResults: []
  };
}

/** Drops any movement and queued throw (e.g. on a disconnect). */
export function clearInputs(match: MatchSim, playerId: string): void {
  const player = match.players.get(playerId);
  if (!player) return;
  player.moveX = 0;
  player.moveY = 0;
  player.pendingAttack = undefined;
}

/** Stores the latest movement input (already sanitized). Ignored for knocked-out or answering players. */
export function setMoveInput(match: MatchSim, playerId: string, move: Vec2): void {
  const player = match.players.get(playerId);
  if (!player?.alive || match.ended || player.answering) return;
  player.moveX = move.x;
  player.moveY = move.y;
}

/**
 * Queues a throw for the next tick (latest aim wins); cooldown and ammo are
 * checked when it runs. Ignored for knocked-out or answering players.
 */
export function requestAttack(match: MatchSim, playerId: string, aim: Vec2): void {
  const player = match.players.get(playerId);
  if (!player?.alive || match.ended || player.answering) return;
  player.pendingAttack = aim;
}

/**
 * Knocks a player out of the match outside a tick (e.g. a leave or an
 * expired disconnect): placement = players still in the match after it + 1,
 * credit to `byId` (if another player), inputs cleared, any open chest
 * question discarded. Returns the event, or undefined if they were already out.
 */
export function knockOut(match: MatchSim, playerId: string, byId?: string): KnockOutEvent | undefined {
  const ko = markKnockedOut(match, playerId, byId);
  if (!ko) return undefined;
  ko.placement = knockOutBatchPlacement(match.players.values());
  match.players.get(playerId)!.placement = ko.placement;
  return ko;
}

/** Takes a player out of the match; the caller sets the placement once the batch is complete. */
function markKnockedOut(match: MatchSim, playerId: string, byId: string | undefined): KnockOutEvent | undefined {
  const player = match.players.get(playerId);
  if (!player?.alive) return undefined;
  player.alive = false;
  player.health = 0;
  player.knockedOutAtMs = match.timeMs;
  player.moveX = 0;
  player.moveY = 0;
  player.pendingAttack = undefined;
  discardAnswer(match, playerId);
  match.knockOutOrder.push(playerId);
  const credited = byId !== undefined && byId !== playerId ? match.players.get(byId) : undefined;
  if (credited) credited.kills += 1;
  return { playerId, byId: credited?.id, placement: 0 };
}

/**
 * Opens a chest for a player: validates the request (see
 * `validateOpenChest`), locks the chest to them, draws their next question
 * and starts its timer (the question's own `seconds`). Movement and any
 * queued throw are cleared: the player stands still while answering.
 */
export function openChest(match: MatchSim, playerId: string, chestId: string): OpenChestResult {
  const player = match.players.get(playerId);
  const chest = match.chests.get(chestId);
  if (match.ended) return { ok: false, reason: 'chest-unavailable' };
  const rejection = validateOpenChest(player, chest, match.balance.chestInteractionRange);
  if (rejection) return { ok: false, reason: rejection };
  const queue = match.questionQueues.get(playerId);
  const questionIndex = queue ? nextQuestionIndex(queue) : undefined;
  if (questionIndex === undefined) return { ok: false, reason: 'chest-unavailable' };

  const seconds = questionSeconds(match.questions[questionIndex]!, match.balance);
  const deadlineMs = match.timeMs + seconds * 1000;
  lockChest(chest!, playerId);
  player!.answering = { chestId, questionIndex, deadlineMs };
  player!.questionsServed += 1;
  player!.moveX = 0;
  player!.moveY = 0;
  player!.pendingAttack = undefined;
  return { ok: true, question: { chestId, questionIndex, seconds, deadlineMs } };
}

/**
 * The time limit used for a question: its own `seconds`, or the fallback if
 * missing/invalid, clamped to `[minQuestionSeconds, maxQuestionSeconds]` so a
 * bad quiz can't freeze a player for the whole match (or give no time at all).
 */
export function questionSeconds(question: Partial<SimQuestion> | undefined, balance: Balance): number {
  const raw = question?.seconds;
  const seconds = typeof raw === 'number' && Number.isFinite(raw) && raw > 0 ? raw : FALLBACK_QUESTION_SECONDS;
  return Math.min(balance.maxQuestionSeconds, Math.max(balance.minQuestionSeconds, seconds));
}

/**
 * Evaluates a player's answer to their open question for `chestId`. Only the
 * first answer counts: the question closes here, so later answers find
 * nothing open and are ignored. Before the deadline (`timeMs < deadlineMs`)
 * the answer resolves as `correct` (loot rolled and applied) or `wrong`; at
 * or after it, it resolves as `timeout` (no loot) and still produces a full
 * resolution. In practice the tick resolves the timeout first, on the tick
 * where `timeMs` reaches the deadline, and a later answer finds nothing open.
 * Returns true when it resolved the question, false if there was nothing to
 * answer (no open question, another chest, an invalid choice, or the match is over).
 */
export function answerChest(match: MatchSim, playerId: string, chestId: string, choiceIndex: number): boolean {
  const player = match.players.get(playerId);
  const open = player?.answering;
  if (match.ended || !player?.alive || !open || open.chestId !== chestId) return false;
  if (!Number.isInteger(choiceIndex) || choiceIndex < 0 || choiceIndex > 3) return false;
  const question = match.questions[open.questionIndex]!;
  if (match.timeMs >= open.deadlineMs) {
    resolveAnswer(match, player, 'timeout');
  } else {
    resolveAnswer(match, player, choiceIndex === question.correctIndex ? 'correct' : 'wrong');
  }
  return true;
}

/**
 * Discards a player's open question, if any: no loot, chest consumed. Used
 * for knock-outs (automatically), the match ending, and disconnects (by the room).
 */
export function discardAnswer(match: MatchSim, playerId: string): void {
  const player = match.players.get(playerId);
  if (player?.answering) resolveAnswer(match, player, 'discarded');
}

/** Returns and clears the chest resolutions queued since the last drain. */
export function takeChestResults(match: MatchSim): ChestResolution[] {
  const results = match.chestResults;
  match.chestResults = [];
  return results;
}

/** Closes the open question with `outcome`: chest consumed, logged, loot only for `correct`. */
function resolveAnswer(match: MatchSim, player: SimPlayer, outcome: ChestOutcome): void {
  const open = player.answering!;
  player.answering = undefined;
  const chest = match.chests.get(open.chestId);
  if (chest) consumeChest(chest);
  const question = match.questions[open.questionIndex]!;
  player.answerLog.push({ questionIndex: open.questionIndex, outcome });
  const resolution: ChestResolution = {
    playerId: player.id,
    chestId: open.chestId,
    questionIndex: open.questionIndex,
    outcome,
    correctIndex: question.correctIndex
  };
  if (outcome === 'correct') {
    player.questionsCorrect += 1;
    const loot = rollLoot(lootTable(match.balance), match.lootRng);
    if (loot) resolution.loot = applyLoot(player, loot, match.timeMs, match.balance);
  }
  match.chestResults.push(resolution);
}

/**
 * Ends the match if at most one player is left: the survivor gets
 * placement 1. If nobody is left (everyone remaining knocked out together)
 * it is a draw: no winner, and the last knock-out batch already holds
 * placement 1 (nobody was left after it). Open chest questions are discarded
 * when the match ends. Safe to call repeatedly.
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
  }
  for (const id of match.players.keys()) discardAnswer(match, id);
  return true;
}

/**
 * Advances the match by `dtSeconds`: movement, throws, mudball flight and
 * hits, zone shrink and damage, then the win condition. Order within a tick:
 * players move first, then new and existing mudballs fly, so a throw and a
 * dodge on the same tick resolve against the new positions.
 */
export function stepMatch(match: MatchSim, dtSeconds: number): StepEvents {
  const events: StepEvents = {
    thrown: [],
    hits: [],
    removedProjectiles: [],
    knockOuts: [],
    chestResults: [],
    ended: match.ended
  };
  if (match.ended || !(dtSeconds > 0)) {
    events.chestResults = takeChestResults(match);
    return events;
  }
  const { balance, arena } = match;
  match.timeMs += dtSeconds * 1000;
  const knockOutThisTick = (playerId: string, byId?: string) => {
    const ko = markKnockedOut(match, playerId, byId);
    if (ko) events.knockOuts.push(ko);
  };

  for (const player of match.players.values()) {
    // Answering players stand still (their input is cleared and ignored).
    if (!player.alive || player.answering) continue;
    const speed = currentSpeed(player, match.timeMs, balance);
    const next = movePlayer(player, { x: player.moveX, y: player.moveY }, speed, dtSeconds, balance.playerRadius, arena);
    player.x = next.x;
    player.y = next.y;
  }

  for (const player of match.players.values()) {
    const aim = player.pendingAttack;
    player.pendingAttack = undefined;
    if (!aim || player.answering) continue;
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

  // Everyone knocked out this tick shares the best placement of the tie
  // group (standard competition ranking): players still in after the tick
  // + 1, independent of iteration order. If nobody is left it is 1 (a draw).
  if (events.knockOuts.length > 0) {
    const placement = knockOutBatchPlacement(match.players.values());
    for (const ko of events.knockOuts) {
      ko.placement = placement;
      match.players.get(ko.playerId)!.placement = placement;
    }
  }

  // Open questions past their deadline time out (no loot, chest consumed).
  for (const player of match.players.values()) {
    if (player.alive && player.answering && match.timeMs >= player.answering.deadlineMs) {
      resolveAnswer(match, player, 'timeout');
    }
  }

  events.ended = resolveWinCondition(match);
  events.chestResults = takeChestResults(match);
  return events;
}
