import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { FloorManifestValidationError, taskReferencedAnchorIds, validateFloorManifest } from '@mnemosin/core';

/**
 * Трек A / Шаг A1: ветви кросс-валидации `FloorManifest`.
 *
 * Каждая проверка ловит конкретный класс ошибок контента (Трек B): выход за
 * границы, несуществующие ссылки, несогласованная сетка, битые прямоугольники
 * зон, неверное применение `requiredItemId`.
 */

const fixtureText = readFileSync(join(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json'), 'utf8');

function loadFixture(): Record<string, unknown> {
  return JSON.parse(fixtureText) as Record<string, unknown>;
}

function expectIssues(input: unknown, needle: string): FloorManifestValidationError {
  try {
    validateFloorManifest(input);
  } catch (err) {
    if (err instanceof FloorManifestValidationError) {
      expect(err.issues.map((issue) => issue.message).join('\n')).toContain(needle);
      return err;
    }
    throw err;
  }
  throw new Error('ожидалась FloorManifestValidationError');
}

describe('Floor Manifest: границы этажа (A1)', () => {
  it('ловит инвертированные границы (max < min)', () => {
    const manifest = loadFixture();
    manifest.bounds = { minGx: 5, minGy: 5, maxGx: 1, maxGy: 1 };
    expectIssues(manifest, 'maxGx/maxGy должны быть ≥ minGx/minGy');
  });

  it('ловит несоответствие grid.cellsY ширине bounds', () => {
    const manifest = loadFixture();
    manifest.grid = { cellsX: 8, cellsY: 5, tileWidth: 64, tileDepth: 40 };
    expectIssues(manifest, 'не совпадает с высотой bounds');
  });

  it('ловит дублирующую клетку и клетку вне bounds', () => {
    const duplicated = loadFixture();
    const cells = duplicated.cells as Array<Record<string, unknown>>;
    cells.push({ ...(cells[0] ?? {}) });
    expectIssues(duplicated, 'дублирует cells[');

    const outside = loadFixture();
    const outsideCells = outside.cells as Array<Record<string, unknown>>;
    outsideCells.push({ gx: 42, gy: 42, walkable: false });
    expectIssues(outside, 'клетка (42,42) вне bounds');
  });
});

describe('Floor Manifest: ссылки на клетки (A1)', () => {
  it('ловит портал, ссылающийся на отсутствующую клетку', () => {
    const manifest = loadFixture();
    const portals = manifest.portals as Array<Record<string, unknown>>;
    portals[0] = {
      ...(portals[0] ?? {}),
      cells: [
        { gx: 3, gy: 0 },
        { gx: 3, gy: 1 },
      ],
    };
    const cells = manifest.cells as Array<Record<string, unknown>>;
    manifest.cells = cells.filter((cell) => !(cell.gx === 3 && cell.gy === 1));
    expectIssues(manifest, 'портал ссылается на отсутствующую клетку');
  });

  it('ловит ребро с несоседними клетками и ребро на отсутствующую клетку', () => {
    const notAdjacent = loadFixture();
    const edges = notAdjacent.edges as Array<Record<string, unknown>>;
    edges[0] = {
      ...(edges[0] ?? {}),
      from: { gx: 1, gy: 1 },
      to: { gx: 5, gy: 5 },
    };
    expectIssues(notAdjacent, 'клетки ребра не соседние');

    const missingCell = loadFixture();
    const missingEdges = missingCell.edges as Array<Record<string, unknown>>;
    missingEdges[0] = {
      ...(missingEdges[0] ?? {}),
      from: { gx: 2, gy: 4 },
      to: { gx: 3, gy: 4 },
    };
    const edgeCells = missingCell.cells as Array<Record<string, unknown>>;
    missingCell.cells = edgeCells.filter((cell) => !(cell.gx === 3 && cell.gy === 4));
    expectIssues(missingCell, 'ребро ссылается на отсутствующую клетку');
  });

  it('ловит спавн, якорь и свет на отсутствующие клетки', () => {
    const spawn = loadFixture();
    const spawns = spawn.spawnPoints as Array<Record<string, unknown>>;
    spawns[0] = { ...(spawns[0] ?? {}), cell: { gx: 6, gy: 4 } };
    const spawnCells = spawn.cells as Array<Record<string, unknown>>;
    spawn.cells = spawnCells.filter((cell) => !(cell.gx === 6 && cell.gy === 4));
    expectIssues(spawn, 'спавн ссылается на отсутствующую клетку');

    const anchor = loadFixture();
    const anchors = anchor.anchors as Array<Record<string, unknown>>;
    anchors[0] = { ...(anchors[0] ?? {}), cell: { gx: 6, gy: 4 } };
    const anchorCells = anchor.cells as Array<Record<string, unknown>>;
    anchor.cells = anchorCells.filter((cell) => !(cell.gx === 6 && cell.gy === 4));
    expectIssues(anchor, 'якорь ссылается на отсутствующую клетку');

    const light = loadFixture();
    const lights = light.lights as Array<Record<string, unknown>>;
    lights[0] = { ...(lights[0] ?? {}), cell: { gx: 6, gy: 4 } };
    const lightCells = light.cells as Array<Record<string, unknown>>;
    light.cells = lightCells.filter((cell) => !(cell.gx === 6 && cell.gy === 4));
    expectIssues(light, 'свет ссылается на отсутствующую клетку');
  });
});

describe('Floor Manifest: зоны (A1)', () => {
  it('ловит инвертированный прямоугольник зоны', () => {
    const manifest = loadFixture();
    const zones = manifest.zones as Array<Record<string, unknown>>;
    zones[0] = { ...(zones[0] ?? {}), rect: { minGx: 2, minGy: 2, maxGx: 1, maxGy: 1 } };
    expectIssues(manifest, 'maxGx/maxGy должны быть ≥ minGx/minGy');
  });

  it('ловит прямоугольник зоны, покрывающий отсутствующую клетку', () => {
    const manifest = loadFixture();
    const zones = manifest.zones as Array<Record<string, unknown>>;
    zones[0] = { ...(zones[0] ?? {}), rect: { minGx: 1, minGy: 1, maxGx: 2, maxGy: 3 } };
    const cells = manifest.cells as Array<Record<string, unknown>>;
    manifest.cells = cells.filter((cell) => !(cell.gx === 2 && cell.gy === 3));
    expectIssues(manifest, 'прямоугольник зоны покрывает отсутствующую клетку');
  });
});

describe('Floor Manifest: задачи (A1)', () => {
  it('ловит requiredItemId у примитива, отличного от pickup_insert', () => {
    const manifest = loadFixture();
    const tasks = manifest.tasks as Array<Record<string, unknown>>;
    tasks[0] = {
      ...(tasks[0] ?? {}),
      availability: { requiredItemId: 'item-syringe' },
    };
    expectIssues(manifest, 'requiredItemId применим только к примитиву pickup_insert');
  });

  it('taskReferencedAnchorIds перечисляет якоря по примитиву', () => {
    const manifest = validateFloorManifest(loadFixture());
    const byPrimitive = new Map(manifest.tasks.map((task) => [task.primitive, task]));
    const hold = byPrimitive.get('hold');
    const pickup = byPrimitive.get('pickup_insert');
    const keypad = byPrimitive.get('keypad');
    const read = byPrimitive.get('read');
    expect(hold).toBeDefined();
    expect(pickup).toBeDefined();
    expect(keypad).toBeDefined();
    expect(read).toBeDefined();
    if (hold === undefined || pickup === undefined || keypad === undefined || read === undefined) return;

    expect(taskReferencedAnchorIds(hold)).toEqual(['anchor-task-hold']);
    expect(taskReferencedAnchorIds(pickup)).toEqual(['anchor-task-pickup', 'anchor-supply-crate', 'anchor-purifier']);
    expect(taskReferencedAnchorIds(keypad)).toEqual(['anchor-task-keypad', 'anchor-task-keypad']);
    expect(taskReferencedAnchorIds(read)).toEqual(['anchor-task-read', 'anchor-protocol-stand']);
  });
});

describe('Floor Manifest: Zod-ошибки (A1)', () => {
  it('корневая ошибка схемы даёт путь (root)', () => {
    const error = expectIssues(null, 'Invalid input');
    expect(error.issues.some((issue) => issue.path === '(root)')).toBe(true);
  });

  it('ошибка вложенного поля даёт точный путь', () => {
    const manifest = loadFixture();
    manifest.floorIndex = 'first';
    const error = expectIssues(manifest, 'expected number');
    expect(error.issues.some((issue) => issue.path === 'floorIndex')).toBe(true);
  });
});
