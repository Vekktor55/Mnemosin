/**
 * Сценическое освещение: общий расчёт вклада ламп и отклик персонажа.
 *
 * Модуль чистый (без PixiJS): формулы тестируются обычным unit-тестом.
 *
 * Почему отклик персонажа считается так, а не шейдером по нормалям: атласы
 * `hero-normal-sheet.png` / `hero-ao-sheet.png` описывают старую сетку кадров
 * (34×102), а спрайт-лист теперь 128×128 на 8 направлений — покадровый
 * сэмплинг UV давал бы мусор. Поэтому нормали отключены с явным предупреждением,
 * а персонаж получает плавный цветовой/яркостный отклик от ламп своей комнаты.
 */
import type { CharacterVisualConfig } from '../character/character-config.js';
import { roomAtCell, type ShadowLight, type ShadowRoom } from '../character/character-shadow.js';

/** Мерцание лампы (аварийный свет, неисправные светильники). */
export interface FlickerDefinition {
  readonly speed: number;
  /** Глубина просадки яркости (0..1). */
  readonly amount: number;
  readonly seed?: number | undefined;
}

/** Источник света с интенсивностью — общий тип для сцены и манифеста. */
export interface LightIntensitySource {
  readonly intensity: number;
  readonly flicker?: FlickerDefinition | undefined;
}

/**
 * Интенсивность лампы в момент `timeSec` (с учётом мерцания).
 *
 * Формула мерцания единая для пола и персонажа — иначе аварийная лампа
 * мерцала бы на полу, но не на фигуре.
 */
export function effectiveLightIntensity(light: LightIntensitySource, timeSec: number): number {
  let intensity = light.intensity;
  if (light.flicker !== undefined && light.flicker.amount > 0) {
    const seed = light.flicker.seed ?? 0;
    const t = timeSec * light.flicker.speed + seed;
    const wave = 0.5 + 0.3 * Math.sin(t * 2.1) + 0.2 * Math.sin(t * 7.3 + 1.7) * Math.cos(t * 13.1);
    intensity *= 1 - light.flicker.amount * (1 - wave);
  }
  return Math.max(0, intensity);
}

/** Является ли источник света динамическим (меняет яркость во времени). */
export function isDynamicLight(light: Pick<LightIntensitySource, 'flicker'>): boolean {
  return light.flicker !== undefined && light.flicker.amount > 0 && light.flicker.speed !== 0;
}

/**
 * Делит источники света на статические (запекаемые в кэш фона) и динамические
 * (мерцающие, пересчитываемые в каждом кадре).
 */
export function partitionSceneLights<T extends Pick<LightIntensitySource, 'flicker'>>(
  lights: readonly T[],
): { readonly staticLights: readonly T[]; readonly dynamicLights: readonly T[] } {
  const staticLights: T[] = [];
  const dynamicLights: T[] = [];
  for (const light of lights) {
    if (isDynamicLight(light)) {
      dynamicLights.push(light);
    } else {
      staticLights.push(light);
    }
  }
  return { staticLights, dynamicLights };
}

/** Отклик персонажа на освещение комнаты. */
export interface CharacterLightResponse {
  /** Множитель цвета персонажа (RGB 0..1). */
  readonly color: readonly [number, number, number];
  /** Итоговая яркость отклика (0..1). */
  readonly brightness: number;
}

/** Предрасчитанный индекс комнат и ламп по `roomId` для O(1)-выборки на кадр. */
export interface RoomLightIndex {
  readonly lightsByRoom: ReadonlyMap<string, readonly ShadowLight[]>;
  readonly dynamicRooms: ReadonlySet<string>;
  readonly roomIdByCell: ReadonlyMap<string, string>;
}

export function roomCellKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

export function buildRoomLightIndex(rooms: readonly ShadowRoom[], lights: readonly ShadowLight[]): RoomLightIndex {
  const roomIdByCell = new Map<string, string>();
  for (const room of rooms) {
    for (const cell of room.cells) {
      roomIdByCell.set(roomCellKey(cell.gx, cell.gy), room.roomId);
    }
  }
  const lightsByRoom = new Map<string, ShadowLight[]>();
  const dynamicRooms = new Set<string>();
  for (const light of lights) {
    if (light.roomId === null) continue;
    let bucket = lightsByRoom.get(light.roomId);
    if (bucket === undefined) {
      bucket = [];
      lightsByRoom.set(light.roomId, bucket);
    }
    bucket.push(light);
    if (isDynamicLight(light)) {
      dynamicRooms.add(light.roomId);
    }
  }
  return { lightsByRoom, dynamicRooms, roomIdByCell };
}

export interface CharacterLightResponseInput {
  readonly player: { readonly x: number; readonly y: number };
  readonly lights: readonly ShadowLight[];
  readonly rooms: readonly ShadowRoom[];
  /** Опциональный предрасчитанный индекс ламп и клеток по комнатам. */
  readonly roomLightIndex?: RoomLightIndex;
  /** Рассеянный свет сцены (RGB 0..1). */
  readonly ambient: readonly [number, number, number];
  readonly config: CharacterVisualConfig;
  /** Время сцены в секундах — нужно мерцающим лампам. */
  readonly timeSec: number;
}

/**
 * Отклик персонажа на свет своей комнаты.
 *
 * Вклад дают только лампы той же комнаты (свет соседней комнаты не должен
 * «протекать» через стены). Затухание — квадрат расстояния, как в шейдере
 * пола, поэтому персонаж темнеет тем же темпом, что и освещённый участок.
 */
export function computeCharacterLightResponse(input: CharacterLightResponseInput): CharacterLightResponse {
  const { player, lights, rooms, roomLightIndex, ambient, config, timeSec } = input;
  const accumulated: [number, number, number] = [ambient[0], ambient[1], ambient[2]];

  const gx = Math.floor(player.x);
  const gy = Math.floor(player.y);
  const roomId =
    roomLightIndex !== undefined
      ? roomLightIndex.roomIdByCell.get(roomCellKey(gx, gy))
      : roomAtCell(rooms, gx, gy)?.roomId;
  if (roomId !== undefined) {
    const roomLights = roomLightIndex !== undefined ? (roomLightIndex.lightsByRoom.get(roomId) ?? []) : lights;
    for (const light of roomLights) {
      if (roomLightIndex === undefined && light.roomId !== roomId) continue;
      const distance = Math.hypot(player.x - light.x, player.y - light.y);
      if (distance >= light.radius) continue;
      const intensity = effectiveLightIntensity(
        { intensity: light.intensity ?? config.defaultLightIntensity, flicker: light.flicker },
        timeSec,
      );
      if (intensity <= 0) continue;
      const falloff = 1 - distance / light.radius;
      const attenuation = falloff * falloff;
      const color = light.color ?? config.defaultLightColor;
      accumulated[0] += color[0] * intensity * attenuation;
      accumulated[1] += color[1] * intensity * attenuation;
      accumulated[2] += color[2] * intensity * attenuation;
    }
  }

  const peak = Math.max(accumulated[0], accumulated[1], accumulated[2]);
  const brightness = clamp(
    peak * config.lightResponseGain,
    config.lightResponseMinBrightness,
    config.lightResponseMaxBrightness,
  );
  if (peak <= 0) {
    const flat = brightness;
    return { color: [flat, flat, flat], brightness };
  }

  // Оттенок берём от вклада ламп, но подмешиваем к нейтральному белому:
  // иначе персонаж в тёмной комнате уходил бы в чистый синий ambient.
  const saturation = config.lightResponseSaturation;
  const color: [number, number, number] = [0, 0, 0];
  for (let index = 0; index < 3; index += 1) {
    const channel = accumulated[index] ?? 0;
    const hue = channel / peak;
    color[index] = (1 + (hue - 1) * saturation) * brightness;
  }
  return { color, brightness };
}

/**
 * Умножает базовый tint спрайта на отклик освещения.
 * Базовый tint различает «свой» (белый) и «чужой» (розовый) персонаж.
 */
export function tintWithLight(baseTint: number, color: readonly [number, number, number]): number {
  const red = clampByte(Math.round(((baseTint >> 16) & 0xff) * color[0]));
  const green = clampByte(Math.round(((baseTint >> 8) & 0xff) * color[1]));
  const blue = clampByte(Math.round((baseTint & 0xff) * color[2]));
  return (red << 16) | (green << 8) | blue;
}

/** Прямоугольник в логических экранных единицах (как `renderer.screen`). */
export interface ScreenRect {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

/** Метрики проекции, нужные для пересчёта радиуса лампы в пиксели экрана. */
export interface LightProjectionMetrics {
  readonly tileWidth: number;
  readonly tileDepth: number;
  readonly elevationStep: number;
  readonly scaleX: number;
  readonly scaleY: number;
}

export interface LightVisibilityInput {
  /** Радиус пятна света в клетках и высота источника над полом (клетки). */
  readonly light: { readonly radius: number; readonly z: number };
  /** Экранная позиция лампы (та же, что уходит в uniform `uLightPosRad`). */
  readonly screenX: number;
  readonly screenY: number;
  readonly viewport: ScreenRect;
  readonly projection: LightProjectionMetrics;
}

/**
 * Видна ли лампа в текущем кадре камеры.
 *
 * Отсечение делается на CPU: в шейдер уходят только лампы, чьё пятно хотя бы
 * частично попадает в экран. На типичном кадре 1-го этажа это 4–6 ламп вместо
 * 18, то есть в 3–4× меньше итераций фрагментного шейдера на каждый пиксель.
 */
export function isLightVisibleInViewport(input: LightVisibilityInput): boolean {
  const { light, viewport, projection } = input;
  const rx = light.radius * projection.tileWidth * projection.scaleX;
  // Высота лампы над полом поднимает её пятно вверх по экрану — запас по Y.
  const ry =
    light.radius * projection.tileDepth * projection.scaleY + light.z * projection.elevationStep * projection.scaleY;
  if (rx <= 0 && ry <= 0) return false;
  if (input.screenX + rx < viewport.x) return false;
  if (input.screenX - rx > viewport.x + viewport.width) return false;
  if (input.screenY + ry < viewport.y) return false;
  if (input.screenY - ry > viewport.y + viewport.height) return false;
  return true;
}

export interface LocalRectInput {
  readonly screen: ScreenRect;
  /** Позиция контейнера в экранных (stage) координатах. */
  readonly origin: { readonly x: number; readonly y: number };
  /** Масштаб контейнера; может быть отрицательным (зеркальная комната P03). */
  readonly scale: { readonly x: number; readonly y: number };
}

/**
 * Переводит видимую область экрана в локальные координаты спрайта.
 *
 * `filterArea` в PixiJS задаётся именно в локальных координатах фильтруемого
 * контейнера и потом переносится его мировым трансформом. Поэтому «экран целиком»
 * — это не `renderer.screen` как есть, а его образ в системе координат спрайта.
 */
export function screenRectToLocal(input: LocalRectInput): ScreenRect {
  const { screen, origin, scale } = input;
  const scaleX = scale.x === 0 ? 1 : scale.x;
  const scaleY = scale.y === 0 ? 1 : scale.y;
  const x0 = (screen.x - origin.x) / scaleX;
  const x1 = (screen.x + screen.width - origin.x) / scaleX;
  const y0 = (screen.y - origin.y) / scaleY;
  const y1 = (screen.y + screen.height - origin.y) / scaleY;
  return {
    x: Math.min(x0, x1),
    y: Math.min(y0, y1),
    width: Math.abs(x1 - x0),
    height: Math.abs(y1 - y0),
  };
}

function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

function clampByte(value: number): number {
  return Math.min(255, Math.max(0, value));
}
