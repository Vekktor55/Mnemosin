import type { WorldPosition } from '@mnemosin/contracts';

/**
 * Инерция скорости HOT-движения (D296).
 *
 * Скорость не скачет: за тик она меняется не больше чем на `rate · dt`, где
 * rate задан конфигом (разгон — `maxSpeed / accelerationSeconds`, торможение —
 * `maxSpeed / decelerationSeconds`). Поэтому разгон до максимальной скорости
 * занимает `accelerationSeconds`, а торможение до нуля — `decelerationSeconds`.
 *
 * Формулы не содержат «магических» чисел: все величины приходят из
 * `HotRuntimeConfig`, который собирается из внешнего конфига движения.
 */
export interface DriveVelocityConfig {
  /** Время разгона до максимальной скорости, с. */
  readonly accelerationSeconds: number;
  /** Время торможения до нуля, с. */
  readonly decelerationSeconds: number;
  /** Максимальная скорость движения, клеток/с. */
  readonly maxSpeedCellsPerSecond: number;
}

/**
 * Один шаг разгона/торможения: векторное приближение к целевой скорости.
 *
 * Векторное (а не покомпонентное) приближение даёт естественный поворот: при
 * смене направления скорость плавно доворачивается, а её модуль временно
 * проседает — как при переносе веса в игре.
 */
export function stepDriveVelocity(
  current: WorldPosition,
  target: WorldPosition,
  config: DriveVelocityConfig,
  dtSeconds: number,
): WorldPosition {
  const targetSpeed = Math.hypot(target.x, target.y);
  const currentSpeed = Math.hypot(current.x, current.y);
  if (targetSpeed === 0 && currentSpeed === 0) return { x: 0, y: 0 };

  const deltaX = target.x - current.x;
  const deltaY = target.y - current.y;
  const distance = Math.hypot(deltaX, deltaY);
  if (distance === 0) return { x: current.x, y: current.y };

  const accelerating = targetSpeed > currentSpeed;
  const timeConstant = accelerating ? config.accelerationSeconds : config.decelerationSeconds;
  const maxDelta = (config.maxSpeedCellsPerSecond / timeConstant) * dtSeconds;
  if (distance <= maxDelta) return { x: target.x, y: target.y };
  return {
    x: current.x + (deltaX / distance) * maxDelta,
    y: current.y + (deltaY / distance) * maxDelta,
  };
}

/**
 * Гашение компоненты скорости, направленной В стену.
 *
 * `normal` — нормаль ПЕРВОГО контакта, направленная наружу от препятствия.
 * Компонента скорости внутрь стены удаляется, касательная сохраняется: игрок
 * скользит вдоль стены, а не «упирается» в неё остаточной скоростью.
 */
export function dampVelocityAtNormal(velocity: WorldPosition, normal: WorldPosition | null): WorldPosition {
  if (normal === null) return velocity;
  const into = velocity.x * normal.x + velocity.y * normal.y;
  if (into >= 0) return velocity;
  return { x: velocity.x - normal.x * into, y: velocity.y - normal.y * into };
}
