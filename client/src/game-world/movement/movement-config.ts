/**
 * Клиентское зеркало внешнего конфига движения (`assets/data/movement.json`).
 *
 * Клиент не может читать `assets/**` (слой закрыт contracts-only), поэтому
 * значения продублированы здесь, а unit-тест паритета сверяет их с серверным
 * JSON и с `HotRuntimeConfig`. Расхождение — падение теста, а не «резиновый»
 * откат в рантайме.
 */
export interface ClientMovementConfig {
  /** Максимальная скорость движения, клеток/с. */
  readonly speedCellsPerSecond: number;
  /** Радиус круга коллизии игрока, клетки (метры prototype-сетки). */
  readonly playerRadius: number;
  /** Время разгона до максимальной скорости, с. */
  readonly accelerationSeconds: number;
  /** Время торможения до нуля, с. */
  readonly decelerationSeconds: number;
  /** Шаг интеграции движения (зеркало серверного FIXED_DT), с. */
  readonly fixedDtSeconds: number;
}

export const CLIENT_MOVEMENT_CONFIG: ClientMovementConfig = Object.freeze({
  speedCellsPerSecond: 2,
  playerRadius: 0.3,
  accelerationSeconds: 0.12,
  decelerationSeconds: 0.08,
  fixedDtSeconds: 0.05,
});
