import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CHARACTER_VISUAL_CONFIG,
  buildFloorShadowModel,
  computeShadowCasts,
  type FloorShadowModel,
} from '@mnemosin/client';
import { FloorManifestSchema, type FloorManifest } from '@mnemosin/contracts';

/** Минимальный манифест этажа: две комнаты (зоны) и пустые lights. */
function manifestWithZones(zoneIds: readonly string[]): FloorManifest {
  return FloorManifestSchema.parse({
    manifestVersion: 1,
    floorId: 'floor-test',
    floorIndex: 1,
    grid: { cellsX: 4, cellsY: 4, tileWidth: 64, tileDepth: 40 },
    bounds: { minGx: 0, minGy: 0, maxGx: 3, maxGy: 3 },
    cells: [
      { gx: 0, gy: 0, walkable: true },
      { gx: 1, gy: 0, walkable: true },
      { gx: 2, gy: 0, walkable: true },
      { gx: 3, gy: 0, walkable: true },
      { gx: 0, gy: 1, walkable: true },
      { gx: 1, gy: 1, walkable: true },
      { gx: 2, gy: 1, walkable: true },
      { gx: 3, gy: 1, walkable: true },
      { gx: 0, gy: 2, walkable: true },
      { gx: 1, gy: 2, walkable: true },
      { gx: 2, gy: 2, walkable: true },
      { gx: 3, gy: 2, walkable: true },
      { gx: 0, gy: 3, walkable: true },
      { gx: 1, gy: 3, walkable: true },
      { gx: 2, gy: 3, walkable: true },
      { gx: 3, gy: 3, walkable: true },
    ],
    edges: [],
    portals: [],
    zones: zoneIds.map((zoneId, index) => ({
      zoneId,
      cells:
        index === 0
          ? [
              { gx: 0, gy: 0 },
              { gx: 1, gy: 0 },
              { gx: 0, gy: 1 },
              { gx: 1, gy: 1 },
            ]
          : [
              { gx: 2, gy: 2 },
              { gx: 3, gy: 2 },
              { gx: 2, gy: 3 },
              { gx: 3, gy: 3 },
            ],
    })),
    spawnPoints: [{ spawnId: 'spawn-1', cell: { gx: 0, gy: 0 } }],
    anchors: [{ anchorId: 'anchor-task', cell: { gx: 0, gy: 0 }, kind: 'task' }],
    tasks: [],
    lights: [],
  });
}

const ROOMS = [
  {
    roomId: 'room-a',
    cells: [
      { gx: 0, gy: 0 },
      { gx: 1, gy: 0 },
      { gx: 0, gy: 1 },
      { gx: 1, gy: 1 },
    ],
  },
  {
    roomId: 'room-b',
    cells: [
      { gx: 2, gy: 2 },
      { gx: 3, gy: 2 },
      { gx: 2, gy: 3 },
      { gx: 3, gy: 3 },
    ],
  },
] as const;

describe('buildFloorShadowModel: источники света этажа', () => {
  it('без lights в манифесте создаёт по лампе на комнату в геометрическом центре', () => {
    const model = buildFloorShadowModel(manifestWithZones(['room-a', 'room-b']), CHARACTER_VISUAL_CONFIG);
    expect(model.rooms).toHaveLength(2);
    expect(model.lights).toHaveLength(2);
    const first = model.lights[0];
    expect(first?.roomId).toBe('room-a');
    // Центр клеток комнаты A: (0.5, 0.5) и (1.5, 0.5) и (0.5, 1.5) и (1.5, 1.5).
    expect(first?.x).toBeCloseTo(1, 10);
    expect(first?.y).toBeCloseTo(1, 10);
    expect(first?.radius).toBe(CHARACTER_VISUAL_CONFIG.defaultLightRadiusCells);
    expect(first?.color).toEqual([0.95, 0.9, 0.8]);
    expect(first?.intensity).toBe(1.5);
  });

  it('использует lights манифеста, если они есть', () => {
    const manifest = manifestWithZones(['room-a', 'room-b']);
    const withLights: FloorManifest = {
      ...manifest,
      lights: [{ lightId: 'lamp-1', cell: { gx: 0, gy: 0 }, radius: 3 }],
    };
    const model = buildFloorShadowModel(withLights, CHARACTER_VISUAL_CONFIG);
    expect(model.lights).toHaveLength(1);
    expect(model.lights[0]?.lightId).toBe('lamp-1');
    expect(model.lights[0]?.x).toBeCloseTo(0.5, 10);
    expect(model.lights[0]?.y).toBeCloseTo(0.5, 10);
    expect(model.lights[0]?.roomId).toBe('room-a');
    // Значения по умолчанию для манифеста без color/intensity (добавляются в buildFloorShadowModel)
    expect(model.lights[0]?.color).toEqual([0.95, 0.9, 0.8]);
    expect(model.lights[0]?.intensity).toBe(1.5);
  });

  it('сохраняет color, intensity и flicker из манифеста', () => {
    const manifest = manifestWithZones(['room-a']);
    const withLights: FloorManifest = {
      ...manifest,
      lights: [
        {
          lightId: 'emergency-lamp',
          cell: { gx: 1, gy: 1 },
          radius: 4,
          color: [1.0, 0.3, 0.2],
          intensity: 2.0,
          flicker: { speed: 5.0, amount: 0.4, seed: 1.0 },
        },
      ],
    };
    const model = buildFloorShadowModel(withLights, CHARACTER_VISUAL_CONFIG);
    expect(model.lights).toHaveLength(1);
    expect(model.lights[0]?.lightId).toBe('emergency-lamp');
    expect(model.lights[0]?.color).toEqual([1.0, 0.3, 0.2]);
    expect(model.lights[0]?.intensity).toBe(2.0);
    expect(model.lights[0]?.flicker).toEqual({ speed: 5.0, amount: 0.4, seed: 1.0 });
  });
});

describe('computeShadowCasts: тени силуэта', () => {
  const model: FloorShadowModel = {
    rooms: [...ROOMS],
    lights: [
      { lightId: 'lamp-a', x: 0.5, y: 0.5, radius: 4, roomId: 'room-a' },
      { lightId: 'lamp-b', x: 3, y: 3, radius: 4, roomId: 'room-b' },
    ],
  };

  it('используются только лампы своей комнаты', () => {
    const casts = computeShadowCasts({
      player: { x: 0.5, y: 0.5 },
      lights: model.lights,
      rooms: model.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    });
    expect(casts).toHaveLength(1);
    expect(casts[0]?.lightId).toBe('lamp-a');
  });

  it('игрок вне комнат не получает теней', () => {
    const casts = computeShadowCasts({
      player: { x: 2.5, y: 1.5 },
      lights: model.lights,
      rooms: model.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    });
    expect(casts).toHaveLength(0);
  });

  it('не больше двух теней: берутся ближайшие лампы комнаты', () => {
    const lights = [
      { lightId: 'lamp-1', x: 0.2, y: 0.2, radius: 4, roomId: 'room-a' },
      { lightId: 'lamp-2', x: 0.4, y: 0.4, radius: 4, roomId: 'room-a' },
      { lightId: 'lamp-3', x: 0.6, y: 0.6, radius: 4, roomId: 'room-a' },
    ];
    const casts = computeShadowCasts({
      player: { x: 0.5, y: 0.5 },
      lights,
      rooms: model.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    });
    expect(casts).toHaveLength(CHARACTER_VISUAL_CONFIG.maxShadowSprites);
    // Ближайшие к игроку (0.5, 0.5) — lamp-2 и lamp-3.
    expect(casts.map((cast) => cast.lightId)).toEqual(['lamp-2', 'lamp-3']);
  });

  it('прозрачность плавно гаснет к нулю на границе радиуса лампы', () => {
    const hall = {
      rooms: [
        {
          roomId: 'hall',
          cells: Array.from({ length: 36 }, (_, index) => ({
            gx: index % 6,
            gy: Math.floor(index / 6),
          })),
        },
      ],
      lights: [{ lightId: 'lamp', x: 0.5, y: 0.5, radius: 4, roomId: 'hall' }],
    };
    const near = computeShadowCasts({
      player: { x: 0.5, y: 0.5 },
      lights: hall.lights,
      rooms: hall.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    })[0];
    const edge = computeShadowCasts({
      player: { x: 0.5, y: 4.4 },
      lights: hall.lights,
      rooms: hall.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    })[0];
    expect(near?.alpha).toBeGreaterThan(0);
    expect(near?.alpha).toBeLessThanOrEqual(CHARACTER_VISUAL_CONFIG.shadowMaxAlpha);
    expect(edge?.alpha).toBeLessThan(near?.alpha ?? 0);
    expect(edge?.alpha).toBeGreaterThanOrEqual(0);

    const outside = computeShadowCasts({
      player: { x: 0.5, y: 4.6 },
      lights: hall.lights,
      rooms: hall.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    });
    expect(outside).toHaveLength(0);
  });

  it('тень наклоняется и смещается ОТ лампы', () => {
    const casts = computeShadowCasts({
      player: { x: 1.5, y: 0.5 },
      lights: model.lights,
      rooms: model.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    });
    const cast = casts[0];
    // Лампа левее игрока: тень уходит вправо и наклоняется вправо.
    expect(cast?.offsetX).toBeGreaterThan(0);
    expect(cast?.offsetY).toBeCloseTo(0, 10);
    expect(cast?.skewXRadians).toBeLessThan(0);
    expect(Math.abs(cast?.skewXRadians ?? 0)).toBeLessThanOrEqual(CHARACTER_VISUAL_CONFIG.shadowMaxSkewRadians);
  });

  it('высота тени по Y тянется от базовой к растянутой у края радиуса', () => {
    const hall = {
      rooms: [
        {
          roomId: 'hall',
          cells: Array.from({ length: 36 }, (_, index) => ({
            gx: index % 6,
            gy: Math.floor(index / 6),
          })),
        },
      ],
      lights: [{ lightId: 'lamp', x: 0.5, y: 0.5, radius: 4, roomId: 'hall' }],
    };
    const near = computeShadowCasts({
      player: { x: 0.5, y: 0.5 },
      lights: hall.lights,
      rooms: hall.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    })[0];
    const far = computeShadowCasts({
      player: { x: 0.5, y: 4.4 },
      lights: hall.lights,
      rooms: hall.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    })[0];
    // Отрицательный scaleY: силуэт уходит под ноги (на пол).
    expect(near?.scaleY).toBeLessThan(0);
    expect(Math.abs(far?.scaleY ?? 0)).toBeGreaterThan(Math.abs(near?.scaleY ?? 0));
    expect(Math.abs(far?.scaleY ?? 0)).toBeLessThanOrEqual(
      CHARACTER_VISUAL_CONFIG.shadowBaseScale + CHARACTER_VISUAL_CONFIG.shadowStretch,
    );
  });
});

describe('статичный контактный овал под персонажем отсутствует', () => {
  it('не содержит параметров контактной тени в конфигурации персонажа', () => {
    const keys = Object.keys(CHARACTER_VISUAL_CONFIG);
    expect(keys.filter((key) => key.includes('contactShadow'))).toEqual([]);
    expect(keys.filter((key) => key.includes('aoOval'))).toEqual([]);
  });

  it('рендерер не создаёт контактный овал под подошвами', () => {
    const source = readFileSync(join(process.cwd(), 'client/src/game-world/pixi/PixiRenderer.ts'), 'utf8');
    expect(source).not.toContain('contactShadow');
    // Овал под ногами рисовался через Graphics.ellipse — такой спрайт не должен появляться.
    expect(source).not.toMatch(/\.ellipse\(/);
  });
});
