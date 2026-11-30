import { describe, expect, it } from 'vitest';
import { createChests, validateOpenChest } from './chests.js';
import {
  answerChest,
  createMatch,
  discardAnswer,
  knockOut,
  openChest,
  requestAttack,
  setMoveInput,
  stepMatch,
  questionSeconds,
  takeChestResults,
  type ChestResolution,
  type MatchSim,
  type SimQuestion
} from './match.js';
import { makePlayer, openArena, testBalance } from './test-helpers.js';

const balance = testBalance({
  zoneStages: [{ waitSeconds: 3600, shrinkSeconds: 1, endRadiusFraction: 1, damagePerSecond: 10 }]
});
const dt = 1 / balance.tickRate;
const range = balance.chestInteractionRange;

const questions: SimQuestion[] = [
  { correctIndex: 1, seconds: 10 },
  { correctIndex: 2, seconds: 4 },
  { correctIndex: 0, seconds: 10 }
];

/**
 * Players a, b, c in a row, 200 px apart; chest c0 next to a, c1 next to b,
 * c2 far from everyone.
 */
function chestMatch(qs: SimQuestion[] = questions): MatchSim {
  const spawnPoints = [
    { x: 400, y: 500 },
    { x: 600, y: 500 },
    { x: 800, y: 500 }
  ];
  const match = createMatch({
    arena: openArena(1000, spawnPoints),
    balance,
    playerIds: ['a', 'b', 'c'],
    seed: 'chests',
    seedSalt: 'test',
    questions: qs,
    chestPositions: [
      { x: 400, y: 540 },
      { x: 600, y: 540 },
      { x: 100, y: 100 }
    ]
  });
  spawnPoints.forEach((p, i) => Object.assign([...match.players.values()][i]!, p));
  return match;
}

function opened(match: MatchSim, playerId: string, chestId: string) {
  const result = openChest(match, playerId, chestId);
  if (!result.ok) throw new Error(`open rejected: ${result.reason}`);
  return result.question;
}

describe('createChests / validateOpenChest', () => {
  it('creates closed chests with stable ids', () => {
    const chests = createChests([{ x: 1, y: 2 }, { x: 3, y: 4 }]);
    expect([...chests.values()]).toEqual([
      { id: 'c0', x: 1, y: 2, state: 'closed', lockedBy: undefined },
      { id: 'c1', x: 3, y: 4, state: 'closed', lockedBy: undefined }
    ]);
  });

  it('checks alive, not answering, chest closed and within range (edge inclusive)', () => {
    const chest = { id: 'c0', x: 500 + range, y: 500, state: 'closed' as const, lockedBy: undefined };
    expect(validateOpenChest(makePlayer({ id: 'a' }), chest, range)).toBeUndefined();
    expect(validateOpenChest(makePlayer({ id: 'a', x: 499 }), chest, range)).toBe('out-of-range');
    expect(validateOpenChest(makePlayer({ id: 'a', alive: false }), chest, range)).toBe('knocked-out');
    expect(validateOpenChest(undefined, chest, range)).toBe('knocked-out');
    const busy = makePlayer({ id: 'a', answering: { chestId: 'cX', questionIndex: 0, deadlineMs: 1 } });
    expect(validateOpenChest(busy, chest, range)).toBe('already-answering');
    expect(validateOpenChest(makePlayer({ id: 'a' }), undefined, range)).toBe('chest-unavailable');
    expect(validateOpenChest(makePlayer({ id: 'a' }), { ...chest, state: 'locked' }, range)).toBe('chest-unavailable');
    expect(validateOpenChest(makePlayer({ id: 'a' }), { ...chest, state: 'opened' }, range)).toBe('chest-unavailable');
  });
});

describe('chest flow in the match', () => {
  it('every chest starts closed', () => {
    const match = chestMatch();
    expect([...match.chests.values()].map((c) => c.state)).toEqual(['closed', 'closed', 'closed']);
  });

  it('opening locks the chest, starts the timer from the question seconds and counts the question', () => {
    const match = chestMatch();
    stepMatch(match, dt);
    const question = opened(match, 'a', 'c0');
    const a = match.players.get('a')!;
    expect(question.chestId).toBe('c0');
    const seconds = questions[question.questionIndex]!.seconds;
    expect(question).toMatchObject({ seconds, deadlineMs: match.timeMs + seconds * 1000 });
    expect(match.chests.get('c0')).toMatchObject({ state: 'locked', lockedBy: 'a' });
    expect(a.answering).toEqual({ chestId: 'c0', questionIndex: question.questionIndex, deadlineMs: question.deadlineMs });
    expect(a.questionsServed).toBe(1);
  });

  it('rejects out of range, locked by another, already opened, already answering, knocked out', () => {
    const match = chestMatch();
    expect(openChest(match, 'a', 'c2')).toEqual({ ok: false, reason: 'out-of-range' });
    expect(openChest(match, 'a', 'nope')).toEqual({ ok: false, reason: 'chest-unavailable' });
    opened(match, 'a', 'c0');
    // b walks next to a's chest: locked to a.
    Object.assign(match.players.get('b')!, { x: 420, y: 500 });
    expect(openChest(match, 'b', 'c0')).toEqual({ ok: false, reason: 'chest-unavailable' });
    // a can't open a second chest while answering.
    Object.assign(match.players.get('a')!, { x: 600, y: 520 });
    expect(openChest(match, 'a', 'c1')).toEqual({ ok: false, reason: 'already-answering' });
    discardAnswer(match, 'a');
    expect(openChest(match, 'b', 'c0')).toEqual({ ok: false, reason: 'chest-unavailable' }); // consumed
    knockOut(match, 'c');
    Object.assign(match.players.get('c')!, { x: 600, y: 520 });
    expect(openChest(match, 'c', 'c1')).toEqual({ ok: false, reason: 'knocked-out' });
    // Rejections serve no question.
    expect(match.players.get('b')!.questionsServed).toBe(0);
    expect(match.players.get('c')!.questionsServed).toBe(0);
  });

  it('a correct answer rolls loot, applies it, consumes the chest and logs it', () => {
    const match = chestMatch();
    const a = match.players.get('a')!;
    a.ammo = 0;
    a.health = 40;
    const question = opened(match, 'a', 'c0');
    const correct = questions[question.questionIndex]!.correctIndex;
    expect(answerChest(match, 'a', 'c0', correct)).toBe(true);
    const [result] = takeChestResults(match);
    expect(result).toMatchObject({ playerId: 'a', chestId: 'c0', outcome: 'correct', correctIndex: correct });
    const loot = result!.loot!;
    if (loot.kind === 'ammo') expect(a.ammo).toBe(balance.ammoLoot);
    if (loot.kind === 'health') expect(a.health).toBe(80);
    if (loot.kind === 'speed') expect(a.boostUntilMs).toBe(match.timeMs + balance.speedBoostMs);
    expect(a).toMatchObject({ answering: undefined, questionsServed: 1, questionsCorrect: 1 });
    expect(a.answerLog).toEqual([{ questionIndex: question.questionIndex, outcome: 'correct' }]);
    expect(match.chests.get('c0')).toMatchObject({ state: 'opened', lockedBy: undefined });
  });

  it('a wrong answer gives no loot and consumes the chest', () => {
    const match = chestMatch();
    const a = match.players.get('a')!;
    const before = { ammo: a.ammo, health: a.health, boostUntilMs: a.boostUntilMs };
    const question = opened(match, 'a', 'c0');
    const wrong = (questions[question.questionIndex]!.correctIndex + 1) % 4;
    expect(answerChest(match, 'a', 'c0', wrong)).toBe(true);
    const [result] = takeChestResults(match);
    expect(result).toMatchObject({ outcome: 'wrong', correctIndex: questions[question.questionIndex]!.correctIndex });
    expect(result!.loot).toBeUndefined();
    expect(a).toMatchObject({ ...before, answering: undefined, questionsCorrect: 0 });
    expect(match.chests.get('c0')!.state).toBe('opened');
  });

  it('only the first answer counts; invalid choices and other chests are ignored', () => {
    const match = chestMatch();
    const question = opened(match, 'a', 'c0');
    const correct = questions[question.questionIndex]!.correctIndex;
    expect(answerChest(match, 'a', 'c0', 4)).toBe(false);
    expect(answerChest(match, 'a', 'c0', 1.5)).toBe(false);
    expect(answerChest(match, 'a', 'c0', Number.NaN)).toBe(false);
    expect(answerChest(match, 'a', 'c1', correct)).toBe(false);
    expect(answerChest(match, 'b', 'c0', correct)).toBe(false);
    expect(match.players.get('a')!.answering).toBeDefined();

    expect(answerChest(match, 'a', 'c0', (correct + 1) % 4)).toBe(true);
    expect(answerChest(match, 'a', 'c0', correct)).toBe(false);
    expect(takeChestResults(match).map((r) => r.outcome)).toEqual(['wrong']);
    expect(match.players.get('a')!.questionsCorrect).toBe(0);
  });

  it('times out on the tick the deadline passes: no loot, chest consumed', () => {
    const match = chestMatch([{ correctIndex: 0, seconds: 3 }]);
    const a = match.players.get('a')!;
    const ammo = a.ammo;
    opened(match, 'a', 'c0');
    const results: ChestResolution[] = [];
    for (let i = 0; i < 3 * balance.tickRate - 1; i++) results.push(...stepMatch(match, dt).chestResults);
    expect(results).toEqual([]);
    expect(a.answering).toBeDefined();
    results.push(...stepMatch(match, dt).chestResults);
    expect(results).toEqual([{ playerId: 'a', chestId: 'c0', questionIndex: 0, outcome: 'timeout', correctIndex: 0 }]);
    expect(a).toMatchObject({ answering: undefined, ammo });
    expect(a.answerLog).toEqual([{ questionIndex: 0, outcome: 'timeout' }]);
    expect(match.chests.get('c0')!.state).toBe('opened');
    // Too late now.
    expect(answerChest(match, 'a', 'c0', 0)).toBe(false);
  });

  it('the deadline boundary: one tick before it an answer counts; at it the question is a timeout', () => {
    const before = chestMatch([{ correctIndex: 0, seconds: 3 }]);
    const { deadlineMs } = opened(before, 'a', 'c0');
    for (let i = 0; i < 3 * balance.tickRate - 1; i++) stepMatch(before, dt);
    expect(before.timeMs).toBe(deadlineMs - 1000 * dt);
    expect(answerChest(before, 'a', 'c0', 0)).toBe(true);
    expect(takeChestResults(before).map((r) => r.outcome)).toEqual(['correct']);

    // The tick on which timeMs reaches the deadline resolves it as a timeout.
    const onTick = chestMatch([{ correctIndex: 0, seconds: 3 }]);
    opened(onTick, 'a', 'c0');
    for (let i = 0; i < 3 * balance.tickRate - 1; i++) stepMatch(onTick, dt);
    const last = stepMatch(onTick, dt);
    expect(onTick.timeMs).toBe(deadlineMs);
    expect(last.chestResults.map((r) => r.outcome)).toEqual(['timeout']);
    expect(answerChest(onTick, 'a', 'c0', 0)).toBe(false);

    // An answer evaluated at timeMs === deadlineMs (before the tick resolved it) is a timeout too, with a full result.
    const atDeadline = chestMatch([{ correctIndex: 0, seconds: 3 }]);
    opened(atDeadline, 'a', 'c0');
    atDeadline.timeMs = deadlineMs;
    expect(answerChest(atDeadline, 'a', 'c0', 0)).toBe(true);
    expect(takeChestResults(atDeadline)).toEqual([{ playerId: 'a', chestId: 'c0', questionIndex: 0, outcome: 'timeout', correctIndex: 0 }]);
    expect(atDeadline.players.get('a')!.questionsCorrect).toBe(0);
  });

  it('clamps each question time limit to the balance bounds', () => {
    expect(balance).toMatchObject({ minQuestionSeconds: 3, maxQuestionSeconds: 60 });
    expect(questionSeconds({ correctIndex: 0, seconds: 15 }, balance)).toBe(15);
    expect(questionSeconds({ correctIndex: 0, seconds: 1e9 }, balance)).toBe(60);
    expect(questionSeconds({ correctIndex: 0, seconds: 1 }, balance)).toBe(3);
    expect(questionSeconds({ correctIndex: 0, seconds: 0.01 }, balance)).toBe(3);
    expect(questionSeconds({ correctIndex: 0, seconds: Number.NaN }, balance)).toBe(20);
    expect(questionSeconds({ correctIndex: 0, seconds: Infinity }, balance)).toBe(20);
    expect(questionSeconds({ correctIndex: 0, seconds: -5 }, balance)).toBe(20);
    expect(questionSeconds({ correctIndex: 0 }, balance)).toBe(20);
    expect(questionSeconds(undefined, balance)).toBe(20);
    // A huge time limit can't freeze the player: the deadline is at most 60 s away.
    const match = chestMatch([{ correctIndex: 0, seconds: 1e9 }]);
    expect(opened(match, 'a', 'c0')).toMatchObject({ seconds: 60, deadlineMs: 60_000 });
  });

  it('while answering, move and attack inputs are ignored (queued ones cleared)', () => {
    const match = chestMatch();
    const a = match.players.get('a')!;
    setMoveInput(match, 'a', { x: 1, y: 0 });
    requestAttack(match, 'a', { x: 1, y: 0 });
    opened(match, 'a', 'c0');
    expect(a).toMatchObject({ moveX: 0, moveY: 0, pendingAttack: undefined });
    setMoveInput(match, 'a', { x: 1, y: 0 });
    requestAttack(match, 'a', { x: 1, y: 0 });
    for (let i = 0; i < 10; i++) stepMatch(match, dt);
    expect(a).toMatchObject({ x: 400, y: 500, ammo: balance.startAmmo });
    expect(match.projectiles.size).toBe(0);
  });

  it('while answering the player can still be hit; a knock-out discards the question', () => {
    const match = chestMatch();
    const a = match.players.get('a')!;
    opened(match, 'b', 'c1');
    const b = match.players.get('b')!;
    b.health = balance.mudballDamage * 2;
    const results: ChestResolution[] = [];
    const throwAtB = () => {
      requestAttack(match, 'a', { x: 1, y: 0 });
      for (let i = 0; i < Math.ceil(balance.throwCooldownMs / 1000 / dt) + 1; i++) results.push(...stepMatch(match, dt).chestResults);
    };
    throwAtB();
    expect(b.health).toBe(balance.mudballDamage);
    expect(b.answering).toBeDefined();
    throwAtB();
    expect(b).toMatchObject({ alive: false, answering: undefined, questionsCorrect: 0 });
    expect(results).toEqual([expect.objectContaining({ playerId: 'b', chestId: 'c1', outcome: 'discarded' })]);
    expect(results[0]!.loot).toBeUndefined();
    expect(match.chests.get('c1')!.state).toBe('opened');
    expect(a.kills).toBe(1);
  });

  it('a knock-out outside a tick (leave/disconnect) discards too, drained with takeChestResults', () => {
    const match = chestMatch();
    opened(match, 'a', 'c0');
    knockOut(match, 'a');
    expect(takeChestResults(match).map((r) => [r.playerId, r.outcome])).toEqual([['a', 'discarded']]);
    expect(takeChestResults(match)).toEqual([]);
    expect(match.chests.get('c0')!.state).toBe('opened');
  });

  it('the match ending discards any open question', () => {
    const match = chestMatch();
    opened(match, 'a', 'c0');
    knockOut(match, 'b');
    knockOut(match, 'c');
    const events = stepMatch(match, dt);
    expect(events.ended).toBe(true);
    expect(events.chestResults.map((r) => [r.playerId, r.outcome])).toEqual([['a', 'discarded']]);
    expect(match.players.get('a')!.answering).toBeUndefined();
  });

  it('a player gets a different question per chest until the quiz is exhausted', () => {
    const match = chestMatch();
    const a = match.players.get('a')!;
    match.chests.set('n0', { id: 'n0', x: 400, y: 500, state: 'closed', lockedBy: undefined });
    match.chests.set('n1', { id: 'n1', x: 400, y: 500, state: 'closed', lockedBy: undefined });
    const served = [opened(match, 'a', 'c0').questionIndex];
    discardAnswer(match, 'a');
    served.push(opened(match, 'a', 'n0').questionIndex);
    discardAnswer(match, 'a');
    served.push(opened(match, 'a', 'n1').questionIndex);
    expect([...served].sort()).toEqual([0, 1, 2]);
    expect(a.questionsServed).toBe(3);
  });

  it('an empty quiz never serves a question', () => {
    const match = chestMatch([]);
    expect(openChest(match, 'a', 'c0')).toEqual({ ok: false, reason: 'chest-unavailable' });
    expect(match.chests.get('c0')!.state).toBe('closed');
  });

  it('loot rolls are reproducible for the same seed', () => {
    const lootOf = () => {
      const match = chestMatch([{ correctIndex: 0, seconds: 10 }]);
      const kinds = [];
      for (let i = 0; i < 10; i++) {
        match.chests.set(`x${i}`, { id: `x${i}`, x: 400, y: 500, state: 'closed', lockedBy: undefined });
        opened(match, 'a', `x${i}`);
        answerChest(match, 'a', `x${i}`, 0);
        kinds.push(takeChestResults(match)[0]!.loot!.kind);
      }
      return kinds;
    };
    expect(lootOf()).toEqual(lootOf());
  });
});
