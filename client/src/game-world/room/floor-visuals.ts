import {
  FloorManifestSchema,
  FloorOcclusionWallSchema,
  type FloorManifest,
  type FloorOcclusionWall,
} from '@mnemosin/contracts';

import type { ClientCollisionWorld } from '../collision.js';
import { CHARACTER_VISUAL_CONFIG } from '../character/character-config.js';
import { buildFloorShadowModel, type FloorShadowModel } from '../character/character-shadow.js';

/**
 * Загрузка визуальных данных этажа на клиенте (Трек B).
 *
 * ГРАНИЦА ТРЕКОВ (D302): сервер **не читает** `visuals` — он отбрасывает эту
 * секцию при загрузке манифеста. Клиент, наоборот, читает её из статического
 * манифеста, который лежит рядом с ассетами этажа (`client/public/rooms/…`).
 * Поэтому серверная и клиентская части не связаны: контент лежит в одном
 * месте, но читают его разные слои.
 *
 * Инвариант `client-contracts-only`: клиент импортирует только
 * `@mnemosin/contracts` и свои модули.
 */

/** Каталог статики 1-го этажа (собран в `client/dist` при production-сборке). */
export const FLOOR_1_STATIC_DIR = '/rooms/floor-1';

/** Манифест 1-го этажа в статике клиента. */
export const FLOOR_1_MANIFEST_URL = `${FLOOR_1_STATIC_DIR}/floor-1.manifest.json`;

/** Конфиг прозрачности южных стен (отдельный файл экспорта из Blender). */
export const FLOOR_1_OCCLUSION_URL = `${FLOOR_1_STATIC_DIR}/floor-1-occlusion.json`;

/** Калибровка проекции этажа (числа — данные Трека B, не игровое правило). */
export interface FloorProjectionCalibration {
  readonly originX: number;
  readonly originY: number;
  readonly tileWidth: number;
  readonly tileDepth: number;
  readonly elevationStep: number;
}

/** Всё, что клиенту нужно от визуальной части этажа. */
export interface FloorVisualsPayload {
  /** Текстура пола/комнаты (нижний слой сцены). */
  readonly albedoUrl: string | null;
  readonly normalUrl: string | null;
  readonly dataUrl: string | null;
  readonly projection: FloorProjectionCalibration;
  readonly occlusionWalls: readonly FloorOcclusionWall[];
  /** Данные коллизий для клиентского предсказания (без visuals). */
  readonly collisionWorld?: ClientCollisionWorld;
  /** Комнаты и источники света этажа — для динамических теней силуэта. */
  readonly shadowModel: FloorShadowModel;
  /** Стартовая точка камеры (первый спавн манифеста). */
  readonly defaultCenter: { readonly x: number; readonly y: number };
}

/** Калибровка по умолчанию — совпадает с прежней клиентской (P03). */
export const DEFAULT_FLOOR_PROJECTION: FloorProjectionCalibration = Object.freeze({
  originX: 0,
  originY: 0,
  tileWidth: 64,
  tileDepth: 40,
  elevationStep: 48,
});

function calibrationFrom(manifest: FloorManifest): FloorProjectionCalibration {
  const projection = manifest.visuals?.projection;
  return {
    originX: projection?.originX ?? DEFAULT_FLOOR_PROJECTION.originX,
    originY: projection?.originY ?? DEFAULT_FLOOR_PROJECTION.originY,
    tileWidth: projection?.tileWidth ?? manifest.grid.tileWidth,
    tileDepth: projection?.tileDepth ?? manifest.grid.tileDepth,
    elevationStep: projection?.elevationStep ?? DEFAULT_FLOOR_PROJECTION.elevationStep,
  };
}

function centerFrom(manifest: FloorManifest): { readonly x: number; readonly y: number } {
  const spawn = manifest.spawnPoints[0];
  if (spawn !== undefined) return { x: spawn.cell.gx + 0.5, y: spawn.cell.gy + 0.5 };
  return {
    x: (manifest.bounds.minGx + manifest.bounds.maxGx + 1) / 2,
    y: (manifest.bounds.minGy + manifest.bounds.maxGy + 1) / 2,
  };
}

/** Разбор конфига прозрачности из отдельного файла (массив стен). */
export function parseOcclusionWalls(raw: unknown): readonly FloorOcclusionWall[] {
  return FloorOcclusionWallSchema.array().parse(raw);
}

/**
 * Загрузка визуальных данных этажа: манифест (albedo + калибровка) и
 * конфиг прозрачности стен.
 *
 * Ошибка загрузки не должна ломать игру: клиент возвращает `null`, и рендер
 * остаётся на примитивной комнате P03.
 */
export async function loadFloorVisuals(
  fetchImpl: typeof fetch,
  manifestUrl: string = FLOOR_1_MANIFEST_URL,
  occlusionUrl: string = FLOOR_1_OCCLUSION_URL,
): Promise<FloorVisualsPayload | null> {
  try {
    const [manifestResponse, occlusionResponse] = await Promise.all([
      fetchImpl(manifestUrl),
      fetchImpl(occlusionUrl).catch(() => null),
    ]);
    if (!manifestResponse.ok) return null;
    const manifest = FloorManifestSchema.parse(await manifestResponse.json());

    let occlusionWalls: readonly FloorOcclusionWall[] = manifest.visuals?.occlusionWalls ?? [];
    if (occlusionResponse !== null && occlusionResponse.ok) {
      try {
        const parsed = parseOcclusionWalls(await occlusionResponse.json());
        if (parsed.length > 0) occlusionWalls = parsed;
      } catch {
        // некорректный файл прозрачности — используем стены из манифеста
      }
    }

    // Передаём геометрию без потери optional-полей: пустой portalId не должен
    // превращать обычную стену в ссылку на несуществующий портал.
    const collisionWorld = {
      bounds: manifest.bounds,
      cells: manifest.cells,
      edges: manifest.edges,
      portals: manifest.portals,
    };

    return {
      albedoUrl: manifest.visuals?.albedo ?? null,
      normalUrl: manifest.visuals?.normal ?? null,
      dataUrl: manifest.visuals?.data ?? null,
      projection: calibrationFrom(manifest),
      occlusionWalls,
      collisionWorld,
      shadowModel: buildFloorShadowModel(manifest, CHARACTER_VISUAL_CONFIG),
      defaultCenter: centerFrom(manifest),
    };
  } catch {
    return null;
  }
}
