import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FloorId,
  ObjectId,
  WorldId,
  WorldSpaceId,
  type FloorManifest,
  type SpatialWorldPack,
} from '@mnemosin/contracts';
import {
  parseFloorManifest,
  parseWorldPack,
  toServerFloorDefinition,
  type ServerFloorDefinition,
} from '@mnemosin/core';

/**
 * Загрузка этажа прототипа из контента (Трек B) и адаптация его в серверную
 * геометрию HOT.
 *
 * ГРАНИЦА СЛОЁВ (D302): манифест этажа — единственная точка пересечения
 * Трека A (серверные механики) и Трека B (графика). Сервер читает геометрию,
 * зоны, якоря и спавны и **не читает** `visuals`: визуальные слои и калибровка
 * проекции остаются данными клиента.
 *
 * Адаптер здесь (в wiring-слое приложения), а не в `core/`, потому что он
 * читает файл и выводит runtime-идентификаторы UUID из контентного слага —
 * это работа обвязки, а не доменное правило.
 */

/** Какой этаж поднимать в dev-окружении. */
export type PrototypeFloorKind = 'floor-1' | 'p03';

/** Загруженный этаж: манифест, серверная модель (без visuals) и World Pack. */
export interface PrototypeFloor {
  readonly kind: PrototypeFloorKind;
  /** Полный манифест (включая `visuals`) — только для диагностики и клиента. */
  readonly manifest: FloorManifest;
  /** Серверная модель: та же структура без секции `visuals`. */
  readonly serverDefinition: ServerFloorDefinition;
  /** Адаптированная геометрия для `HotRuntime`. */
  readonly pack: SpatialWorldPack;
}

/** Относительный путь контента 1-го этажа (экспорт из Blender). */
export const FLOOR_1_CONTENT_PATH = 'content/floors/floor-1/floor-1.manifest.json';

/**
 * Детерминированный UUID из пространства имён и имени.
 *
 * Нужен, чтобы runtime-идентификаторы World Pack (`worldId`/`floorId`/
 * `worldSpaceId`) были стабильны между перезапусками и не требовали правок
 * контента автором этажа.
 */
export function deriveUuid(namespace: string, name: string): string {
  const hex = createHash('sha256').update(`${namespace}:${name}`).digest('hex').slice(0, 32).split('');
  hex[12] = '5';
  hex[16] = ((Number.parseInt(hex[16] ?? '0', 16) & 0x3) | 0x8).toString(16);
  const joined = hex.join('');
  return [
    joined.slice(0, 8),
    joined.slice(8, 12),
    joined.slice(12, 16),
    joined.slice(16, 20),
    joined.slice(20, 32),
  ].join('-');
}

/**
 * Адаптер манифеста этажа → `SpatialWorldPack` (геометрия HOT).
 *
 * Формы `cells`/`edges`/`portals` у манифеста и World Pack совпадают, поэтому
 * перенос прямой. Различаются три вещи:
 *  - идентификаторы (`floorId` — слаг в манифесте, UUID в World Pack);
 *  - точки спавна (клетка в манифесте, непрерывная позиция в World Pack);
 *  - объекты мира: у манифеста их нет, поэтому для каждого портала
 *    синтезируется объект-дверь (и `stateObjectId` в портале), чтобы сцена
 *    транслировала состояние дверей клиенту.
 */
export function floorManifestToSpatialWorldPack(manifest: FloorManifest): SpatialWorldPack {
  const objects = manifest.portals.map((portal) => ({
    objectId: ObjectId.parse(deriveUuid('object', portal.portalId)),
    position: {
      x: (portal.cells[0].gx + portal.cells[1].gx + 1) / 2,
      y: (portal.cells[0].gy + portal.cells[1].gy + 1) / 2,
    },
  }));

  return {
    manifest: {
      packId: manifest.floorId,
      schemaVersion: manifest.manifestVersion,
      contentVersion: '1.0.0',
      worldId: WorldId.parse(deriveUuid('world', manifest.floorId)),
      floorId: FloorId.parse(deriveUuid('floor', manifest.floorId)),
      worldSpaceId: WorldSpaceId.parse(deriveUuid('world-space', manifest.floorId)),
      bounds: manifest.bounds,
    },
    cells: manifest.cells.map((cell) => ({
      gx: cell.gx,
      gy: cell.gy,
      walkable: cell.walkable,
      ...(cell.blocksVision !== undefined ? { blocksVision: cell.blocksVision } : {}),
      ...(cell.terrain !== undefined ? { terrain: cell.terrain } : {}),
    })),
    edges: manifest.edges.map((edge) => ({
      from: edge.from,
      to: edge.to,
      blocksMovement: edge.blocksMovement,
      ...(edge.blocksVision !== undefined ? { blocksVision: edge.blocksVision } : {}),
      ...(edge.portalId !== undefined ? { portalId: edge.portalId } : {}),
    })),
    portals: manifest.portals.map((portal, index) => ({
      portalId: portal.portalId,
      // `airlock` — содержательный вид двери из Blender-экспорта; по геометрии
      // это обычная дверь, поэтому набор World Pack ('door'|'passage') не меняется.
      kind: portal.kind === 'airlock' ? ('door' as const) : portal.kind,
      cells: portal.cells,
      stateObjectId: objects[index]?.objectId,
      ...(portal.initialState !== undefined ? { initialState: portal.initialState } : {}),
    })),
    spawnPoints: manifest.spawnPoints.map((spawn) => ({
      spawnPointId: spawn.spawnId,
      position: { x: spawn.cell.gx + 0.5, y: spawn.cell.gy + 0.5 },
      ...(spawn.label !== undefined ? { label: spawn.label } : {}),
    })),
    objects,
  };
}

/**
 * Загрузка 1-го этажа из контента: `parseFloorManifest` (валидация) →
 * `toServerFloorDefinition` (отбрасывание `visuals`) → адаптер геометрии.
 */
export function loadFloorManifestFloor(root: string): PrototypeFloor {
  const path = resolve(root, FLOOR_1_CONTENT_PATH);
  const manifest = parseFloorManifest(readFileSync(path, 'utf8'));
  return {
    kind: 'floor-1',
    manifest,
    serverDefinition: toServerFloorDefinition(manifest),
    pack: floorManifestToSpatialWorldPack(manifest),
  };
}

/** Этаж, поднятый в dev-окружении, и его точки спавна для двух игроков. */
export interface LoadedPrototypeFloor {
  readonly kind: PrototypeFloorKind;
  readonly pack: SpatialWorldPack;
  /** Идентификаторы точек спавна в порядке выдачи игрокам. */
  readonly spawnPointIds: readonly string[];
  /** Манифест 1-го этажа (`null` для P03-фикстуры). */
  readonly manifest: FloorManifest | null;
}

/** Путь P03-фикстуры (запасной вариант и E2E). */
export const P03_FIXTURE_PATH = 'tests/fixtures/worldpack.v4.test.json';

/**
 * Выбор этажа окружения: `MNEMOSIN_PROTOTYPE_FLOOR=p03` возвращает сервер на
 * тестовую P03-фикстуру, иначе (по умолчанию в dev) — на 1-й этаж из контента.
 */
export function resolvePrototypeFloorKind(env: NodeJS.ProcessEnv): PrototypeFloorKind {
  return env['MNEMOSIN_PROTOTYPE_FLOOR'] === 'p03' ? 'p03' : 'floor-1';
}

/**
 * Загрузка этажа прототипа. Для `floor-1` читается контент, для `p03` —
 * тестовая фикстура (она же используется E2E).
 */
export function loadPrototypeFloor(root: string, kind: PrototypeFloorKind): LoadedPrototypeFloor {
  if (kind === 'floor-1') {
    const floor = loadFloorManifestFloor(root);
    return {
      kind: 'floor-1',
      pack: floor.pack,
      spawnPointIds: floor.manifest.spawnPoints.slice(0, 2).map((spawn) => spawn.spawnId),
      manifest: floor.manifest,
    };
  }
  const pack = parseWorldPack(readFileSync(resolve(root, P03_FIXTURE_PATH), 'utf8'));
  return { kind: 'p03', pack, spawnPointIds: ['player-1', 'player-2'], manifest: null };
}

/**
 * Загрузка этажа с безопасным откатом на P03-фикстуру: если контент 1-го этажа
 * отсутствует или невалиден, прототип остаётся работоспособным.
 */
export function loadPrototypeFloorSafe(
  root: string,
  kind: PrototypeFloorKind,
  onFallback: (cause: unknown) => void,
): LoadedPrototypeFloor {
  if (kind === 'p03') return loadPrototypeFloor(root, 'p03');
  try {
    return loadPrototypeFloor(root, 'floor-1');
  } catch (cause) {
    onFallback(cause);
    return loadPrototypeFloor(root, 'p03');
  }
}
