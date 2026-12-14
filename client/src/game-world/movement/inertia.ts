import type { WorldPosition } from '@mnemosin/contracts';

/**
 * Клиентское зеркало серверной инерции движения (`core/src/hot/inertia.ts`).
 *
 * Точный порт: клиент обязан воспроизводить серверный шаг бит-в-бит, иначе
 * prediction «уедет» и reconciliation станет резиновым. Расхождение ловит
 * unit-тест паритета, который гоняет одни и те же inputs через серверную
 * симуляцию и клиентский prediction.
 */
export interface DriveVelocityConfig {
  readonly accelerationSeconds: number;
  readonly decelerationSeconds: number;
  readonly maxSpeedCellsPerSecond: number;
}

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

/** Гашение компоненты скорости, направленной В стену (нормаль наружу). */
export function dampVelocityAtNormal(velocity: WorldPosition, normal: WorldPosition | null): WorldPosition {
  if (normal === null) return velocity;
  const into = velocity.x * normal.x + velocity.y * normal.y;
  if (into >= 0) return velocity;
  return { x: velocity.x - normal.x * into, y: velocity.y - normal.y * into };
}
