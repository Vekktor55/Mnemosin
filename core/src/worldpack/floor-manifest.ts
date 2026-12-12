import { FloorManifestSchema, type FloorManifest, type FloorTaskDefinition } from '@mnemosin/contracts';

import type { WorldPackIssue } from './validator.js';

/**
 * Загрузка и кросс-валидация `FloorManifest` (Трек A / Шаг A1, D302).
 *
 * ГРАНИЦА СЛОЁВ (D294/D296/D297):
 *  - core не читает файловую систему: `parseFloorManifest` принимает строку;
 *  - core не знает о Fastify/WebSocket/SQLite/PixiJS;
 *  - серверная модель `ServerFloorDefinition` НЕ содержит секции `visuals` —
 *    визуальные слои (Albedo/Normal/Data) и калибровка проекции остаются
 *    данными Трека B и не влияют на коллизии, зоны, якоря и задачи.
 *
 * Валидация двухступенчатая (как у World Pack):
 *  1. Zod-схема — структура, типы, диапазоны, strict-объекты;
 *  2. кросс-целостность — уникальность ID, границы `bounds`, существование
 *     клеток/якорей/зон, на которые ссылаются остальные секции.
 *
 * Ошибки собираются ВСЕ, а не выбрасывается первая: автор этажа (Трек B)
 * должен видеть полную картину за один прогон.
 */

export class FloorManifestValidationError extends Error {
  readonly issues: readonly WorldPackIssue[];

  constructor(issues: readonly WorldPackIssue[]) {
    super(`Floor Manifest не прошёл валидацию: ${issues.length} ошибок`);
    this.name = 'FloorManifestValidationError';
    this.issues = issues;
  }
}

/**
 * Серверная runtime-модель этажа.
 *
 * Строго без `visuals`: серверная логика механик v1 не зависит от
 * художественных ассетов и проверяется на абстрактной greybox-карте (D302).
 */
export type ServerFloorDefinition = Omit<FloorManifest, 'visuals'>;

function cellKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

function isAdjacent(a: { gx: number; gy: number }, b: { gx: number; gy: number }): boolean {
  return Math.abs(a.gx - b.gx) + Math.abs(a.gy - b.gy) === 1;
}

/** Клетка внутри границ `[minGx, maxGx] × [minGy, maxGy]` (включительно). */
function inBounds(
  cell: { gx: number; gy: number },
  b: { minGx: number; minGy: number; maxGx: number; maxGy: number },
): boolean {
  return cell.gx >= b.minGx && cell.gx <= b.maxGx && cell.gy >= b.minGy && cell.gy <= b.maxGy;
}

/** Все якоря, на которые ссылается задача (по примитиву). */
export function taskReferencedAnchorIds(task: FloorTaskDefinition): readonly string[] {
  switch (task.primitive) {
    case 'hold':
      return [task.anchorId];
    case 'read':
    case 'keypad':
      return [task.anchorId, task.targetAnchorId];
    case 'pickup_insert':
      return [task.anchorId, task.sourceAnchorId, task.targetAnchorId];
  }
}

/**
 * Кросс-валидация манифеста этажа.
 *
 * @throws FloorManifestValidationError — если найдена хотя бы одна ошибка.
 */
export function validateFloorManifest(input: unknown): FloorManifest {
  const parsed = FloorManifestSchema.safeParse(input);
  if (!parsed.success) {
    throw new FloorManifestValidationError(
      parsed.error.issues.map((issue) => ({
        path: issue.path.length > 0 ? issue.path.join('.') : '(root)',
        message: issue.message,
      })),
    );
  }

  const manifest = parsed.data;
  const issues: WorldPackIssue[] = [];
  const b = manifest.bounds;

  // --- bounds и сетка ---
  if (b.maxGx < b.minGx || b.maxGy < b.minGy) {
    issues.push({ path: 'bounds', message: 'maxGx/maxGy должны быть ≥ minGx/minGy' });
  }
  if (b.maxGx >= b.minGx && b.maxGy >= b.minGy) {
    const expectedX = b.maxGx - b.minGx + 1;
    const expectedY = b.maxGy - b.minGy + 1;
    if (manifest.grid.cellsX !== expectedX) {
      issues.push({
        path: 'grid.cellsX',
        message: `grid.cellsX (${manifest.grid.cellsX}) не совпадает с шириной bounds (${expectedX})`,
      });
    }
    if (manifest.grid.cellsY !== expectedY) {
      issues.push({
        path: 'grid.cellsY',
        message: `grid.cellsY (${manifest.grid.cellsY}) не совпадает с высотой bounds (${expectedY})`,
      });
    }
  }

  // --- cells: дубли и границы ---
  const seenCells = new Map<string, number>();
  manifest.cells.forEach((cell, i) => {
    const key = cellKey(cell.gx, cell.gy);
    const prev = seenCells.get(key);
    if (prev !== undefined) {
      issues.push({ path: `cells[${i}]`, message: `клетка (${cell.gx},${cell.gy}) дублирует cells[${prev}]` });
    } else {
      seenCells.set(key, i);
    }
    if (!inBounds(cell, b)) {
      issues.push({ path: `cells[${i}]`, message: `клетка (${cell.gx},${cell.gy}) вне bounds` });
    }
  });
  const cellExists = (gx: number, gy: number): boolean => seenCells.has(cellKey(gx, gy));

  // --- portals: уникальность ID, соседство, существование клеток ---
  const portalIds = new Set<string>();
  manifest.portals.forEach((portal, i) => {
    const path = `portals[${i}]`;
    if (portalIds.has(portal.portalId)) {
      issues.push({ path, message: `дублирующий portalId «${portal.portalId}»` });
    }
    portalIds.add(portal.portalId);
    if (!isAdjacent(portal.cells[0], portal.cells[1])) {
      issues.push({
        path,
        message: `клетки портала не соседние: ${cellKey(portal.cells[0].gx, portal.cells[0].gy)} и ${cellKey(portal.cells[1].gx, portal.cells[1].gy)}`,
      });
    }
    for (const cell of portal.cells) {
      if (!cellExists(cell.gx, cell.gy)) {
        issues.push({ path, message: `портал ссылается на отсутствующую клетку (${cell.gx},${cell.gy})` });
      }
    }
  });

  // --- edges: соседство, существование клеток и порталов ---
  manifest.edges.forEach((edge, i) => {
    const path = `edges[${i}]`;
    if (!isAdjacent(edge.from, edge.to)) {
      issues.push({
        path,
        message: `клетки ребра не соседние: ${cellKey(edge.from.gx, edge.from.gy)} и ${cellKey(edge.to.gx, edge.to.gy)}`,
      });
    }
    for (const cell of [edge.from, edge.to]) {
      if (!cellExists(cell.gx, cell.gy)) {
        issues.push({ path, message: `ребро ссылается на отсутствующую клетку (${cell.gx},${cell.gy})` });
      }
    }
    if (edge.portalId !== undefined && !portalIds.has(edge.portalId)) {
      issues.push({ path, message: `ребро ссылается на несуществующий portalId «${edge.portalId}»` });
    }
  });

  // --- zones: уникальность ID, границы клеток и прямоугольника ---
  const zoneIds = new Set<string>();
  manifest.zones.forEach((zone, i) => {
    const path = `zones[${i}]`;
    if (zoneIds.has(zone.zoneId)) {
      issues.push({ path, message: `дублирующий zoneId «${zone.zoneId}»` });
    }
    zoneIds.add(zone.zoneId);
    zone.cells.forEach((cell, j) => {
      if (!inBounds(cell, b)) {
        issues.push({ path: `${path}.cells[${j}]`, message: `клетка (${cell.gx},${cell.gy}) вне bounds` });
      }
      if (!cellExists(cell.gx, cell.gy)) {
        issues.push({
          path: `${path}.cells[${j}]`,
          message: `зона ссылается на отсутствующую клетку (${cell.gx},${cell.gy})`,
        });
      }
    });
    if (zone.rect !== undefined) {
      const rect = zone.rect;
      if (rect.maxGx < rect.minGx || rect.maxGy < rect.minGy) {
        issues.push({ path: `${path}.rect`, message: 'maxGx/maxGy должны быть ≥ minGx/minGy' });
      } else {
        for (let gx = rect.minGx; gx <= rect.maxGx; gx += 1) {
          for (let gy = rect.minGy; gy <= rect.maxGy; gy += 1) {
            if (!cellExists(gx, gy)) {
              issues.push({
                path: `${path}.rect`,
                message: `прямоугольник зоны покрывает отсутствующую клетку (${gx},${gy})`,
              });
            }
          }
        }
      }
    }
  });

  // --- spawn points: уникальность ID, границы, существование клетки ---
  const spawnIds = new Set<string>();
  manifest.spawnPoints.forEach((spawn, i) => {
    const path = `spawnPoints[${i}]`;
    if (spawnIds.has(spawn.spawnId)) {
      issues.push({ path, message: `дублирующий spawnId «${spawn.spawnId}»` });
    }
    spawnIds.add(spawn.spawnId);
    if (!inBounds(spawn.cell, b)) {
      issues.push({ path, message: `клетка спавна (${spawn.cell.gx},${spawn.cell.gy}) вне bounds` });
    } else if (!cellExists(spawn.cell.gx, spawn.cell.gy)) {
      issues.push({ path, message: `спавн ссылается на отсутствующую клетку (${spawn.cell.gx},${spawn.cell.gy})` });
    }
  });

  // --- anchors: уникальность ID, границы, существование клетки ---
  const anchorIds = new Set<string>();
  manifest.anchors.forEach((anchor, i) => {
    const path = `anchors[${i}]`;
    if (anchorIds.has(anchor.anchorId)) {
      issues.push({ path, message: `дублирующий anchorId «${anchor.anchorId}»` });
    }
    anchorIds.add(anchor.anchorId);
    if (!inBounds(anchor.cell, b)) {
      issues.push({ path, message: `клетка якоря (${anchor.cell.gx},${anchor.cell.gy}) вне bounds` });
    } else if (!cellExists(anchor.cell.gx, anchor.cell.gy)) {
      issues.push({
        path,
        message: `якорь ссылается на отсутствующую клетку (${anchor.cell.gx},${anchor.cell.gy})`,
      });
    }
    if (anchor.kind === 'task' && anchor.taskId === undefined) {
      issues.push({ path, message: 'якорь типа «task» обязан указывать taskId' });
    }
  });

  // --- tasks: уникальность ID и ссылки на якоря ---
  const taskIds = new Set<string>();
  manifest.tasks.forEach((task, i) => {
    const path = `tasks[${i}]`;
    if (taskIds.has(task.taskId)) {
      issues.push({ path, message: `дублирующий taskId «${task.taskId}»` });
    }
    taskIds.add(task.taskId);
    for (const anchorId of taskReferencedAnchorIds(task)) {
      if (!anchorIds.has(anchorId)) {
        issues.push({ path, message: `задача ссылается на несуществующий anchorId «${anchorId}»` });
      }
    }
    if (task.availability?.requiredItemId !== undefined && task.primitive !== 'pickup_insert') {
      issues.push({
        path,
        message: 'requiredItemId применим только к примитиву pickup_insert',
      });
    }
  });

  // --- обратная ссылка якоря на задачу ---
  manifest.anchors.forEach((anchor, i) => {
    if (anchor.taskId === undefined) return;
    if (!taskIds.has(anchor.taskId)) {
      issues.push({
        path: `anchors[${i}]`,
        message: `якорь ссылается на несуществующий taskId «${anchor.taskId}»`,
      });
    }
  });

  // --- lights: уникальность ID, границы, существование клетки и генератора ---
  const lightIds = new Set<string>();
  manifest.lights.forEach((light, i) => {
    const path = `lights[${i}]`;
    if (lightIds.has(light.lightId)) {
      issues.push({ path, message: `дублирующий lightId «${light.lightId}»` });
    }
    lightIds.add(light.lightId);
    if (!inBounds(light.cell, b)) {
      issues.push({ path, message: `клетка света (${light.cell.gx},${light.cell.gy}) вне bounds` });
    } else if (!cellExists(light.cell.gx, light.cell.gy)) {
      issues.push({
        path,
        message: `свет ссылается на отсутствующую клетку (${light.cell.gx},${light.cell.gy})`,
      });
    }
    if (light.generatorAnchorId !== undefined && !anchorIds.has(light.generatorAnchorId)) {
      issues.push({
        path,
        message: `свет ссылается на несуществующий generatorAnchorId «${light.generatorAnchorId}»`,
      });
    }
  });

  if (issues.length > 0) {
    throw new FloorManifestValidationError(issues);
  }
  return manifest;
}

/**
 * Загрузка манифеста этажа из JSON-текста (чистая функция, без файлового I/O).
 */
export function parseFloorManifest(jsonText: string): FloorManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(jsonText);
  } catch (cause) {
    throw new FloorManifestValidationError([
      {
        path: '(json)',
        message: `некорректный JSON: ${cause instanceof Error ? cause.message : String(cause)}`,
      },
    ]);
  }
  return validateFloorManifest(raw);
}

/**
 * Проекция манифеста в серверную runtime-модель.
 *
 * `visuals` отбрасывается: серверная логика механик v1 не читает и не требует
 * художественные слои (D302). Проверка этого — отдельная unit-регрессия.
 */
export function toServerFloorDefinition(manifest: FloorManifest): ServerFloorDefinition {
  const { visuals: _visuals, ...server } = manifest;
  return server;
}
