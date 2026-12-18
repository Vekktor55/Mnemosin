/**
 * Конфигурация и пресеты Hi-Bit атмосферного стиля рендера.
 *
 * Чистый модуль (без PixiJS): хранит палитры hue-shift, параметры Bayer 4×4
 * дизеринга, высотной и объёмной дымки (тумана помещений), виньетки, световых
 * конусов, bloom-ореолов и взвешенной в воздухе пыли, а также согласует
 * цветовой отклик персонажей и южных стен с шейдером.
 */
import type { ShadowLight } from '../character/character-shadow.js';
import { effectiveLightIntensity } from '../lighting/scene-lighting.js';

export type RgbTuple = readonly [number, number, number];

export type RenderStylePresetId = 'atmospheric' | 'emerald-glade' | 'amber-dusk' | 'blackout';

export interface RenderStyleConfig {
  readonly id: RenderStylePresetId | 'classic';
  readonly label: string;
  /** Привязка камеры и спрайтов к целым пикселям (без субпиксельного мыла). */
  readonly pixelSnap: boolean;
  /** Холодный оттенок теней и низкого AO (RGB 0..1). */
  readonly shadowTint: RgbTuple;
  /** Сила увода теней в shadowTint (0..1). */
  readonly shadowShiftStrength: number;
  /** Тёплый оттеночный сдвиг освещённых зон и бликов (RGB множитель). */
  readonly highlightTint: RgbTuple;
  /** Сила оттеночного сдвига ярких зон (0..1). */
  readonly highlightShiftStrength: number;
  /** Сила упорядоченного дизеринга Bayer 4×4 (0..1). */
  readonly ditherStrength: number;
  /** Количество ступеней мягкого квантования света (0 = выкл). */
  readonly quantizeSteps: number;
  /** Доля смешивания квантованного света с гладким (0..1). */
  readonly quantizeBlend: number;
  /** Цвет атмосферной дымки у пола / в глубине (по каналу Height Z). */
  readonly heightHazeColor: RgbTuple;
  /** Сила высотной дымки (0..1). */
  readonly heightHazeStrength: number;
  /** Подчёркивание верхних кромок стен (Height Z → 1.0). */
  readonly topEdgeLift: number;
  /** Тоновый контраст (1.0 = нейтральный). */
  readonly contrast: number;
  /** Цвет тёмной рамки переднего плана (виньетка по краям экрана). */
  readonly vignetteColor: RgbTuple;
  /** Интенсивность виньетки (0..1). */
  readonly vignetteStrength: number;
  /** Объёмные световые лучи / рассеивание в воздухе от активных ламп. */
  readonly godRaysEnabled: boolean;
  readonly godRaysStrength: number;
  /** Наклон лучей в радианах. */
  readonly godRaysAngleRad: number;
  /** Объёмная дрейфующая дымка / туман помещений (чувство воздуха и объёма). */
  readonly fogEnabled: boolean;
  readonly fogDensity: number;
  readonly fogHazeTint: RgbTuple;
  /** Селективные световые ореолы (bloom/halo) вокруг ярких ламп. */
  readonly bloomEnabled: boolean;
  readonly bloomStrength: number;
  /** Порог эффективной интенсивности лампы для усиленного bloom-ореола. */
  readonly bloomThreshold: number;
  /** Взвешенная в воздухе пыль (тонкие пылинки в освещённом объёме, без светлячков). */
  readonly particlesEnabled: boolean;
  readonly particleDensity: number;
  readonly particleDustTint: RgbTuple;
  /** Цвет силуэтных теней персонажей (hex RGB). */
  readonly characterShadowColor: number;
  /** Минимальная яркость южных стен в тёмных комнатах (0..1). */
  readonly wallMinBrightness: number;
}

export const RENDER_STYLE_PRESET_ORDER: readonly RenderStylePresetId[] = Object.freeze([
  'atmospheric',
  'emerald-glade',
  'amber-dusk',
  'blackout',
]);

export const RENDER_STYLE_PRESETS: Readonly<Record<RenderStylePresetId, RenderStyleConfig>> = Object.freeze({
  // Базовый пресет 1-го этажа: светлый сохранённый этаж приёмки с лёгкой дымкой и мягкими тенями
  atmospheric: Object.freeze({
    id: 'atmospheric',
    label: 'Hi-Bit Reception (Preserved)',
    pixelSnap: true,
    shadowTint: [0.14, 0.21, 0.31] as const,
    shadowShiftStrength: 0.34,
    highlightTint: [1.06, 1.0, 0.88] as const,
    highlightShiftStrength: 0.24,
    ditherStrength: 0.36,
    quantizeSteps: 14,
    quantizeBlend: 0.4,
    heightHazeColor: [0.22, 0.28, 0.38] as const,
    heightHazeStrength: 0.16,
    topEdgeLift: 0.15,
    contrast: 1.03,
    vignetteColor: [0.05, 0.08, 0.14] as const,
    vignetteStrength: 0.26,
    godRaysEnabled: true,
    godRaysStrength: 0.18,
    godRaysAngleRad: 0.1,
    fogEnabled: true,
    fogDensity: 0.26,
    fogHazeTint: [0.68, 0.78, 0.88] as const,
    bloomEnabled: true,
    bloomStrength: 0.28,
    bloomThreshold: 0.85,
    particlesEnabled: true,
    particleDensity: 0.65,
    particleDustTint: [0.88, 0.93, 0.98] as const,
    characterShadowColor: 0x132032,
    wallMinBrightness: 0.34,
  }),
  'emerald-glade': Object.freeze({
    id: 'emerald-glade',
    label: 'Hi-Bit Emerald Mist',
    pixelSnap: true,
    shadowTint: [0.06, 0.18, 0.17] as const,
    shadowShiftStrength: 0.48,
    highlightTint: [1.08, 1.03, 0.8] as const,
    highlightShiftStrength: 0.32,
    ditherStrength: 0.44,
    quantizeSteps: 12,
    quantizeBlend: 0.48,
    heightHazeColor: [0.1, 0.22, 0.21] as const,
    heightHazeStrength: 0.22,
    topEdgeLift: 0.15,
    contrast: 1.05,
    vignetteColor: [0.03, 0.08, 0.07] as const,
    vignetteStrength: 0.36,
    godRaysEnabled: true,
    godRaysStrength: 0.24,
    godRaysAngleRad: 0.14,
    fogEnabled: true,
    fogDensity: 0.36,
    fogHazeTint: [0.58, 0.82, 0.74] as const,
    bloomEnabled: true,
    bloomStrength: 0.28,
    bloomThreshold: 0.8,
    particlesEnabled: true,
    particleDensity: 0.75,
    particleDustTint: [0.88, 0.96, 0.88] as const,
    characterShadowColor: 0x0b1d19,
    wallMinBrightness: 0.28,
  }),
  'amber-dusk': Object.freeze({
    id: 'amber-dusk',
    label: 'Hi-Bit Amber Haze',
    pixelSnap: true,
    shadowTint: [0.13, 0.12, 0.26] as const,
    shadowShiftStrength: 0.44,
    highlightTint: [1.1, 0.9, 0.68] as const,
    highlightShiftStrength: 0.34,
    ditherStrength: 0.42,
    quantizeSteps: 12,
    quantizeBlend: 0.46,
    heightHazeColor: [0.18, 0.17, 0.28] as const,
    heightHazeStrength: 0.2,
    topEdgeLift: 0.13,
    contrast: 1.04,
    vignetteColor: [0.06, 0.05, 0.12] as const,
    vignetteStrength: 0.34,
    godRaysEnabled: true,
    godRaysStrength: 0.22,
    godRaysAngleRad: 0.12,
    fogEnabled: true,
    fogDensity: 0.32,
    fogHazeTint: [0.84, 0.76, 0.68] as const,
    bloomEnabled: true,
    bloomStrength: 0.34,
    bloomThreshold: 0.75,
    particlesEnabled: true,
    particleDensity: 0.7,
    particleDustTint: [0.95, 0.9, 0.82] as const,
    characterShadowColor: 0x151228,
    wallMinBrightness: 0.3,
  }),
  blackout: Object.freeze({
    id: 'blackout',
    label: 'Hi-Bit Emergency Blackout',
    pixelSnap: true,
    shadowTint: [0.04, 0.08, 0.18] as const,
    shadowShiftStrength: 0.68,
    highlightTint: [1.1, 0.84, 0.72] as const,
    highlightShiftStrength: 0.28,
    ditherStrength: 0.5,
    quantizeSteps: 10,
    quantizeBlend: 0.5,
    heightHazeColor: [0.05, 0.08, 0.16] as const,
    heightHazeStrength: 0.26,
    topEdgeLift: 0.1,
    contrast: 1.08,
    vignetteColor: [0.02, 0.03, 0.08] as const,
    vignetteStrength: 0.54,
    godRaysEnabled: true,
    godRaysStrength: 0.24,
    godRaysAngleRad: 0.12,
    fogEnabled: true,
    fogDensity: 0.4,
    fogHazeTint: [0.46, 0.56, 0.74] as const,
    bloomEnabled: true,
    bloomStrength: 0.42,
    bloomThreshold: 0.55,
    particlesEnabled: true,
    particleDensity: 0.55,
    particleDustTint: [0.74, 0.82, 0.94] as const,
    characterShadowColor: 0x060b16,
    wallMinBrightness: 0.12,
  }),
});

/** Нейтральный базовый конфиг для A/B-сравнения (клавиша K). */
export const CLASSIC_STYLE_CONFIG: RenderStyleConfig = Object.freeze({
  id: 'classic',
  label: 'Classic Baseline',
  pixelSnap: false,
  shadowTint: [0.0, 0.0, 0.0] as const,
  shadowShiftStrength: 0.0,
  highlightTint: [1.0, 1.0, 1.0] as const,
  highlightShiftStrength: 0.0,
  ditherStrength: 0.0,
  quantizeSteps: 0,
  quantizeBlend: 0.0,
  heightHazeColor: [0.0, 0.0, 0.0] as const,
  heightHazeStrength: 0.0,
  topEdgeLift: 0.0,
  contrast: 1.0,
  vignetteColor: [0.0, 0.0, 0.0] as const,
  vignetteStrength: 0.0,
  godRaysEnabled: false,
  godRaysStrength: 0.0,
  godRaysAngleRad: 0.0,
  fogEnabled: false,
  fogDensity: 0.0,
  fogHazeTint: [0.0, 0.0, 0.0] as const,
  bloomEnabled: false,
  bloomStrength: 0.0,
  bloomThreshold: 1.0,
  particlesEnabled: false,
  particleDensity: 0.0,
  particleDustTint: [1.0, 1.0, 1.0] as const,
  characterShadowColor: 0x000000,
  wallMinBrightness: 1.0,
});

export function nextStylePreset(current: RenderStylePresetId): RenderStylePresetId {
  const index = RENDER_STYLE_PRESET_ORDER.indexOf(current);
  const next = (index + 1) % RENDER_STYLE_PRESET_ORDER.length;
  return RENDER_STYLE_PRESET_ORDER[next] ?? 'atmospheric';
}

export function rgbTupleToHex(rgb: RgbTuple): number {
  const r = clampByte(Math.round(rgb[0] * 255));
  const g = clampByte(Math.round(rgb[1] * 255));
  const b = clampByte(Math.round(rgb[2] * 255));
  return (r << 16) | (g << 8) | b;
}

/**
 * Применяет hue-shift стиля к цветовому отклику персонажа (fallback `tintWithLight`),
 * чтобы герой в тёмных и освещённых зонах подчинялся той же палитре, что и пол.
 */
export function stylizeCharacterTint(
  baseTint: number,
  responseColor: RgbTuple,
  style: RenderStyleConfig,
): number {
  let r = responseColor[0];
  let g = responseColor[1];
  let b = responseColor[2];

  if (style.shadowShiftStrength > 0 || style.highlightShiftStrength > 0) {
    const luma = r * 0.299 + g * 0.587 + b * 0.114;
    const shadowWeight = clamp01(1 - smoothstep(0.18, 0.68, luma)) * style.shadowShiftStrength;
    const hiWeight = smoothstep(0.48, 0.98, luma) * style.highlightShiftStrength;

    const shadowScale = 0.6 + luma * 0.8;
    r = lerp(r, r * 0.76 + style.shadowTint[0] * shadowScale, shadowWeight);
    g = lerp(g, g * 0.76 + style.shadowTint[1] * shadowScale, shadowWeight);
    b = lerp(b, b * 0.76 + style.shadowTint[2] * shadowScale, shadowWeight);

    r = lerp(r, r * style.highlightTint[0], hiWeight);
    g = lerp(g, g * style.highlightTint[1], hiWeight);
    b = lerp(b, b * style.highlightTint[2], hiWeight);
  }

  const baseR = (baseTint >> 16) & 0xff;
  const baseG = (baseTint >> 8) & 0xff;
  const baseB = baseTint & 0xff;
  const outR = clampByte(Math.round(baseR * clamp01(r)));
  const outG = clampByte(Math.round(baseG * clamp01(g)));
  const outB = clampByte(Math.round(baseB * clamp01(b)));
  return (outR << 16) | (outG << 8) | outB;
}

/**
 * Вычисляет согласованный tint для южной стены (`occlusionWall`) по лампам её
 * комнаты, ambient, режиму blackout и активному стилю. Ноль аллокаций на кадр.
 */
export function computeOcclusionWallTint(
  roomId: string,
  lights: readonly ShadowLight[],
  ambient: RgbTuple,
  blackoutMode: boolean,
  lightEnabled: boolean,
  style: RenderStyleConfig,
  timeSec: number,
): number {
  if (!lightEnabled) return 0xffffff;
  if (style.id === 'classic') return 0xffffff;

  const ambMul = blackoutMode ? 0.3 : 0.9;
  let r = ambient[0] * ambMul;
  let g = ambient[1] * ambMul;
  let b = ambient[2] * ambMul;

  let roomLightCount = 0;
  for (let i = 0; i < lights.length; i += 1) {
    const light = lights[i];
    if (light === undefined || light.roomId !== roomId) continue;
    if (blackoutMode && light.lightId === 'ceiling-main') continue;
    const baseIntensity = light.intensity ?? 1.5;
    const intensity = effectiveLightIntensity({ intensity: baseIntensity, flicker: light.flicker }, timeSec);
    if (intensity <= 0.0001) continue;
    const color = light.color ?? DEFAULT_WALL_LIGHT_COLOR;
    const weight = intensity * 0.24;
    r += color[0] * weight;
    g += color[1] * weight;
    b += color[2] * weight;
    roomLightCount += 1;
  }

  r = compressChannel(r);
  g = compressChannel(g);
  b = compressChannel(b);

  const luma = r * 0.299 + g * 0.587 + b * 0.114;
  const minBright = roomLightCount > 0 ? style.wallMinBrightness + 0.06 : style.wallMinBrightness;
  if (luma < minBright && luma > 0.0001) {
    const lift = minBright / luma;
    r *= lift;
    g *= lift;
    b *= lift;
  } else if (luma <= 0.0001) {
    r = minBright;
    g = minBright;
    b = minBright;
  }

  const postLuma = r * 0.299 + g * 0.587 + b * 0.114;
  const shadowWeight = clamp01(1 - smoothstep(0.14, 0.68, postLuma)) * style.shadowShiftStrength;
  const hiWeight = smoothstep(0.48, 0.96, postLuma) * style.highlightShiftStrength;

  r = lerp(r, r * 0.74 + style.shadowTint[0] * (0.4 + postLuma * 0.55), shadowWeight);
  g = lerp(g, g * 0.74 + style.shadowTint[1] * (0.4 + postLuma * 0.55), shadowWeight);
  b = lerp(b, b * 0.74 + style.shadowTint[2] * (0.4 + postLuma * 0.55), shadowWeight);

  r = lerp(r, r * style.highlightTint[0], hiWeight);
  g = lerp(g, g * style.highlightTint[1], hiWeight);
  b = lerp(b, b * style.highlightTint[2], hiWeight);

  const outR = clampByte(Math.round(clamp01(r) * 255));
  const outG = clampByte(Math.round(clamp01(g) * 255));
  const outB = clampByte(Math.round(clamp01(b) * 255));
  return (outR << 16) | (outG << 8) | outB;
}

const DEFAULT_WALL_LIGHT_COLOR: RgbTuple = Object.freeze([0.95, 0.9, 0.8]);

function compressChannel(v: number): number {
  return v / (1 + Math.max(v - 0.85, 0) * 0.65);
}

function clamp01(v: number): number {
  return v < 0 ? 0 : v > 1 ? 1 : v;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : v;
}

function lerp(a: number, b: number, t: number): number {
  return a + (b - a) * t;
}

function smoothstep(edge0: number, edge1: number, x: number): number {
  const t = clamp01((x - edge0) / (edge1 - edge0));
  return t * t * (3 - 2 * t);
}
