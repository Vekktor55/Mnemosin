/**
 * Машина состояний персонажа (idle/walk × 4 или 8 направлений).
 *
 * Модуль чистый: ни PixiJS, ни сети — только данные спрайт-листа и фактический
 * вектор перемещения после коллизий. Поэтому состояние автомата тестируется
 * обычным unit-тестом.
 *
 * Инварианты:
 *  - при остановке и в idle сохраняется текущий `facingAngle`;
 *  - поворот идёт по кратчайшей дуге со скоростью из конфига, поэтому разворот
 *    проходит промежуточные направления, не сбрасывая фазу шага;
 *  - переход idle → walk по порогу `walkSpeedThreshold`, обратно — по нижнему
 *    порогу `idleSpeedThreshold` и с задержкой `idleExitDelayMs`;
 *  - если клипа `walk_<dir>` нет, проигрывается `idle_<dir>` (graceful fallback).
 */
import type { CharacterVisualConfig } from './character-config.js';

export const CHARACTER_DIRECTIONS_4 = ['down', 'right', 'up', 'left'] as const;
export const CHARACTER_DIRECTIONS_8 = [
  'down',
  'down_right',
  'right',
  'up_right',
  'up',
  'up_left',
  'left',
  'down_left',
] as const;

export type CharacterDirection = (typeof CHARACTER_DIRECTIONS_8)[number];
export type CharacterState = 'idle' | 'walk';

export interface CharacterFrameAnchor {
  readonly x: number;
  readonly y: number;
}

export interface CharacterClipDefinition {
  /** Номер строки в сетке спрайт-листа. */
  readonly row: number;
  /** Количество кадров в клипе. */
  readonly frames: number;
  /** Частота кадров клипа. */
  readonly fps: number;
  /** Зацикливать ли клип. */
  readonly loop: boolean;
  /** Точка контакта ног для каждого кадра (может быть пустым). */
  readonly frameAnchors: readonly CharacterFrameAnchor[];
}

export interface CharacterSheetDefinition {
  readonly frameWidth: number;
  readonly frameHeight: number;
  readonly animations: Readonly<Record<string, CharacterClipDefinition>>;
  /** Фолбэк-якорь, если у кадра нет собственного. */
  readonly originAnchor: CharacterFrameAnchor;
  /** Порядок направлений по часовой стрелке; без поля используется старый 4-way лист. */
  readonly directions?: readonly CharacterDirection[];
}

export interface CharacterAnimatorConfig {
  readonly walkSpeedThreshold: number;
  readonly idleSpeedThreshold: number;
  readonly idleExitDelayMs: number;
  readonly minWalkRate: number;
  readonly maxWalkRate: number;
  /** Референсная скорость для масштабирования темпа walk-клипа. */
  readonly maxSpeedCellsPerSecond: number;
  /** Скорость плавного поворота к целевому направлению движения, градусов/с. */
  readonly turnSpeedDegPerSec: number;
}

export interface CharacterAnimationFrame {
  /** Ключ клипа в манифесте листа (может быть fallback idle вместо walk). */
  readonly clipKey: string;
  /** Индекс кадра внутри клипа. */
  readonly frameIndex: number;
  /** Точка контакта ног текущего кадра. */
  readonly anchor: CharacterFrameAnchor;
  readonly direction: CharacterDirection;
  readonly state: CharacterState;
  /** Плавный угол: down=0, right=π/2, up=π, left=3π/2. */
  readonly facingAngle: number;
  /** Фактический темп проигрывания (1 = как задано в манифесте). */
  readonly rate: number;
}

const DIRECTION_EPSILON = 1e-6;
const FULL_TURN_RADIANS = Math.PI * 2;
const DEGREES_PER_RADIAN = 180 / Math.PI;

export function characterAnimatorConfig(
  visual: CharacterVisualConfig,
  maxSpeedCellsPerSecond: number,
): CharacterAnimatorConfig {
  return {
    walkSpeedThreshold: visual.walkSpeedThreshold,
    idleSpeedThreshold: visual.idleSpeedThreshold,
    idleExitDelayMs: visual.idleExitDelayMs,
    minWalkRate: visual.minWalkRate,
    maxWalkRate: visual.maxWalkRate,
    maxSpeedCellsPerSecond,
    turnSpeedDegPerSec: visual.turnSpeedDegPerSec,
  };
}

function clamp(value: number, min: number, max: number): number {
  if (value < min) return min;
  if (value > max) return max;
  return value;
}

function normalizeAngle(angle: number): number {
  const wrapped = angle % FULL_TURN_RADIANS;
  return wrapped < 0 ? wrapped + FULL_TURN_RADIANS : wrapped;
}

/** Кратчайшая signed-дуга от current к target; ровно 180° идёт через +π. */
function shortestAngleDelta(current: number, target: number): number {
  let delta = normalizeAngle(target) - normalizeAngle(current);
  if (delta > Math.PI) delta -= FULL_TURN_RADIANS;
  if (delta < -Math.PI) delta += FULL_TURN_RADIANS;
  return delta;
}

/** Мировые оси: +X=right, +Y=down; atan2(vx,vy) даёт down=0 и right=π/2. */
function velocityAngle(velocity: { readonly x: number; readonly y: number }): number {
  return normalizeAngle(Math.atan2(velocity.x, velocity.y));
}

function quantizeDirection(facingAngle: number, directions: readonly CharacterDirection[]): CharacterDirection {
  const sector = FULL_TURN_RADIANS / directions.length;
  const index = Math.floor(normalizeAngle(facingAngle) / sector + 0.5) % directions.length;
  return directions[index] ?? 'down';
}

export class CharacterAnimator {
  private readonly sheet: CharacterSheetDefinition;
  private readonly config: CharacterAnimatorConfig;
  private readonly directions: readonly CharacterDirection[];
  private direction: CharacterDirection = 'down';
  private facingAngle = 0;
  private state: CharacterState = 'idle';
  private phaseSeconds = 0;
  private idleDelayMs = 0;

  constructor(sheet: CharacterSheetDefinition, config: CharacterAnimatorConfig) {
    this.sheet = sheet;
    this.config = config;
    // Старые манифесты без directions и явные 4-way листы квантуются по 90°.
    this.directions =
      sheet.directions?.length === CHARACTER_DIRECTIONS_8.length ? CHARACTER_DIRECTIONS_8 : CHARACTER_DIRECTIONS_4;
  }

  get currentDirection(): CharacterDirection {
    return this.direction;
  }

  get currentState(): CharacterState {
    return this.state;
  }

  get currentFacingAngle(): number {
    return this.facingAngle;
  }

  /** Сброс автомата (например, при реконнекте или смене этажа). */
  reset(): void {
    this.direction = 'down';
    this.facingAngle = 0;
    this.state = 'idle';
    this.phaseSeconds = 0;
    this.idleDelayMs = 0;
  }

  update(deltaMs: number, velocity: { readonly x: number; readonly y: number }): CharacterAnimationFrame {
    const delta = Math.max(0, deltaMs);
    const speed = Math.hypot(velocity.x, velocity.y);
    this.updateState(delta, speed);
    if (this.state === 'walk' && speed > DIRECTION_EPSILON) {
      this.rotateFacing(delta, velocity);
    }
    this.direction = quantizeDirection(this.facingAngle, this.directions);

    const rate =
      this.state === 'walk'
        ? clamp(speed / this.config.maxSpeedCellsPerSecond, this.config.minWalkRate, this.config.maxWalkRate)
        : 1;
    this.phaseSeconds += (delta / 1000) * rate;

    const clipKey = this.resolveClipKey(this.direction, this.state);
    const clip = this.sheet.animations[clipKey];
    if (clip === undefined) throw new Error(`CharacterAnimator: клип «${clipKey}» отсутствует в спрайт-листе`);
    const frames = Math.max(1, clip.frames);
    const rawIndex = Math.floor(this.phaseSeconds * clip.fps);
    const frameIndex = clip.loop ? rawIndex % frames : Math.min(frames - 1, rawIndex);
    const anchor = clip.frameAnchors[frameIndex] ?? this.sheet.originAnchor;
    return {
      clipKey,
      frameIndex,
      anchor,
      direction: this.direction,
      state: this.state,
      facingAngle: this.facingAngle,
      rate,
    };
  }

  private rotateFacing(deltaMs: number, velocity: { readonly x: number; readonly y: number }): void {
    const target = velocityAngle(velocity);
    const difference = shortestAngleDelta(this.facingAngle, target);
    const maxStep = (this.config.turnSpeedDegPerSec / DEGREES_PER_RADIAN) * (deltaMs / 1000);
    this.facingAngle = normalizeAngle(this.facingAngle + clamp(difference, -maxStep, maxStep));
  }

  private updateState(deltaMs: number, speed: number): void {
    if (this.state === 'idle') {
      if (speed > this.config.walkSpeedThreshold) {
        this.state = 'walk';
        this.phaseSeconds = 0;
        this.idleDelayMs = 0;
      }
      return;
    }
    if (speed >= this.config.idleSpeedThreshold) {
      this.idleDelayMs = 0;
      return;
    }
    this.idleDelayMs += deltaMs;
    if (this.idleDelayMs >= this.config.idleExitDelayMs) {
      this.state = 'idle';
      this.phaseSeconds = 0;
      this.idleDelayMs = 0;
    }
  }

  /** `walk_<dir>` → `idle_<dir>` → первый доступный клип: анимация не падает. */
  private resolveClipKey(direction: CharacterDirection, state: CharacterState): string {
    const walkKey = `walk_${direction}`;
    const idleKey = `idle_${direction}`;
    if (state === 'walk' && this.sheet.animations[walkKey] !== undefined) return walkKey;
    if (this.sheet.animations[idleKey] !== undefined) return idleKey;
    if (this.sheet.animations[walkKey] !== undefined) return walkKey;
    const first = Object.keys(this.sheet.animations)[0];
    if (first === undefined) throw new Error('CharacterAnimator: спрайт-лист не содержит ни одного клипа');
    return first;
  }
}
