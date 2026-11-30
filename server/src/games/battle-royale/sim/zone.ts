import type { ZoneStage } from '../balance.js';

/**
 * The shrinking safe zone, as a pure function of match time: no state to
 * drift, and the client could compute the same circle from the same data.
 *
 * Stage i: hold the previous radius for `waitSeconds`, then shrink linearly
 * to `endRadiusFraction × startRadius` over `shrinkSeconds`. After the last
 * stage the circle stays at its final size.
 */
export interface ZoneSnapshot {
  centerX: number;
  centerY: number;
  radius: number;
  /** Radius this stage shrinks to. */
  targetRadius: number;
  /** 0-based stage currently running (the last one once the zone is final). */
  stageIndex: number;
  shrinking: boolean;
  /** Match time at which the current wait or shrink ends; undefined once final. */
  phaseEndsAtMs: number | undefined;
  /** HP per second outside the circle, for the current stage. */
  damagePerSecond: number;
}

/** Starting radius: the circumscribed circle of the square map (covers the corners). */
export function zoneStartRadius(mapSize: number): number {
  return (mapSize * Math.SQRT2) / 2;
}

export function zoneAt(timeMs: number, mapSize: number, stages: readonly ZoneStage[]): ZoneSnapshot {
  const center = mapSize / 2;
  const startRadius = zoneStartRadius(mapSize);
  let radius = startRadius;
  let stageStart = 0;

  for (let i = 0; i < stages.length; i++) {
    const stage = stages[i]!;
    const target = startRadius * stage.endRadiusFraction;
    const waitEnd = stageStart + stage.waitSeconds * 1000;
    const shrinkEnd = waitEnd + stage.shrinkSeconds * 1000;
    const base = { centerX: center, centerY: center, targetRadius: target, stageIndex: i, damagePerSecond: stage.damagePerSecond };
    if (timeMs < waitEnd) {
      return { ...base, radius, shrinking: false, phaseEndsAtMs: waitEnd };
    }
    if (timeMs < shrinkEnd) {
      const progress = (timeMs - waitEnd) / (shrinkEnd - waitEnd);
      return { ...base, radius: radius + (target - radius) * progress, shrinking: true, phaseEndsAtMs: shrinkEnd };
    }
    radius = target;
    stageStart = shrinkEnd;
  }

  const last = stages.at(-1);
  return {
    centerX: center,
    centerY: center,
    radius,
    targetRadius: radius,
    stageIndex: Math.max(0, stages.length - 1),
    shrinking: false,
    phaseEndsAtMs: undefined,
    damagePerSecond: last?.damagePerSecond ?? 0
  };
}

export function isOutsideZone(zone: Pick<ZoneSnapshot, 'centerX' | 'centerY' | 'radius'>, x: number, y: number): boolean {
  return Math.hypot(x - zone.centerX, y - zone.centerY) > zone.radius;
}

/** Damage dealt per damage interval (whole HP). */
export function zoneDamagePerInterval(damagePerSecond: number, intervalMs: number): number {
  return Math.round((damagePerSecond * intervalMs) / 1000);
}
