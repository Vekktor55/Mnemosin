import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { z } from 'zod';

/**
 * Внешние параметры движения (PROTOTYPE-ONLY, не игровой баланс).
 *
 * Единственный источник правды для сервера и клиента: клиент не может
 * читать `assets/**` (слой клиента закрыт contracts-only), поэтому у него
 * своё зеркало, а расхождение ловит unit-тест паритета.
 */
export const MovementConfigSchema = z
  .object({
    /** Максимальная скорость движения, клеток/с. */
    speedCellsPerSecond: z.number().finite().positive(),
    /** Радиус круга коллизии игрока, клетки (метры prototype-сетки). */
    playerRadius: z.number().finite().positive(),
    /** Время разгона до максимальной скорости, с. */
    accelerationSeconds: z.number().finite().positive(),
    /** Время торможения до нуля, с. */
    decelerationSeconds: z.number().finite().positive(),
    /** Шаг интеграции движения (совпадает с FIXED_DT HOT-симуляции), с. */
    fixedDtSeconds: z.number().finite().positive(),
  })
  .strict();

export type MovementConfig = z.infer<typeof MovementConfigSchema>;

export const MOVEMENT_CONFIG_PATH = 'assets/data/movement.json';

export function loadMovementConfig(root: string): MovementConfig {
  const path = resolve(root, MOVEMENT_CONFIG_PATH);
  return MovementConfigSchema.parse(JSON.parse(readFileSync(path, 'utf8')));
}
