import { normalize, type Vec2 } from './geometry.js';

/**
 * Input validation. Clients send inputs only; anything else in a payload
 * (positions, health, ammo...) is never read. Every function here accepts
 * `unknown` and returns a safe value.
 */

/** Inputs shorter than this are treated as "no input" (stick dead zone, float noise). */
const DEAD_ZONE = 1e-3;

function finite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined;
}

function field(payload: unknown, key: string): unknown {
  return typeof payload === 'object' && payload !== null ? (payload as Record<string, unknown>)[key] : undefined;
}

/**
 * Movement direction with length <= 1: longer vectors (including diagonals
 * like (1, 1)) are normalized, shorter ones kept for analog input. Malformed
 * payloads mean "stand still".
 */
export function sanitizeMove(payload: unknown): Vec2 {
  const x = finite(field(payload, 'x'));
  const y = finite(field(payload, 'y'));
  if (x === undefined || y === undefined) return { x: 0, y: 0 };
  // Scale down first so huge-but-finite values can't overflow to Infinity.
  const scale = Math.max(Math.abs(x), Math.abs(y), 1);
  const sx = x / scale;
  const sy = y / scale;
  const len = Math.hypot(sx, sy);
  if (len < DEAD_ZONE) return { x: 0, y: 0 };
  if (len <= 1) return { x: sx, y: sy };
  return { x: sx / len, y: sy / len };
}

/** Unit aim direction, or undefined if the payload has no usable direction. */
export function sanitizeAim(payload: unknown): Vec2 | undefined {
  const x = finite(field(payload, 'aimX'));
  const y = finite(field(payload, 'aimY'));
  if (x === undefined || y === undefined) return undefined;
  // Scale down first so huge-but-finite values can't overflow to Infinity.
  const scale = Math.max(Math.abs(x), Math.abs(y));
  if (scale < DEAD_ZONE) return undefined;
  return normalize(x / scale, y / scale);
}

/** Chest ids are short (`c0`..`c143`); anything longer is not a chest. */
const CHEST_ID_MAX_LENGTH = 16;

/** The `chestId` of an `openChest`/`answer` payload, or undefined if missing or malformed. */
export function sanitizeChestId(payload: unknown): string | undefined {
  const id = field(payload, 'chestId');
  return typeof id === 'string' && id.length > 0 && id.length <= CHEST_ID_MAX_LENGTH ? id : undefined;
}

/** An `answer` payload with a valid chest id and an integer choice 0-3, or undefined. */
export function sanitizeAnswer(payload: unknown): { chestId: string; choiceIndex: number } | undefined {
  const chestId = sanitizeChestId(payload);
  const choiceIndex = field(payload, 'choiceIndex');
  if (!chestId || typeof choiceIndex !== 'number' || !Number.isInteger(choiceIndex)) return undefined;
  if (choiceIndex < 0 || choiceIndex > 3) return undefined;
  return { chestId, choiceIndex };
}

/** Control characters, plus zero-width and bidi/format characters (they can hide or reorder a name). */
const INVISIBLE_CHARS = /[\u0000-\u001f\u007f-\u009f​-‏‪-‮⁠-⁯﻿]/g;
/** At least one letter, digit, punctuation mark or symbol. */
const VISIBLE_CHAR = /[\p{L}\p{N}\p{P}\p{S}]/u;

/**
 * Display name with invisible characters stripped, whitespace collapsed,
 * trimmed and then capped at `maxLength` code points; undefined if not a
 * string or nothing visible is left.
 */
export function sanitizeDisplayName(value: unknown, maxLength: number): string | undefined {
  if (typeof value !== 'string') return undefined;
  const cleaned = value.replace(INVISIBLE_CHARS, '').replace(/\s+/g, ' ').trim();
  const capped = [...cleaned].slice(0, maxLength).join('').trim();
  return VISIBLE_CHAR.test(capped) ? capped : undefined;
}
