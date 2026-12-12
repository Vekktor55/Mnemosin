import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  FloorManifestValidationError,
  parseFloorManifest,
  toServerFloorDefinition,
  validateFloorManifest,
} from '@mnemosin/core';

/**
 * Трек A / Шаг A1: загрузка и кросс-валидация `FloorManifest`
 * (D302 — data-driven граница этажа).
 *
 * Проверяется на абстрактной greybox-карте: без единого PNG и без доступа
 * к художественным слоям — серверная модель их не читает.
 */

const fixtureText = readFileSync(join(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json'), 'utf8');

function loadFixture(): Record<string, unknown> {
  return JSON.parse(fixtureText) as Record<string, unknown>;
}

function expectValidationError(input: unknown, needle?: string): FloorManifestValidationError {
  try {
    validateFloorManifest(input);
  } catch (err) {
    if (err instanceof FloorManifestValidationError) {
      if (needle !== undefined) {
        expect(err.issues.map((issue) => issue.message).join('\n')).toContain(needle);
      }
      return err;
    }
    throw err;
  }
  throw new Error('ожидалась FloorManifestValidationError');
}

describe('Floor Manifest loader (A1)', () => {
  it('успешно загружает greybox-фикстуру этажа v1', () => {
    const manifest = parseFloorManifest(fixtureText);
    expect(manifest.floorIndex).toBe(1);
    expect(manifest.cells).toHaveLength(48);
    expect(manifest.zones).toHaveLength(3);
    expect(manifest.spawnPoints).toHaveLength(6);
    expect(manifest.anchors.length).toBeGreaterThanOrEqual(8);
    expect(manifest.tasks).toHaveLength(4);
    expect(manifest.lights).toHaveLength(4);
    expect(manifest.visuals).toBeUndefined();
  });

  it('greybox-фикстура содержит якоря всех базовых приборов v1', () => {
    const manifest = parseFloorManifest(fixtureText);
    const kinds = new Set(manifest.anchors.map((anchor) => anchor.kind));
    for (const kind of [
      'generator',
      'info_terminal',
      'purifier',
      'trash_bin',
      'protocol_stand',
      'airlock_door',
      'evacuation_zone',
      'task',
    ] as const) {
      expect(kinds.has(kind)).toBe(true);
    }
  });

  it('greybox-фикстура покрывает все 4 примитива задач', () => {
    const manifest = parseFloorManifest(fixtureText);
    expect(new Set(manifest.tasks.map((task) => task.primitive))).toEqual(
      new Set(['hold', 'pickup_insert', 'keypad', 'read']),
    );
  });

  it('некорректный JSON отклоняется с понятной ошибкой', () => {
    expect(() => parseFloorManifest('{ не json')).toThrow(FloorManifestValidationError);
  });
});

describe('Floor Manifest кросс-валидация (A1)', () => {
  it('ловит дублирующий zoneId', () => {
    const manifest = loadFixture();
    const zones = manifest.zones as Array<Record<string, unknown>>;
    const first = zones[0];
    expect(first).toBeDefined();
    if (first === undefined) return;
    zones.push({ ...first });
    const error = expectValidationError(manifest, 'дублирующий zoneId');
    expect(error.issues.some((issue) => issue.path.startsWith('zones['))).toBe(true);
  });

  it('ловит дублирующий anchorId, taskId, spawnId, lightId и portalId', () => {
    const anchorDup = loadFixture();
    const anchors = anchorDup.anchors as Array<Record<string, unknown>>;
    anchors.push({ ...(anchors[0] ?? {}) });
    expectValidationError(anchorDup, 'дублирующий anchorId');

    const taskDup = loadFixture();
    const tasks = taskDup.tasks as Array<Record<string, unknown>>;
    tasks.push({ ...(tasks[0] ?? {}) });
    expectValidationError(taskDup, 'дублирующий taskId');

    const spawnDup = loadFixture();
    const spawns = spawnDup.spawnPoints as Array<Record<string, unknown>>;
    spawns.push({ ...(spawns[0] ?? {}) });
    expectValidationError(spawnDup, 'дублирующий spawnId');

    const lightDup = loadFixture();
    const lights = lightDup.lights as Array<Record<string, unknown>>;
    lights.push({ ...(lights[0] ?? {}) });
    expectValidationError(lightDup, 'дублирующий lightId');

    const portalDup = loadFixture();
    const portals = portalDup.portals as Array<Record<string, unknown>>;
    portals.push({ ...(portals[0] ?? {}) });
    expectValidationError(portalDup, 'дублирующий portalId');
  });

  it('ловит выход за пределы bounds у спавна, якоря, зоны и света', () => {
    const spawnOut = loadFixture();
    const spawns = spawnOut.spawnPoints as Array<Record<string, unknown>>;
    spawns[0] = { ...(spawns[0] ?? {}), cell: { gx: 99, gy: 99 } };
    expectValidationError(spawnOut, 'вне bounds');

    const anchorOut = loadFixture();
    const anchors = anchorOut.anchors as Array<Record<string, unknown>>;
    anchors[0] = { ...(anchors[0] ?? {}), cell: { gx: -1, gy: 0 } };
    expectValidationError(anchorOut, 'вне bounds');

    const zoneOut = loadFixture();
    const zones = zoneOut.zones as Array<Record<string, unknown>>;
    zones[0] = { ...(zones[0] ?? {}), cells: [{ gx: 42, gy: 42 }] };
    expectValidationError(zoneOut, 'вне bounds');

    const lightOut = loadFixture();
    const lights = lightOut.lights as Array<Record<string, unknown>>;
    lights[0] = { ...(lights[0] ?? {}), cell: { gx: 0, gy: 42 } };
    expectValidationError(lightOut, 'вне bounds');
  });

  it('ловит ссылку задачи на несуществующий якорь', () => {
    const manifest = loadFixture();
    const tasks = manifest.tasks as Array<Record<string, unknown>>;
    tasks[0] = { ...(tasks[0] ?? {}), anchorId: 'anchor-does-not-exist' };
    expectValidationError(manifest, 'несуществующий anchorId');
  });

  it('ловит ссылку якоря на несуществующую задачу и якорь task без taskId', () => {
    const brokenRef = loadFixture();
    const anchors = brokenRef.anchors as Array<Record<string, unknown>>;
    anchors[0] = { ...(anchors[0] ?? {}), taskId: 'task-does-not-exist' };
    expectValidationError(brokenRef, 'несуществующий taskId');

    const missingTaskId = loadFixture();
    const anchors2 = missingTaskId.anchors as Array<Record<string, unknown>>;
    const taskAnchor = anchors2.find((anchor) => anchor.kind === 'task');
    expect(taskAnchor).toBeDefined();
    if (taskAnchor === undefined) return;
    delete taskAnchor.taskId;
    expectValidationError(missingTaskId, 'обязан указывать taskId');
  });

  it('ловит ссылку ребра на несуществующий портал и несоседние клетки портала', () => {
    const badPortalRef = loadFixture();
    const edges = badPortalRef.edges as Array<Record<string, unknown>>;
    edges[0] = { ...(edges[0] ?? {}), portalId: 'portal-nope' };
    expectValidationError(badPortalRef, 'несуществующий portalId');

    const notAdjacent = loadFixture();
    const portals = notAdjacent.portals as Array<Record<string, unknown>>;
    portals[0] = {
      ...(portals[0] ?? {}),
      cells: [
        { gx: 1, gy: 1 },
        { gx: 5, gy: 5 },
      ],
    };
    expectValidationError(notAdjacent, 'не соседние');
  });

  it('ловит ссылку света на несуществующий генератор', () => {
    const manifest = loadFixture();
    const lights = manifest.lights as Array<Record<string, unknown>>;
    lights[0] = { ...(lights[0] ?? {}), generatorAnchorId: 'anchor-nope' };
    expectValidationError(manifest, 'несуществующий generatorAnchorId');
  });

  it('ловит несоответствие сетки границам этажа', () => {
    const manifest = loadFixture();
    manifest.grid = { cellsX: 9, cellsY: 6, tileWidth: 64, tileDepth: 40 };
    expectValidationError(manifest, 'не совпадает с шириной bounds');
  });

  it('ловит ссылку на отсутствующую клетку (спавн, зона, якорь)', () => {
    const missingCell = loadFixture();
    const spawns = missingCell.spawnPoints as Array<Record<string, unknown>>;
    spawns[0] = { ...(spawns[0] ?? {}), cell: { gx: 6, gy: 4 } };
    const cells = missingCell.cells as Array<Record<string, unknown>>;
    const filtered = cells.filter((cell) => !(cell.gx === 6 && cell.gy === 4));
    missingCell.cells = filtered;
    expectValidationError(missingCell, 'отсутствующую клетку');
  });
});

describe('ServerFloorDefinition не зависит от visuals (A1)', () => {
  it('работает на манифесте без секции visuals', () => {
    const manifest = parseFloorManifest(fixtureText);
    const server = toServerFloorDefinition(manifest);
    expect(server.visuals).toBeUndefined();
    expect(server.tasks).toHaveLength(4);
    expect(server.anchors.length).toBeGreaterThanOrEqual(8);
  });

  it('отбрасывает visuals при загрузке манифеста с ними', () => {
    const raw = loadFixture();
    raw.visuals = {
      albedo: '/rooms/floor-1-albedo.png',
      normal: '/rooms/floor-1-normal.png',
      data: '/rooms/floor-1-data.png',
    };
    const manifest = validateFloorManifest(raw);
    expect(manifest.visuals?.albedo).toBe('/rooms/floor-1-albedo.png');

    const server = toServerFloorDefinition(manifest);
    expect(server.visuals).toBeUndefined();
    expect('visuals' in server).toBe(false);
    // Серверная геометрия и механики полностью сохранились.
    expect(server.cells).toHaveLength(manifest.cells.length);
    expect(server.tasks).toHaveLength(manifest.tasks.length);
  });
});
