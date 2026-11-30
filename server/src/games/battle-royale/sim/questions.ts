import { shuffled, type Rng } from './rng.js';

/**
 * Per-player chest question order (design.md §4): a shuffled copy of the
 * quiz's question indexes, consumed in sequence, reshuffled once every
 * question has been served. No question repeats for a player until the pool
 * is exhausted.
 */
export interface QuestionQueue {
  /** Number of questions in the quiz. */
  readonly poolSize: number;
  /** Current shuffled round of question indexes. */
  order: number[];
  /** Position of the next question to serve in `order`. */
  cursor: number;
  /** Last index served, so a reshuffle doesn't repeat it back to back. */
  lastServed: number | undefined;
  readonly rng: Rng;
}

function indexes(poolSize: number): number[] {
  return Array.from({ length: poolSize }, (_, i) => i);
}

export function createQuestionQueue(poolSize: number, rng: Rng): QuestionQueue {
  const size = Math.max(0, Math.floor(poolSize));
  return { poolSize: size, order: shuffled(indexes(size), rng), cursor: 0, lastServed: undefined, rng };
}

/**
 * The next question index for this player, or undefined if the quiz has no
 * questions. When the round is exhausted a new shuffled round starts; its
 * first question is never the one just served (when the pool has more than one).
 */
export function nextQuestionIndex(queue: QuestionQueue): number | undefined {
  if (queue.poolSize === 0) return undefined;
  if (queue.cursor >= queue.order.length) {
    const order = shuffled(indexes(queue.poolSize), queue.rng);
    if (order.length > 1 && order[0] === queue.lastServed) [order[0], order[1]] = [order[1]!, order[0]!];
    queue.order = order;
    queue.cursor = 0;
  }
  const index = queue.order[queue.cursor++]!;
  queue.lastServed = index;
  return index;
}
