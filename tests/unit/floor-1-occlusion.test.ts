import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { FloorOcclusionWallSchema, type FloorOcclusionWall } from '@mnemosin/contracts';
import { OCCLUSION_FADE_MS, isInsideOcclusionRect, resolveOccludedRoomIds, stepOcclusionAlpha } from '@mnemosin/client';

/**
 * Прозрачность южных стен 1-го этажа (Трек B).
 *
 * Проверяется на РЕАЛЬНОМ конфиге `floor-1-occlusion.json`, который лежит рядом
 * с текстурами стен: так тест ловит рассинхрон между экспортом из Blender и
 * клиентским кодом (включая Г-образную `03_Ресепшен`).
 */
const walls: readonly FloorOcclusionWall[] = FloorOcclusionWallSchema.array().parse(
  JSON.parse(readFileSync(join(process.cwd(), 'client/public/rooms/floor-1/floor-1-occlusion.json'), 'utf8')),
);

describe('FloorOcclusionWallSchema parsing (offset/size fields)', () => {
  it('parses walls with optional offset/size fields (all 15 walls have them)', () => {
    // All 15 walls in the current config have offsetX/offsetY/width/height
    expect(walls).toHaveLength(15);
    expect(walls.every((w) => typeof w.offsetX === 'number')).toBe(true);
    expect(walls.every((w) => typeof w.offsetY === 'number')).toBe(true);
    expect(walls.every((w) => typeof w.width === 'number')).toBe(true);
    expect(walls.every((w) => typeof w.height === 'number')).toBe(true);
  });

  it('parses custom walls with offset/size fields', () => {
    const customWall = FloorOcclusionWallSchema.parse({
      roomNum: 99,
      roomId: 'test_room',
      wallObject: 'Test_Wall',
      texture: '/test/texture.png',
      triggerRects: [{ minX: 0, minY: 0, maxX: 10, maxY: 10 }],
      fadeAlpha: 0.2,
      offsetX: 100,
      offsetY: 200,
      width: 512,
      height: 256,
    });
    expect(customWall.offsetX).toBe(100);
    expect(customWall.offsetY).toBe(200);
    expect(customWall.width).toBe(512);
    expect(customWall.height).toBe(256);
  });

  it('parses walls with partial optional fields (only offsetX)', () => {
    const customWall = FloorOcclusionWallSchema.parse({
      roomNum: 99,
      roomId: 'test_room',
      wallObject: 'Test_Wall',
      texture: '/test/texture.png',
      triggerRects: [{ minX: 0, minY: 0, maxX: 10, maxY: 10 }],
      fadeAlpha: 0.2,
      offsetX: 50,
    });
    expect(customWall.offsetX).toBe(50);
    expect(customWall.offsetY).toBeUndefined();
    expect(customWall.width).toBeUndefined();
    expect(customWall.height).toBeUndefined();
  });

  it('rejects invalid offsetX (NaN)', () => {
    expect(() =>
      FloorOcclusionWallSchema.parse({
        roomNum: 1,
        roomId: 'test',
        wallObject: 'Test',
        texture: '/test.png',
        triggerRects: [{ minX: 0, minY: 0, maxX: 1, maxY: 1 }],
        fadeAlpha: 0.2,
        offsetX: NaN,
      }),
    ).toThrow();
  });
});

function roomIdsAt(x: number, y: number): readonly string[] {
  return resolveOccludedRoomIds(x, y, walls);
}

describe('resolveOccludedRoomIds (G2, полуоткрытые интервалы)', () => {
  it('реальный конфиг описывает 15 южных стен с одним или несколькими triggerRects', () => {
    expect(walls).toHaveLength(15);
    expect(walls.filter((wall) => wall.triggerRects.length > 1)).toHaveLength(1);
    expect(walls.every((wall) => wall.fadeAlpha > 0 && wall.fadeAlpha < 1)).toBe(true);
  });

  it('внутри обычной комнаты (Холл) определяется её roomId', () => {
    expect(roomIdsAt(20.5, 3.5)).toEqual(['hall']);
  });

  it('внутри Г-образной комнаты (Ресепшен) срабатывает любой из двух прямоугольников', () => {
    // Первый прямоугольник: 15..24 × 9..15.
    expect(roomIdsAt(18, 12)).toEqual(['reception']);
    // Второй «хвост» Г-образной комнаты: 15..20 × 15..18.
    expect(roomIdsAt(17, 16)).toEqual(['reception']);
  });

  it('вне второго прямоугольника Г-образной комнаты стена не срабатывает', () => {
    // x=21 вне «хвоста» (maxX=20) и вне первого прямоугольника (maxY=15):
    // «Ресепшен» не срабатывает (в этой точке находится другая комната).
    const ids = roomIdsAt(21, 16);
    expect(ids).not.toContain('reception');
    expect(ids).toEqual(['admin_office']);
  });

  it('вне всех комнат не определяется ни одной стены', () => {
    expect(roomIdsAt(0.5, 29.5)).toEqual([]);
  });

  it('на границе: min включается, max исключается', () => {
    expect(isInsideOcclusionRect(18, 2, { minX: 18, minY: 2, maxX: 23, maxY: 9 })).toBe(true);
    expect(isInsideOcclusionRect(23, 2, { minX: 18, minY: 2, maxX: 23, maxY: 9 })).toBe(false);
    expect(isInsideOcclusionRect(18, 9, { minX: 18, minY: 2, maxX: 23, maxY: 9 })).toBe(false);
    expect(roomIdsAt(23, 3)).toEqual([]);
  });

  it('на границе между соседними комнатами срабатывает только одна стена', () => {
    // x=18 — minX «hall», но maxX «corridor_north» (15..18).
    expect(roomIdsAt(18, 3)).toEqual(['hall']);
  });
});

describe('stepOcclusionAlpha (плавный переход alpha)', () => {
  const fadeAlpha = 0.18;

  it('за полный переход достигает целевого значения', () => {
    const half = stepOcclusionAlpha(1, fadeAlpha, OCCLUSION_FADE_MS / 2, OCCLUSION_FADE_MS, fadeAlpha);
    expect(half).toBeCloseTo((1 + fadeAlpha) / 2, 6);
    const full = stepOcclusionAlpha(half, fadeAlpha, OCCLUSION_FADE_MS / 2, OCCLUSION_FADE_MS, fadeAlpha);
    expect(full).toBeCloseTo(fadeAlpha, 6);
  });

  it('никогда не выходит за границы [fadeAlpha, 1] и не перескакивает цель', () => {
    let alpha = 1;
    for (let i = 0; i < 40; i += 1) {
      alpha = stepOcclusionAlpha(alpha, fadeAlpha, 50, OCCLUSION_FADE_MS, fadeAlpha);
      expect(alpha).toBeGreaterThanOrEqual(fadeAlpha);
      expect(alpha).toBeLessThanOrEqual(1);
    }
    expect(alpha).toBeCloseTo(fadeAlpha, 6);
  });

  it('возвращается к 1.0 при выходе из комнаты', () => {
    const restored = stepOcclusionAlpha(fadeAlpha, 1, OCCLUSION_FADE_MS * 2, OCCLUSION_FADE_MS, fadeAlpha);
    expect(restored).toBe(1);
  });

  it('нулевой dt ничего не меняет, отрицательный dt не откатывает alpha', () => {
    expect(stepOcclusionAlpha(0.5, fadeAlpha, 0, OCCLUSION_FADE_MS, fadeAlpha)).toBe(0.5);
    expect(stepOcclusionAlpha(0.5, fadeAlpha, -100, OCCLUSION_FADE_MS, fadeAlpha)).toBe(0.5);
  });
});
