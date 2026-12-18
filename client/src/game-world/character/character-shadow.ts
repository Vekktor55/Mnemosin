/**
 * Динамическая тень силуэта от источников света.
 *
 * Тень — тот же кадр персонажа, покрашенный в чёрный (`tint = 0x000000`) и
 * подложенный под ноги. Форма (наклон `skew.x`, высота по `scale.y`, смещение)
 * зависит от вектора «игрок − лампа»; прозрачность плавно гаснет к нулю на
 * границе радиуса лампы.
 *
 * Свет берётся только из комнаты игрока: лампа соседней комнаты не должна
 * «просвечивать» сквозь стены. Если в манифесте этажа нет `lights`, для каждой
 * комнаты автоматически ставится один потолочный источник в геометрическом
 * центре её клеток.
 *
 * Модуль чистый (без PixiJS): расчёт тени тестируется обычным unit-тестом.
 */
import type { FloorManifest } from '@mnemosin/contracts';

import type { CharacterVisualConfig } from './character-config.js';

export interface ShadowRoom {
  readonly roomId: string;
  readonly cells: readonly { readonly gx: number; readonly gy: number }[];
}

export interface ShadowLight {
  readonly lightId: string;
  /** Мировые координаты источника (клетки). */
  readonly x: number;
  readonly y: number;
  /** Радиус затухания в клетках. */
  readonly radius: number;
  /** Комната источника; `null` — источник вне комнат (не влияет ни на кого). */
  readonly roomId: string | null;
  /** Цвет RGB в диапазоне [0, 1]. */
  readonly color?: readonly [number, number, number];
  /** Яркость (обычно 0.8..2.5). */
  readonly intensity?: number;
  /** Опциональное мерцание (для аварийных / неисправных ламп). */
  readonly flicker?:
    | {
        readonly speed: number;
        readonly amount: number;
        readonly seed?: number | undefined;
      }
    | undefined;
}

export interface FloorShadowModel {
  readonly rooms: readonly ShadowRoom[];
  readonly lights: readonly ShadowLight[];
}

export interface ShadowCast {
  readonly lightId: string;
  /** Прозрачность силуэта (0..1). */
  readonly alpha: number;
  /** Смещение тени от подошв в клетках. */
  readonly offsetX: number;
  readonly offsetY: number;
  /** Наклон тени в сторону от лампы (радианы). */
  readonly skewXRadians: number;
  /** Знаковый множитель высоты: отрицательный — тень уходит под ноги. */
  readonly scaleY: number;
}

export interface ShadowCastInput {
  readonly player: { readonly x: number; readonly y: number };
  readonly lights: readonly ShadowLight[];
  readonly rooms: readonly ShadowRoom[];
  readonly config: CharacterVisualConfig;
}

/** Комната, которой принадлежит клетка (gx, gy); `undefined` — вне всех зон. */
export function roomAtCell(rooms: readonly ShadowRoom[], gx: number, gy: number): ShadowRoom | undefined {
  return rooms.find((room) => room.cells.some((cell) => cell.gx === gx && cell.gy === gy));
}

function roomCenter(room: ShadowRoom): { readonly x: number; readonly y: number } {
  if (room.cells.length === 0) return { x: 0, y: 0 };
  let sumX = 0;
  let sumY = 0;
  for (const cell of room.cells) {
    sumX += cell.gx + 0.5;
    sumY += cell.gy + 0.5;
  }
  return { x: sumX / room.cells.length, y: sumY / room.cells.length };
}

/**
 * Модель источников света этажа: комнаты из зон манифеста + лампы.
 *
 * Манифест может не содержать `lights` — тогда для каждой комнаты создаётся
 * один потолочный источник в геометрическом центре её клеток.
 */
export function buildFloorShadowModel(manifest: FloorManifest, config: CharacterVisualConfig): FloorShadowModel {
  const rooms: ShadowRoom[] = manifest.zones.map((zone) => ({
    roomId: zone.zoneId,
    cells: zone.cells.map((cell) => ({ gx: cell.gx, gy: cell.gy })),
  }));

  if (manifest.lights.length > 0) {
    const lights: ShadowLight[] = manifest.lights.map((light) => {
      const room = roomAtCell(rooms, light.cell.gx, light.cell.gy);
      return {
        lightId: light.lightId,
        x: light.cell.gx + 0.5,
        y: light.cell.gy + 0.5,
        radius: light.radius,
        roomId: room?.roomId ?? null,
        color: light.color ?? config.defaultLightColor,
        intensity: light.intensity ?? config.defaultLightIntensity,
        flicker: light.flicker,
      };
    });
    return { rooms, lights };
  }

  const lights: ShadowLight[] = rooms.map((room) => {
    const center = roomCenter(room);
    return {
      lightId: `auto-${room.roomId}`,
      x: center.x,
      y: center.y,
      radius: config.defaultLightRadiusCells,
      roomId: room.roomId,
      color: config.defaultLightColor,
      intensity: config.defaultLightIntensity,
    };
  });
  return { rooms, lights };
}

/**
 * Тени одного персонажа: до `maxShadowSprites` ближайших ламп его комнаты.
 *
 * Затухание — smoothstep по расстоянию до лампы, поэтому у границы радиуса
 * прозрачность подходит к нулю без скачка, а при переходе между лампами
 * (смена ближайшей) силуэт не «щёлкает».
 */
export function computeShadowCasts(input: ShadowCastInput): readonly ShadowCast[] {
  const { player, lights, rooms, config } = input;
  const room = roomAtCell(rooms, Math.floor(player.x), Math.floor(player.y));
  if (room === undefined) return [];

  const candidates = lights
    .filter((light) => light.roomId === room.roomId)
    .map((light) => ({
      light,
      distance: Math.hypot(player.x - light.x, player.y - light.y),
    }))
    .filter((candidate) => candidate.distance < candidate.light.radius)
    .sort((a, b) => a.distance - b.distance || a.light.lightId.localeCompare(b.light.lightId))
    .slice(0, config.maxShadowSprites);

  return candidates.map(({ light, distance }) => {
    const normalized = distance / light.radius;
    // Прозрачность гаснет к нулю у границы радиуса (smoothstep 1 → 0).
    const falloff = 1 - normalized;
    const smooth = falloff * falloff * (3 - 2 * falloff);
    // Чем дальше игрок от лампы, тем длиннее и сильнее наклонена тень (0 → 1).
    const reach = normalized * normalized * (3 - 2 * normalized);
    const dirX = distance > 0 ? (player.x - light.x) / distance : 0;
    const dirY = distance > 0 ? (player.y - light.y) / distance : 0;
    return {
      lightId: light.lightId,
      alpha: config.shadowMaxAlpha * smooth,
      offsetX: dirX * config.shadowOffsetCells * reach,
      offsetY: dirY * config.shadowOffsetCells * reach,
      skewXRadians: -dirX * config.shadowMaxSkewRadians * reach,
      scaleY: -(config.shadowBaseScale + config.shadowStretch * reach),
    };
  });
}
