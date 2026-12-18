/**
 * Настройки визуала персонажа (PROTOTYPE-ONLY, не игровой баланс).
 *
 * Числа вынесены из формул в один конфиг: анимация и тени читают их отсюда,
 * а не «зашиты» в коде. Пороги скорости — в клетках/с, времена — в мс.
 */
export interface CharacterVisualConfig {
  /** Скорость, выше которой персонаж считается идущим. */
  readonly walkSpeedThreshold: number;
  /** Скорость, ниже которой персонаж возвращается в idle (гистерезис). */
  readonly idleSpeedThreshold: number;
  /** Задержка перехода walk → idle, мс (защита от дребезга у стен). */
  readonly idleExitDelayMs: number;
  /** Минимальный темп проигрывания walk-клипа. */
  readonly minWalkRate: number;
  /** Максимальный темп проигрывания walk-клипа. */
  readonly maxWalkRate: number;
  /** Угловая скорость плавного поворота персонажа, градусов/с. */
  readonly turnSpeedDegPerSec: number;
  /** Сколько теневых силуэтов рисуется на персонажа. */
  readonly maxShadowSprites: number;
  /** Максимальная прозрачность одного теневого силуэта. */
  readonly shadowMaxAlpha: number;
  /** Максимальный наклон тени (в радианах). */
  readonly shadowMaxSkewRadians: number;
  /** Насколько тень растягивается по Y у края радиуса лампы. */
  readonly shadowStretch: number;
  /** Базовая высота тени под ногами (доля высоты силуэта). */
  readonly shadowBaseScale: number;
  /** Смещение тени от подошв в клетках у края радиуса лампы. */
  readonly shadowOffsetCells: number;
  /** Радиус автоматически сгенерированного потолочного источника света, клетки. */
  readonly defaultLightRadiusCells: number;
  /** Цвет автоматически сгенерированного источника света (RGB 0..1). */
  readonly defaultLightColor: readonly [number, number, number];
  /** Яркость автоматически сгенерированного источника света. */
  readonly defaultLightIntensity: number;
  /** Коэффициент отклика персонажа на свет ламп. */
  readonly lightResponseGain: number;
  /** Насыщенность цветового отклика (0 — только яркость, 1 — цвет лампы). */
  readonly lightResponseSaturation: number;
  /** Минимальная яркость персонажа в неосвещённой комнате (0..1). */
  readonly lightResponseMinBrightness: number;
  /** Максимальная яркость отклика (1 — без пересвета). */
  readonly lightResponseMaxBrightness: number;
}

export const CHARACTER_VISUAL_CONFIG: CharacterVisualConfig = Object.freeze({
  walkSpeedThreshold: 0.15,
  idleSpeedThreshold: 0.08,
  idleExitDelayMs: 70,
  minWalkRate: 0.55,
  maxWalkRate: 1.15,
  turnSpeedDegPerSec: 720,
  maxShadowSprites: 2,
  shadowMaxAlpha: 0.35,
  shadowMaxSkewRadians: 0.22,
  shadowStretch: 0.55,
  shadowBaseScale: 0.45,
  shadowOffsetCells: 0.35,
  defaultLightRadiusCells: 4.5,
  defaultLightColor: [0.95, 0.9, 0.8] as const,
  defaultLightIntensity: 1.5,
  lightResponseGain: 1.0,
  lightResponseSaturation: 0.6,
  lightResponseMinBrightness: 0.35,
  lightResponseMaxBrightness: 1.0,
});
