import { describe, expect, it } from 'vitest';
import { createQuestionQueue, nextQuestionIndex } from './questions.js';
import { createRng } from './rng.js';

function serve(poolSize: number, count: number, seed = 'q'): number[] {
  const queue = createQuestionQueue(poolSize, createRng(seed));
  return Array.from({ length: count }, () => nextQuestionIndex(queue)!);
}

describe('question queue', () => {
  it('serves every question once before any repeats', () => {
    const first = serve(7, 7);
    expect([...first].sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6]);
  });

  it('reshuffles when exhausted: each round is a full permutation, never repeating back to back', () => {
    for (const seed of ['a', 'b', 'c', 'd', 'e', 'f']) {
      const served = serve(5, 25, seed);
      for (let round = 0; round < 5; round++) {
        const slice = served.slice(round * 5, round * 5 + 5);
        expect([...slice].sort()).toEqual([0, 1, 2, 3, 4]);
      }
      for (let i = 1; i < served.length; i++) expect(served[i]).not.toBe(served[i - 1]);
    }
  });

  it('uses a new order after the reshuffle (not a replay of the first round)', () => {
    const served = serve(10, 20, 'replay');
    expect(served.slice(10)).not.toEqual(served.slice(0, 10));
  });

  it('is deterministic per seed and differs between seeds', () => {
    expect(serve(8, 16, 'same')).toEqual(serve(8, 16, 'same'));
    expect(serve(8, 8, 'one')).not.toEqual(serve(8, 8, 'two'));
  });

  it('a one-question quiz always serves that question; an empty quiz serves none', () => {
    expect(serve(1, 3)).toEqual([0, 0, 0]);
    expect(nextQuestionIndex(createQuestionQueue(0, createRng('x')))).toBeUndefined();
  });
});
