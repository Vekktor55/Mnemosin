import { z } from 'zod';

import { ObjectId } from './ids.js';
import { GridCellSchema } from './transport/spatial.js';

/**
 * `FloorManifest` — декларативный манифест этажа прототипа v1 (D302 в
 * `docs/ARCHITECTURE.md` §1.5, `docs/SYSTEM_ARCHITECTURE.md` §4.5).
 *
 * ГРАНИЦА ТРЕКОВ. Манифест — единственная точка пересечения Трека A (серверные
 * механики) и Трека B (графика и наполнение этажей):
 *  - сервер читает геометрию, зоны, якоря, задачи и свет — и НЕ читает `visuals`;
 *  - клиент дополнительно читает `visuals` (ссылки на Albedo/Normal/Data и
 *    калибровку проекции);
 *  - тематика этажа и количество задач задаются конфигом, а не кодом.
 *
 * МАСШТАБИРОВАНИЕ ШАПКИ. Схема описывает формат манифеста, а не канон чисел:
 * длительности удержаний, радиусы, коды и прочие значения — конфигурация
 * контента (PROTOTYPE-ONLY), а не игровое правило.
 *
 * Координатная конвенция — G2 (`docs/WORLD_SIMULATION.md` §2.3):
 * клетка (gx, gy) занимает [gx, gx+1) × [gy, gy+1); клетка = floor(x), floor(y).
 */

/** Версия формата манифеста. Повышается при breaking-изменениях формы. */
export const FLOOR_MANIFEST_VERSION = 1;

// ---------------------------------------------------------------------------
// Задачи этажа
// ---------------------------------------------------------------------------

/**
 * Закрытый набор примитивов задачи (`docs/WORLD_SIMULATION.md` §21.8.1).
 * Пятый примитив — отдельное решение и изменение контрактов.
 */
export const FloorTaskPrimitiveSchema = z.enum(['hold', 'pickup_insert', 'keypad', 'read']);
export type FloorTaskPrimitive = z.infer<typeof FloorTaskPrimitiveSchema>;

/** Условия доступности задачи (абстрактные, без привязки к теме этажа). */
export const FloorTaskAvailabilitySchema = z
  .object({
    /** Требуется исправное питание генератора. */
    requiresGeneratorPower: z.boolean().optional(),
    /** Требуется предмет в инвентаре (для `pickup_insert`). */
    requiredItemId: z.string().min(1).max(60).optional(),
    /** Задача открывается после события (идентификатор события матча). */
    requiredEventId: z.string().min(1).max(60).optional(),
    /** Задача доступна не раньше указанного этажа. */
    minFloorIndex: z.number().int().positive().optional(),
  })
  .strict();
export type FloorTaskAvailability = z.infer<typeof FloorTaskAvailabilitySchema>;

const floorTaskBase = {
  /** Идентификатор задачи в пределах этажа. */
  taskId: z.string().min(1).max(60),
  /** Отображаемое название (содержимое — забота Трека B). */
  title: z.string().min(1).max(120),
  /** Основной якорь взаимодействия: рядом с ним игрок выполняет задачу. */
  anchorId: z.string().min(1).max(60),
  /** Радиус proximity (в клетках), в котором задача доступна игроку. */
  proximityRadius: z.number().finite().positive().max(4).optional(),
  /** Условия доступности. */
  availability: FloorTaskAvailabilitySchema.optional(),
} as const;

/**
 * `hold` — удержание взаимодействия N миллисекунд.
 * Примеры применения: ремонт генератора, очистка шприца, осмотр урны.
 */
export const FloorHoldTaskSchema = z
  .object({
    ...floorTaskBase,
    primitive: z.literal('hold'),
    durationMs: z.number().int().positive().max(600_000),
  })
  .strict();

/**
 * `pickup_insert` — взять предмет в якоре-источнике и вставить/использовать
 * в якоре-цели. Примеры: вставка шприца, загрузка капсулы, подача документа.
 */
export const FloorPickupInsertTaskSchema = z
  .object({
    ...floorTaskBase,
    primitive: z.literal('pickup_insert'),
    /** Якорь, где предмет берётся. */
    sourceAnchorId: z.string().min(1).max(60),
    /** Якорь, куда предмет вставляется/используется. */
    targetAnchorId: z.string().min(1).max(60),
    /** Идентификатор перемещаемого предмета. */
    itemId: z.string().min(1).max(60),
    /** Длительность вставки (опционально — может быть мгновенной). */
    durationMs: z.number().int().positive().max(600_000).optional(),
  })
  .strict();

/**
 * `keypad` — ввод последовательности на клавиатуре. Примеры: доступ в помещение,
 * включение стенда.
 */
export const FloorKeypadTaskSchema = z
  .object({
    ...floorTaskBase,
    primitive: z.literal('keypad'),
    /** Якорь клавиатуры/пульта. */
    targetAnchorId: z.string().min(1).max(60),
    /** Вводимая последовательность символов (цифры, буквы, `#`, `*`). */
    sequence: z
      .array(z.string().regex(/^[0-9A-Za-z#*]$/))
      .min(1)
      .max(32),
  })
  .strict();

/**
 * `read` — прочитать документ, карточку или стенд. Примеры: изучение протокола,
 * памятки, журнала.
 */
export const FloorReadTaskSchema = z
  .object({
    ...floorTaskBase,
    primitive: z.literal('read'),
    /** Якорь читаемого узла. */
    targetAnchorId: z.string().min(1).max(60),
    /** Ссылка на читаемое содержимое (ключ в контент-каталоге). */
    contentRef: z.string().min(1).max(120),
  })
  .strict();

/**
 * Задача этажа — строгое discriminated union по примитиву.
 * Тематические задания не хардкодятся: только примитив и абстрактные параметры.
 */
export const FloorTaskDefinitionSchema = z.discriminatedUnion('primitive', [
  FloorHoldTaskSchema,
  FloorPickupInsertTaskSchema,
  FloorKeypadTaskSchema,
  FloorReadTaskSchema,
]);
export type FloorTaskDefinition = z.infer<typeof FloorTaskDefinitionSchema>;
export type FloorHoldTask = z.infer<typeof FloorHoldTaskSchema>;
export type FloorPickupInsertTask = z.infer<typeof FloorPickupInsertTaskSchema>;
export type FloorKeypadTask = z.infer<typeof FloorKeypadTaskSchema>;
export type FloorReadTask = z.infer<typeof FloorReadTaskSchema>;

// ---------------------------------------------------------------------------
// Геометрия и содержимое манифеста
// ---------------------------------------------------------------------------

/** Целочисленные границы сетки этажа (включительно), как в World Pack. */
export const FloorBoundsSchema = z
  .object({
    minGx: z.number().int(),
    minGy: z.number().int(),
    maxGx: z.number().int(),
    maxGy: z.number().int(),
  })
  .strict();
export type FloorBounds = z.infer<typeof FloorBoundsSchema>;

/** Параметры сетки отображения (числа — калибровка, не игровое правило). */
export const FloorGridSchema = z
  .object({
    cellsX: z.number().int().positive(),
    cellsY: z.number().int().positive(),
    tileWidth: z.number().finite().positive(),
    tileDepth: z.number().finite().positive(),
  })
  .strict();
export type FloorGrid = z.infer<typeof FloorGridSchema>;

/**
 * Клетка этажа: проходимость и тег поверхности.
 * Форма совместима с `WorldPackCellSchema` (совпадают `gx`/`gy`/`walkable`/
 * `terrain`/`blocksVision`), поэтому геометрию World Pack можно перенести в
 * манифест без потери полей.
 */
export const FloorCellSchema = z
  .object({
    gx: z.number().int(),
    gy: z.number().int(),
    walkable: z.boolean(),
    terrain: z.string().min(1).max(40).optional(),
    /** Блокирует ли площадь клетки обзор (как в World Pack). */
    blocksVision: z.boolean().optional(),
  })
  .strict();
export type FloorCell = z.infer<typeof FloorCellSchema>;

/** Граница между соседними клетками (форма совместима с `WorldPackEdgeSchema`). */
export const FloorEdgeSchema = z
  .object({
    from: GridCellSchema,
    to: GridCellSchema,
    blocksMovement: z.boolean(),
    blocksVision: z.boolean().optional(),
    portalId: z.string().min(1).max(60).optional(),
  })
  .strict();
export type FloorEdge = z.infer<typeof FloorEdgeSchema>;

/**
 * Дверь или проход этажа (форма совместима с `WorldPackPortalSchema`).
 *
 * `airlock` — содержательный вид двери из Blender-экспорта: по геометрии это
 * обычная дверь, но серверный адаптер приводит её к `door` (набор World Pack
 * не меняется).
 */
export const FloorPortalSchema = z
  .object({
    portalId: z.string().min(1).max(60),
    kind: z.enum(['door', 'passage', 'airlock']),
    cells: z.tuple([GridCellSchema, GridCellSchema]),
    /** Ссылка на объект, представляющий дверь/механизм (как в World Pack). */
    stateObjectId: ObjectId.optional(),
    initialState: z.enum(['open', 'closed', 'locked']).optional(),
  })
  .strict();
export type FloorPortal = z.infer<typeof FloorPortalSchema>;

/**
 * Именованная зона этажа — источник агрегированной сводки информационного
 * терминала (количество силуэтов по зонам, без имён).
 */
export const FloorZoneSchema = z
  .object({
    zoneId: z.string().min(1).max(60),
    label: z.string().min(1).max(80).optional(),
    /** Клетки зоны. */
    cells: z.array(GridCellSchema).min(1),
    /** Прямоугольное покрытие зоны (опционально, для сводки по площади). */
    rect: FloorBoundsSchema.optional(),
  })
  .strict();
export type FloorZone = z.infer<typeof FloorZoneSchema>;

/** Точка спавна игрока на этаже (ссылка на клетку, а не на позицию). */
export const FloorSpawnPointSchema = z
  .object({
    spawnId: z.string().min(1).max(60),
    cell: GridCellSchema,
    label: z.string().min(1).max(60).optional(),
  })
  .strict();
export type FloorSpawnPoint = z.infer<typeof FloorSpawnPointSchema>;

/** Типы интерактивных якорей приборов прототипа v1. */
export const FLOOR_ANCHOR_KINDS = [
  'generator',
  'info_terminal',
  'purifier',
  'trash_bin',
  'protocol_stand',
  'airlock_door',
  'evacuation_zone',
  'task',
] as const;
export const FloorAnchorKindSchema = z.enum(FLOOR_ANCHOR_KINDS);
export type FloorAnchorKind = z.infer<typeof FloorAnchorKindSchema>;

/** Якорь объекта взаимодействия (прибор v1 или якорь задачи). */
export const FloorAnchorSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    cell: GridCellSchema,
    kind: FloorAnchorKindSchema,
    label: z.string().min(1).max(80).optional(),
    /** Для `kind: 'task'` — задача, обслуживаемая якорем. */
    taskId: z.string().min(1).max(60).optional(),
  })
  .strict();
export type FloorAnchor = z.infer<typeof FloorAnchorSchema>;

/** Опциональное мерцание источника света (для аварийных / неисправных ламп). */
export const FloorLightFlickerSchema = z
  .object({
    speed: z.number().finite().positive(),
    amount: z.number().finite().min(0).max(1),
    seed: z.number().finite().optional(),
  })
  .strict();
export type FloorLightFlicker = z.infer<typeof FloorLightFlickerSchema>;

/** Источник света этажа (может зависеть от генератора). */
export const FloorLightSchema = z
  .object({
    lightId: z.string().min(1).max(60),
    cell: GridCellSchema,
    radius: z.number().finite().positive().max(64),
    intensity: z.number().finite().nonnegative().max(4).optional(),
    /** RGB в диапазоне [0, 1]. */
    color: z
      .tuple([
        z.number().finite().nonnegative().max(1),
        z.number().finite().nonnegative().max(1),
        z.number().finite().nonnegative().max(1),
      ])
      .optional(),
    /** Свет гаснет при отключённом генераторе. */
    generatorPowered: z.boolean().optional(),
    /** Якорь генератора, питающего свет (если `generatorPowered`). */
    generatorAnchorId: z.string().min(1).max(60).optional(),
    /** Опциональное мерцание (для аварийных / неисправных ламп). */
    flicker: FloorLightFlickerSchema.optional(),
  })
  .strict();
export type FloorLight = z.infer<typeof FloorLightSchema>;

/**
 * Прямоугольник триггера прозрачности южной стены (мировые клетки).
 *
 * Полупроволочная конвенция: точка внутри, если
 * `minX <= worldX < maxX && minY <= worldY < maxY` (G2, без квантизации).
 */
export const FloorOcclusionRectSchema = z
  .object({
    minX: z.number().finite(),
    minY: z.number().finite(),
    maxX: z.number().finite(),
    maxY: z.number().finite(),
  })
  .strict();
export type FloorOcclusionRect = z.infer<typeof FloorOcclusionRectSchema>;

/**
 * Южная стена комнаты с прозрачностью при входе игрока внутрь комнаты.
 *
 * Данные Трека B (визуальные): сервер их не читает, но контракт хранит их
 * рядом с остальными визуальными слоями, чтобы конфиг можно было держать
 * и внутри `visuals`, и отдельным файлом.
 */
export const FloorOcclusionWallSchema = z
  .object({
    /** Номер комнаты по планировке этажа. */
    roomNum: z.number().int().positive().optional(),
    /** Идентификатор комнаты (латиница, как в Blender-экспорте). */
    roomId: z.string().min(1).max(60),
    /** Имя объекта стены в сцене Blender. */
    wallObject: z.string().min(1).max(120).optional(),
    /** Путь к текстуре стены относительно корня клиента. */
    texture: z.string().min(1).max(200),
    /** Зоны, в которых стена становится прозрачной. */
    triggerRects: z.array(FloorOcclusionRectSchema).min(1),
    /** Значение alpha при полной прозрачности (0..1). */
    fadeAlpha: z.number().finite().min(0).max(1),
    /** Смещение спрайта по X в пикселях (от левого угла albedo-текстуры). */
    offsetX: z.number().finite().optional(),
    /** Смещение спрайта по Y в пикселях (от верхнего угла albedo-текстуры). */
    offsetY: z.number().finite().optional(),
    /** Ширина спрайта в пикселях (если не задано — натуральный размер текстуры). */
    width: z.number().finite().positive().optional(),
    /** Высота спрайта в пикселях (если не задано — натуральный размер текстуры). */
    height: z.number().finite().positive().optional(),
  })
  .strict();
export type FloorOcclusionWall = z.infer<typeof FloorOcclusionWallSchema>;

/**
 * Визуальные слои и калибровка проекции — **данные Трека B**.
 * Секция опциональна: сервер её не читает и не требует.
 */
export const FloorVisualsSchema = z
  .object({
    albedo: z.string().min(1).max(200).optional(),
    normal: z.string().min(1).max(200).optional(),
    data: z.string().min(1).max(200).optional(),
    /** Южные стены с прозрачностью (клиентский слой поверх игроков). */
    occlusionWalls: z.array(FloorOcclusionWallSchema).optional(),
    /** Калибровка клиентской проекции (3/4 oblique, WS-19). */
    projection: z
      .object({
        tileWidth: z.number().finite().positive().optional(),
        tileDepth: z.number().finite().positive().optional(),
        originX: z.number().finite().optional(),
        originY: z.number().finite().optional(),
        elevationStep: z.number().finite().positive().optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type FloorVisuals = z.infer<typeof FloorVisualsSchema>;

/**
 * Идентификатор этажа в манифесте — **контентный слаг** (например
 * `floor-1-reception`), а не runtime-`FloorId` (UUID).
 *
 * Причина: манифест пишет автор этажа (Трек B) и переносится из Blender без
 * пост-обработки. Runtime-идентификаторы (`worldId`/`floorId`/`worldSpaceId`
 * в World Pack) выводит серверная обвязка детерминированно из слага.
 */
export const FloorManifestSlugSchema = z.string().min(1).max(60);
export type FloorManifestSlug = z.infer<typeof FloorManifestSlugSchema>;

/**
 * Манифест этажа прототипа v1.
 *
 * Обратная совместимость: геометрические секции (`bounds`, `cells`, `edges`,
 * `portals`) повторяют форму `SpatialWorldPackSchema`, поэтому манифест можно
 * собрать из World Pack без изменения его схемы и наоборот.
 */
export const FloorManifestSchema = z
  .object({
    /** Версия формата манифеста. */
    manifestVersion: z.literal(FLOOR_MANIFEST_VERSION),
    floorId: FloorManifestSlugSchema,
    /** Порядковый номер этажа в матче (1..totalFloors). */
    floorIndex: z.number().int().positive(),
    grid: FloorGridSchema,
    bounds: FloorBoundsSchema,
    cells: z.array(FloorCellSchema).min(1),
    edges: z.array(FloorEdgeSchema).default([]),
    portals: z.array(FloorPortalSchema).default([]),
    zones: z.array(FloorZoneSchema).min(1),
    spawnPoints: z.array(FloorSpawnPointSchema).min(1),
    anchors: z.array(FloorAnchorSchema).min(1),
    /**
     * Задачи этажа. Список может быть пустым: этаж на этапе наполнения
     * (Трек B) ещё не содержит заданий — это легитимное состояние контента,
     * а не ошибка формата.
     */
    tasks: z.array(FloorTaskDefinitionSchema).default([]),
    lights: z.array(FloorLightSchema).default([]),
    /** Секция Трека B: сервер её не читает. */
    visuals: FloorVisualsSchema.optional(),
  })
  .strict();
export type FloorManifest = z.infer<typeof FloorManifestSchema>;
