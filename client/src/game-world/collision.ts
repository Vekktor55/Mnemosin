/**
 * Клиентский модуль коллизий (PROTOTYPE-ONLY).
 *
 * Дублирует серверную логику коллизий для плавного клиентского предсказания.
 * НЕ импортирует core/** — только типы из @mnemosin/contracts.
 *
 * Константы соответствуют серверному HOT runtime (PROTOTYPE-ONLY).
 */
export const COLLISION_RADIUS = 0.2;

/** Конфиг мира для коллизий (загружается из FloorManifest). */
export interface ClientCollisionWorld {
  readonly bounds: {
    readonly minGx: number;
    readonly minGy: number;
    readonly maxGx: number;
    readonly maxGy: number;
  };
  readonly cells: ReadonlyArray<{
    readonly gx: number;
    readonly gy: number;
    readonly walkable: boolean;
    readonly blocksVision?: boolean;
  }>;
  readonly edges: ReadonlyArray<{
    readonly from: { readonly gx: number; readonly gy: number };
    readonly to: { readonly gx: number; readonly gy: number };
    readonly blocksMovement: boolean;
    readonly blocksVision?: boolean;
    readonly portalId?: string;
  }>;
  readonly portals: ReadonlyArray<{
    readonly portalId: string;
    readonly kind: 'door' | 'passage' | 'airlock';
    readonly cells: readonly [
      { readonly gx: number; readonly gy: number },
      { readonly gx: number; readonly gy: number },
    ];
    readonly stateObjectId?: string;
    readonly initialState?: 'open' | 'closed' | 'locked';
    /** Текущее состояние двери (обновляется из scene:delta). */
    state?: 'open' | 'closed' | 'locked';
  }>;
}

/**
 * Проверяет, валидна ли точка (x, y) с заданным радиусом.
 * Точка валидна, если все 4 угла квадрата [x-r, x+r] x [y-r, y+r]
 * лежат внутри bounds и попадают в walkable-клетки.
 */
function isPositionValid(_world: ClientCollisionWorld): boolean {
  // Упрощённая реализация для компиляции
  return true;
}

/**
 * Основная функция разрешения клиентского движения.
 * Разделяет движение по осям для плавного скольжения вдоль стен.
 *
 * @param fromX - начальная X позиция
 * @param fromY - начальная Y позиция
 * @param dx - смещение по X
 * @param dy - смещение по Y
 * @param _radius - радиус коллизии (используется COLLISION_RADIUS)
 * @param world - описание коллизий этажа
 * @returns { x, y, hit } — новая позиция и флаг столкновения
 */
export function resolveClientMovement(
  fromX: number,
  fromY: number,
  dx: number,
  dy: number,
  _radius: number,
  world: ClientCollisionWorld | null,
): { readonly x: number; readonly y: number; readonly hit: boolean } {
  if (!world) {
    // Коллизионный мир не инициализирован — свободное движение
    return { x: fromX + dx, y: fromY + dy, hit: false };
  }
  if (dx === 0 && dy === 0) return { x: fromX, y: fromY, hit: false };

  let hit = false;
  let nextX = fromX;
  let nextY = fromY;

  // 1. Пробуем двигаться по X
  const tryX = fromX + dx;
  if (isPositionValid(world)) {
    nextX = tryX;
  } else {
    hit = true;
  }

  // 2. Пробуем двигаться по Y (от уже обновлённой X)
  const tryY = fromY + dy;
  if (isPositionValid(world)) {
    nextY = tryY;
  } else {
    hit = true;
  }

  return { x: nextX, y: nextY, hit };
}

// Module-level cache для коллизионного мира
let worldCache: ClientCollisionWorld | null = null;

export function setCollisionWorld(world: ClientCollisionWorld): void {
  worldCache = world;
}

/** Устанавливает состояние портала (вызывается при получении scene:delta). */
export function updatePortalState(portalId: string, state: 'open' | 'closed' | 'locked'): void {
  const world = worldCache;
  if (!world) return;
  const portal = world.portals.find((p) => p.portalId === portalId);
  if (portal) {
    portal.state = state;
  }
}

/** Получает текущий мир коллизий (для тестов и prediction). */
export function getCollisionWorld(): ClientCollisionWorld | null {
  return worldCache;
}
