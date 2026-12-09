import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  FloorManifestSchema,
  FloorTaskDefinitionSchema,
  SpatialWorldPackSchema,
  type FloorManifest,
} from '@mnemosin/contracts';

/**
 * Трек A / Шаг A1: контракты `FloorManifest` и `FloorTaskDefinition`
 * (D302 — `docs/ARCHITECTURE.md` §1.5, `docs/SYSTEM_ARCHITECTURE.md` §4.5).
 *
 * Контракт — единственный источник истины для data-driven границы этажа:
 * серверные механики (Трек A) и графика (Трек B) пересекаются только здесь.
 */

const fixtureText = readFileSync(join(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json'), 'utf8');

function loadFixture(): FloorManifest {
  return FloorManifestSchema.parse(JSON.parse(fixtureText));
}

function clone(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

describe('FloorTaskDefinitionSchema (A1)', () => {
  it('принимает все 4 закрытых примитива', () => {
    const primitives = loadFixture().tasks.map((task) => task.primitive);
    expect(new Set(primitives)).toEqual(new Set(['hold', 'pickup_insert', 'keypad', 'read']));
  });

  it('hold требует положительную длительность', () => {
    const base = {
      primitive: 'hold',
      taskId: 't-hold',
      title: 'Удержание',
      anchorId: 'a-1',
      durationMs: 1000,
    };
    expect(FloorTaskDefinitionSchema.safeParse(base).success).toBe(true);
    expect(FloorTaskDefinitionSchema.safeParse({ ...base, durationMs: 0 }).success).toBe(false);
    expect(FloorTaskDefinitionSchema.safeParse({ ...base, durationMs: -5 }).success).toBe(false);
    expect(FloorTaskDefinitionSchema.safeParse({ ...base, durationMs: 1.5 }).success).toBe(false);
  });

  it('pickup_insert требует источник, цель и предмет', () => {
    const base = {
      primitive: 'pickup_insert',
      taskId: 't-pick',
      title: 'Вставка',
      anchorId: 'a-1',
      sourceAnchorId: 'a-source',
      targetAnchorId: 'a-target',
      itemId: 'item-1',
    };
    expect(FloorTaskDefinitionSchema.safeParse(base).success).toBe(true);
    const { sourceAnchorId: _source, ...withoutSource } = base;
    expect(FloorTaskDefinitionSchema.safeParse(withoutSource).success).toBe(false);
  });

  it('keypad требует непустую последовательность допустимых символов', () => {
    const base = {
      primitive: 'keypad',
      taskId: 't-key',
      title: 'Код',
      anchorId: 'a-1',
      targetAnchorId: 'a-2',
      sequence: ['1', '2', '#'],
    };
    expect(FloorTaskDefinitionSchema.safeParse(base).success).toBe(true);
    expect(FloorTaskDefinitionSchema.safeParse({ ...base, sequence: [] }).success).toBe(false);
    expect(FloorTaskDefinitionSchema.safeParse({ ...base, sequence: ['ab'] }).success).toBe(false);
  });

  it('read требует цель и ссылку на содержимое', () => {
    const base = {
      primitive: 'read',
      taskId: 't-read',
      title: 'Чтение',
      anchorId: 'a-1',
      targetAnchorId: 'a-2',
      contentRef: 'protocol.v1',
    };
    expect(FloorTaskDefinitionSchema.safeParse(base).success).toBe(true);
    const { contentRef: _content, ...withoutContent } = base;
    expect(FloorTaskDefinitionSchema.safeParse(withoutContent).success).toBe(false);
  });

  it('отклоняет неизвестный примитив', () => {
    const result = FloorTaskDefinitionSchema.safeParse({
      primitive: 'craft',
      taskId: 't-x',
      title: 'Неизвестный',
      anchorId: 'a-1',
    });
    expect(result.success).toBe(false);
  });

  it('отклоняет лишние поля (strict object)', () => {
    const result = FloorTaskDefinitionSchema.safeParse({
      primitive: 'hold',
      taskId: 't-x',
      title: 'Удержание',
      anchorId: 'a-1',
      durationMs: 1000,
      theme: 'crafting',
    });
    expect(result.success).toBe(false);
  });

  it('отклоняет некорректные типы', () => {
    const result = FloorTaskDefinitionSchema.safeParse({
      primitive: 'hold',
      taskId: 42,
      title: 'Удержание',
      anchorId: 'a-1',
      durationMs: '1000',
    });
    expect(result.success).toBe(false);
  });
});

describe('FloorManifestSchema (A1)', () => {
  it('принимает валидный манифест без секции visuals', () => {
    const manifest = loadFixture();
    expect(manifest.visuals).toBeUndefined();
    expect(manifest.tasks).toHaveLength(4);
    expect(manifest.spawnPoints.length).toBeGreaterThanOrEqual(6);
    expect(manifest.zones.length).toBeGreaterThanOrEqual(3);
  });

  it('принимает валидный манифест с секцией visuals (Трек B)', () => {
    const manifest = clone(loadFixture());
    manifest.visuals = {
      albedo: '/rooms/floor-1-albedo.png',
      normal: '/rooms/floor-1-normal.png',
      data: '/rooms/floor-1-data.png',
      projection: { tileWidth: 64, tileDepth: 40, originX: 0, originY: 0, elevationStep: 48 },
    };
    const parsed = FloorManifestSchema.safeParse(manifest);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.visuals?.albedo).toBe('/rooms/floor-1-albedo.png');
    }
  });

  it('отклоняет неизвестное поле верхнего уровня', () => {
    const manifest = clone(loadFixture());
    manifest.extraSection = { foo: 1 };
    expect(FloorManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('отклоняет неизвестный вид якоря', () => {
    const manifest = clone(loadFixture());
    const anchors = manifest.anchors as Array<Record<string, unknown>>;
    const first = anchors[0];
    expect(first).toBeDefined();
    if (first !== undefined) first.kind = 'portal_of_doom';
    expect(FloorManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('отклоняет неизвестное поле в секции visuals', () => {
    const manifest = clone(loadFixture());
    manifest.visuals = { albedo: '/a.png', shader: 'glsl' };
    expect(FloorManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('отклоняет несовместимую версию манифеста', () => {
    const manifest = clone(loadFixture());
    manifest.manifestVersion = 2;
    expect(FloorManifestSchema.safeParse(manifest).success).toBe(false);
  });

  it('отклоняет некорректный floorIndex и пустые обязательные секции', () => {
    const manifest = clone(loadFixture());
    manifest.floorIndex = 0;
    expect(FloorManifestSchema.safeParse(manifest).success).toBe(false);

    const emptyTasks = clone(loadFixture());
    emptyTasks.tasks = [];
    expect(FloorManifestSchema.safeParse(emptyTasks).success).toBe(false);

    const emptyZones = clone(loadFixture());
    emptyZones.zones = [];
    expect(FloorManifestSchema.safeParse(emptyZones).success).toBe(false);
  });

  it('обратная совместимость: SpatialWorldPack остаётся валидным и не меняется', () => {
    // Контракт манифеста не должен ломать существующий World Pack:
    // секции геометрии манифеста принимают те же формы, что и World Pack.
    const pack = JSON.parse(
      readFileSync(join(process.cwd(), 'tests/fixtures/worldpack.v4.test.json'), 'utf8'),
    ) as Record<string, unknown>;

    // 1. World Pack по-прежнему валиден в неизменном виде.
    expect(SpatialWorldPackSchema.safeParse(pack).success).toBe(true);

    // 2. Геометрические секции World Pack переносятся в манифест без потери полей.
    const manifest = clone(loadFixture());
    manifest.cells = pack.cells;
    manifest.edges = pack.edges;
    manifest.portals = pack.portals;
    const result = FloorManifestSchema.safeParse(manifest);
    expect(result.success).toBe(true);
  });
});
