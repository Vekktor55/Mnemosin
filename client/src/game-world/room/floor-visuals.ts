import {
  FloorManifestSchema,
  FloorOcclusionWallSchema,
  type FloorManifest,
  type FloorOcclusionWall,
} from '@mnemosin/contracts';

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
  readonly collisionWorld?: {
    readonly bounds: { readonly minGx: number; readonly minGy: number; readonly maxGx: number; readonly maxGy: number };
    readonly cells: readonly {
      readonly gx: number;
      readonly gy: number;
      readonly walkable: boolean;
      readonly blocksVision?: boolean;
    }[];
    readonly edges: readonly {
      readonly from: { readonly gx: number; readonly gy: number };
      readonly to: { readonly gx: number; readonly gy: number };
      readonly blocksMovement: boolean;
      readonly blocksVision?: boolean;
      readonly portalId?: string;
    }[];
    readonly portals: readonly {
      readonly portalId: string;
      readonly kind: 'door' | 'passage' | 'airlock';
      readonly cells: readonly [
        { readonly gx: number; readonly gy: number },
        { readonly gx: number; readonly gy: number },
      ];
      readonly stateObjectId?: string;
      readonly initialState?: 'open' | 'closed' | 'locked';
      state?: 'open' | 'closed' | 'locked';
    }[];
  };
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
    const manifestResponse = await fetchImpl(manifestUrl);
    if (!manifestResponse.ok) return null;
    const manifest = FloorManifestSchema.parse(await manifestResponse.json());

    let occlusionWalls: readonly FloorOcclusionWall[] = manifest.visuals?.occlusionWalls ?? [];
    try {
      const occlusionResponse = await fetchImpl(occlusionUrl);
      if (occlusionResponse.ok) {
        const parsed = parseOcclusionWalls(await occlusionResponse.json());
        if (parsed.length > 0) occlusionWalls = parsed;
      }
    } catch {
      // отдельного файла может не быть — тогда берём стены из манифеста
    }

    // Извлекаем коллизионную геометрию для клиентского предсказания
    const collisionWorld = {
      bounds: manifest.bounds,
      cells: manifest.cells.map(
        (cell: {
          gx: number;
          gy: number;
          walkable: boolean;
          blocksVision?: boolean | undefined;
          terrain?: string | undefined;
        }) => ({
          gx: cell.gx,
          gy: cell.gy,
          walkable: cell.walkable,
          blocksVision: cell.blocksVision ?? false,
        }),
      ),
      edges: manifest.edges.map(
        (edge: {
          from: { gx: number; gy: number };
          to: { gx: number; gy: number };
          blocksMovement: boolean;
          blocksVision?: boolean | undefined;
          portalId?: string | undefined;
        }) => ({
          from: edge.from,
          to: edge.to,
          blocksMovement: edge.blocksMovement,
          blocksVision: edge.blocksVision ?? false,
          portalId: edge.portalId ?? '',
        }),
      ),
      portals: (
        manifest.portals as Array<{
          portalId: string;
          kind: 'door' | 'passage' | 'airlock';
          cells: readonly [{ gx: number; gy: number }, { gx: number; gy: number }];
          stateObjectId?: string | undefined;
          initialState?: 'open' | 'closed' | 'locked';
        }>
      ).map((portal) => {
        const initialState = (portal.initialState ?? 'closed') as 'open' | 'closed' | 'locked';
        return {
          portalId: portal.portalId,
          kind: portal.kind,
          cells: portal.cells,
          stateObjectId: portal.stateObjectId ?? '',
          initialState,
          state: initialState,
        };
      }),
    };

    return {
      albedoUrl: manifest.visuals?.albedo ?? null,
      normalUrl: manifest.visuals?.normal ?? null,
      dataUrl: manifest.visuals?.data ?? null,
      projection: calibrationFrom(manifest),
      occlusionWalls,
      collisionWorld,
      defaultCenter: centerFrom(manifest),
    };
  } catch {
    return null;
  }
}
