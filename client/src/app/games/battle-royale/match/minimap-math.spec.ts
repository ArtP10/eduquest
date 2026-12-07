import {
  circleInsidePanel,
  circleToMinimap,
  minimapScale,
  viewportToMinimap,
  worldLengthToMinimap,
  worldToMinimap
} from './minimap-math';

const MAP = 24_000;
const SIZE = 200;

describe('minimap math', () => {
  it('scales the whole map into the panel', () => {
    expect(minimapScale(MAP, SIZE)).toBeCloseTo(200 / 24_000, 10);
    expect(minimapScale(0, SIZE)).toBe(0);
  });

  it('maps corners and the center of the world to the panel', () => {
    expect(worldToMinimap(0, 0, MAP, SIZE)).toEqual({ x: 0, y: 0 });
    expect(worldToMinimap(MAP, MAP, MAP, SIZE)).toEqual({ x: SIZE, y: SIZE });
    expect(worldToMinimap(MAP, 0, MAP, SIZE)).toEqual({ x: SIZE, y: 0 });
    expect(worldToMinimap(0, MAP, MAP, SIZE)).toEqual({ x: 0, y: SIZE });
    expect(worldToMinimap(MAP / 2, MAP / 2, MAP, SIZE)).toEqual({ x: 100, y: 100 });
  });

  it('clamps positions outside the map to the panel edge', () => {
    expect(worldToMinimap(-500, MAP + 500, MAP, SIZE)).toEqual({ x: 0, y: SIZE });
  });

  it('scales distances such as the zone radius', () => {
    expect(worldLengthToMinimap(MAP / 2, MAP, SIZE)).toBe(100);
    expect(worldLengthToMinimap(-10, MAP, SIZE)).toBe(0);
    const circle = circleToMinimap(12_000, 6_000, 6_000, MAP, SIZE);
    expect(circle).toEqual({ x: 100, y: 50, r: 50 });
  });

  it('maps the camera view to a rectangle and clamps it to the panel', () => {
    const inside = viewportToMinimap({ x: 12_000, y: 12_000, w: 960, h: 600 }, MAP, SIZE);
    expect(inside.x).toBeCloseTo(100, 6);
    expect(inside.y).toBeCloseTo(100, 6);
    expect(inside.w).toBeCloseTo(8, 6);
    expect(inside.h).toBeCloseTo(5, 6);

    // The camera may show a strip of "outside the map" past the edges.
    const corner = viewportToMinimap({ x: -240, y: -240, w: 960, h: 600 }, MAP, SIZE);
    expect(corner.x).toBe(0);
    expect(corner.y).toBe(0);
    expect(corner.w).toBeCloseTo((720 * 200) / 24_000, 6);
    expect(corner.h).toBeCloseTo((360 * 200) / 24_000, 6);

    const far = viewportToMinimap({ x: MAP - 100, y: MAP - 100, w: 960, h: 600 }, MAP, SIZE);
    expect(far.x + far.w).toBeCloseTo(SIZE, 6);
    expect(far.y + far.h).toBeCloseTo(SIZE, 6);

    const gone = viewportToMinimap({ x: MAP + 1000, y: 0, w: 960, h: 600 }, MAP, SIZE);
    expect(gone.w).toBe(0);
  });

  it('keeps a zone circle that covers the panel inside it', () => {
    const polygon = circleInsidePanel({ x: 100, y: 100, r: 500 }, SIZE);
    for (const p of polygon) {
      expect(p.x).toBeGreaterThanOrEqual(0);
      expect(p.x).toBeLessThanOrEqual(SIZE);
      expect(p.y).toBeGreaterThanOrEqual(0);
      expect(p.y).toBeLessThanOrEqual(SIZE);
    }
    // Every panel corner is reached: nothing is left uncovered.
    expect(polygon.some((p) => p.x === 0 && p.y === 0)).toBe(true);
    expect(polygon.some((p) => p.x === SIZE && p.y === SIZE)).toBe(true);
  });

  it('leaves a small circle untouched', () => {
    const polygon = circleInsidePanel({ x: 100, y: 100, r: 20 }, SIZE, 8);
    expect(polygon).toHaveLength(8);
    expect(polygon[0]!.x).toBeCloseTo(120, 6);
    expect(polygon[0]!.y).toBeCloseTo(100, 6);
  });
});
