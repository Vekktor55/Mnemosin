import type { FloorOcclusionWall } from '@mnemosin/contracts';

/**
 * Прозрачность южных стен (Трек B, слой поверх игроков).
 *
 * ЧИСТЫЙ МОДУЛЬ: без PixiJS и без DOM — поэтому проверяется обычным
 * unit-тестом в node. Правило срабатывания — G2: точка внутри прямоугольника,
 * если `minX <= worldX < maxX && minY <= worldY < maxY` (полуоткрытый интервал,
 * без квантизации).
 *
 * ПРИВАТНОСТЬ: модуль ничего не знает про игроков вообще — на вход подаются
 * координаты **локального** игрока, поэтому удалённые игроки не могут сделать
 * стены прозрачными.
 */

/** Время перехода прозрачности (PROTOTYPE-ONLY, ~150–200 мс). */
export const OCCLUSION_FADE_MS = 175;

/** Попадает ли мировая точка в прямоугольник триггера. */
export function isInsideOcclusionRect(
  worldX: number,
  worldY: number,
  rect: { readonly minX: number; readonly minY: number; readonly maxX: number; readonly maxY: number },
): boolean {
  return worldX >= rect.minX && worldX < rect.maxX && worldY >= rect.minY && worldY < rect.maxY;
}

/**
 * Идентификаторы комнат, в которых локальный игрок находится сейчас.
 *
 * Одна комната может иметь несколько прямоугольников (Г-образная
 * `03_Ресепшен`), поэтому проверяются все `triggerRects` каждой стены.
 * Порядок — как в конфиге, дубликаты не возвращаются.
 */
export function resolveOccludedRoomIds(
  worldX: number,
  worldY: number,
  walls: readonly FloorOcclusionWall[],
): readonly string[] {
  const result: string[] = [];
  for (const wall of walls) {
    if (result.includes(wall.roomId)) continue;
    for (const rect of wall.triggerRects) {
      if (isInsideOcclusionRect(worldX, worldY, rect)) {
        result.push(wall.roomId);
        break;
      }
    }
  }
  return result;
}

/**
 * Один шаг плавной интерполяции alpha.
 *
 * За `transitionMs` alpha проходит весь диапазон `[minAlpha, 1]`, поэтому
 * скорость зависит от целевого значения: переход к `fadeAlpha` и обратно к `1`
 * занимает одинаковое время. Результат всегда лежит в `[minAlpha, 1]`.
 */
export function stepOcclusionAlpha(
  currentAlpha: number,
  targetAlpha: number,
  dtMs: number,
  transitionMs: number,
  minAlpha = 0,
): number {
  const duration = transitionMs > 0 ? transitionMs : 1;
  const range = 1 - minAlpha;
  const speed = range / duration;
  const maxMove = speed * Math.max(0, dtMs);
  const delta = targetAlpha - currentAlpha;
  const next = Math.abs(delta) <= maxMove ? targetAlpha : currentAlpha + Math.sign(delta) * maxMove;
  return Math.min(1, Math.max(minAlpha, next));
}

/**
 * Вычисляет Y-сортировку (zIndex) для южной стены относительно X-координаты игрока.
 *
 * Южная стена комнаты N является одновременно северной стеной комнаты N+1 (южнее).
 * Чтобы стена не обрезала игрока, стоящего в соседней южной комнате, нужно:
 * - Если игрок стоит по X над стене (referenceX попадает в triggerRect) — стена рисуется ПОД игроком.
 * - Иначе стена рисуется НАД игроком (когда игрок внутри комнаты).
 *
 * @param triggerRects - прямоугольники триггеров стены (мировые координаты в клетках)
 * @param referenceX - X-координата игрока в мировых координатах (в клетках)
 * @returns Y-координата для сортировки (в мировых клетках * 100 для zIndex)
 */
export function computeWallSortY(
  triggerRects: ReadonlyArray<{ minX: number; minY: number; maxX: number; maxY: number }>,
  referenceX: number,
): number {
  // Ищем все прямоугольники, в которые попадает referenceX
  const matching = triggerRects.filter((r) => referenceX >= r.minX && referenceX <= r.maxX);

  if (matching.length > 0) {
    // Игрок стоит по X над стеной — возвращаем минимальную maxY (южную кромку)
    // Для L-образных комнат (например, 03_Ресепшен) это вернёт южную кромку именно того крыла,
    // над которым стоит игрок.
    return Math.min(...matching.map((r) => r.maxY));
  }

  // Игрок не стоит по X над стеной — возвращаем максимальную maxY (стена рисуется НАД игроком)
  return Math.max(...triggerRects.map((r) => r.maxY));
}
