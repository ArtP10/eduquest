import { describe, expect, it } from 'vitest';
import { sanitizeAim, sanitizeAnswer, sanitizeChestId, sanitizeDisplayName, sanitizeMove } from './input.js';

describe('sanitizeChestId / sanitizeAnswer', () => {
  it('accepts a short string chest id only', () => {
    expect(sanitizeChestId({ chestId: 'c12' })).toBe('c12');
    for (const bad of [undefined, null, 'c1', 5, {}, { chestId: 5 }, { chestId: '' }, { chestId: 'c'.repeat(17) }, { chestId: ['c1'] }]) {
      expect(sanitizeChestId(bad)).toBeUndefined();
    }
  });

  it('accepts an integer choice 0-3 with a valid chest id', () => {
    expect(sanitizeAnswer({ chestId: 'c1', choiceIndex: 0 })).toEqual({ chestId: 'c1', choiceIndex: 0 });
    expect(sanitizeAnswer({ chestId: 'c1', choiceIndex: 3, correct: true })).toEqual({ chestId: 'c1', choiceIndex: 3 });
    for (const choiceIndex of [-1, 4, 1.5, '1', Number.NaN, Infinity, null, undefined]) {
      expect(sanitizeAnswer({ chestId: 'c1', choiceIndex })).toBeUndefined();
    }
    expect(sanitizeAnswer({ choiceIndex: 1 })).toBeUndefined();
    expect(sanitizeAnswer('c1:1')).toBeUndefined();
  });
});

describe('sanitizeMove', () => {
  it('keeps vectors of length <= 1 (analog input)', () => {
    expect(sanitizeMove({ x: 0.5, y: 0 })).toEqual({ x: 0.5, y: 0 });
  });

  it('normalizes diagonals and long vectors to length 1', () => {
    const diag = sanitizeMove({ x: 1, y: 1 });
    expect(Math.hypot(diag.x, diag.y)).toBeCloseTo(1);
    const huge = sanitizeMove({ x: 1e300, y: -1e300 });
    expect(Math.hypot(huge.x, huge.y)).toBeCloseTo(1);
    expect(huge.x).toBeGreaterThan(0);
    expect(huge.y).toBeLessThan(0);
  });

  it.each([
    ['NaN', { x: Number.NaN, y: 1 }],
    ['Infinity', { x: Infinity, y: 0 }],
    ['strings', { x: '1', y: '0' }],
    ['null', null],
    ['a number', 42],
    ['an array', [1, 0]],
    ['missing fields', {}],
    ['a dead-zone vector', { x: 1e-6, y: 0 }]
  ])('treats %s as standing still', (_label, payload) => {
    expect(sanitizeMove(payload)).toEqual({ x: 0, y: 0 });
  });

  it('ignores state fields smuggled into the payload', () => {
    expect(sanitizeMove({ x: 1, y: 0, health: 9999, posX: 0, ammo: 99 })).toEqual({ x: 1, y: 0 });
  });
});

describe('sanitizeAim', () => {
  it('returns a unit vector', () => {
    const aim = sanitizeAim({ aimX: 3, aimY: 4 })!;
    expect(aim.x).toBeCloseTo(0.6);
    expect(aim.y).toBeCloseTo(0.8);
    const huge = sanitizeAim({ aimX: -1e308, aimY: 0 })!;
    expect(huge).toEqual({ x: -1, y: 0 });
  });

  it.each([
    ['zero', { aimX: 0, aimY: 0 }],
    ['NaN', { aimX: Number.NaN, aimY: 1 }],
    ['wrong types', { aimX: 'left', aimY: 1 }],
    ['undefined', undefined]
  ])('rejects %s', (_label, payload) => {
    expect(sanitizeAim(payload)).toBeUndefined();
  });
});

describe('sanitizeDisplayName', () => {
  it('trims, collapses whitespace and caps the length', () => {
    expect(sanitizeDisplayName('  Ana   María  ', 24)).toBe('Ana María');
    expect(sanitizeDisplayName('x'.repeat(100), 24)).toHaveLength(24);
  });

  it('rejects empty, blank and non-string names', () => {
    expect(sanitizeDisplayName('   ', 24)).toBeUndefined();
    expect(sanitizeDisplayName('', 24)).toBeUndefined();
    expect(sanitizeDisplayName(undefined, 24)).toBeUndefined();
    expect(sanitizeDisplayName({ name: 'Ana' }, 24)).toBeUndefined();
  });

  it('strips control characters', () => {
    expect(sanitizeDisplayName('Ana\u0000\u0007', 24)).toBe('Ana');
  });

  it('rejects a name made only of zero-width or format characters', () => {
    expect(sanitizeDisplayName('​‌‍', 24)).toBeUndefined();
    expect(sanitizeDisplayName(' ﻿ ⁠ ‎ ', 24)).toBeUndefined();
  });

  it('strips bidi overrides and zero-width characters', () => {
    expect(sanitizeDisplayName('‮Ana‬', 24)).toBe('Ana');
    expect(sanitizeDisplayName('A​n⁦a', 24)).toBe('Ana');
  });

  it('caps the length after stripping invisible characters', () => {
    expect(sanitizeDisplayName('​'.repeat(30) + 'Ana', 24)).toBe('Ana');
    expect(sanitizeDisplayName('​x'.repeat(30), 24)).toBe('x'.repeat(24));
  });
});
