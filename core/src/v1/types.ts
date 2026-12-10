import type {
  FloorManifest,
  ParticipantId,
  V1DetectiveScanResult,
  V1DetectiveScanState,
  V1GeneratorState,
  V1HoldKind,
  V1Inventory,
  V1ItemTransferState,
  V1NeutralizerState,
  V1PurifierState,
  V1Role,
  V1SyringeState,
  V1TerminalEventKind,
  V1TerminalLogEntry,
  V1TerminalSummary,
  V1TimelineEventKind,
} from '@mnemosin/contracts';

import type { V1MatchLifecycle } from '../match/lifecycle.js';

/**
 * Типы серверной доменной логики прототипа v1 (Шаг A3, Трек A).
 *
 * ГРАНИЦА СЛОЯ (D296/D297). Здесь нет ни Fastify, ни WebSocket, ни SQLite,
 * ни PixiJS, ни часов и ни случайности: время передаётся явно (`nowMs`),
 * а источник псевдослучайных чисел инжектируется.
 *
 * ПРИВАТНОСТЬ. `V1MechanicsWorldState` — **серверное** состояние: роли,
 * скрытые слоты улик, симптомы и логи саботажа — приватные факты. Публичные
 * проекции строятся отдельными функциями и физически не содержат ни
 * идентификаторов участников, ни ролей, ни имён.
 */

/** Позиция в игровом мире (непрерывные координаты, G2). */
export interface V1WorldPosition {
  readonly x: number;
  readonly y: number;
}

/**
 * Конфигурация механик v1.
 *
 * ВСЕ ЧИСЛА — PROTOTYPE-ONLY (согласованы как диапазоны, не как канон):
 * сканирование 3–4 с, заражение 4 с, очистка 15–20 с, саботаж 3.5 с,
 * ремонт 5 с, кулдаун саботажа 50–60 с, симптомы 45–60 с.
 */
export interface V1MechanicsConfig {
  /** Контактных проверок Детектива за этаж (1–2). */
  readonly detectiveMaxScansPerFloor: number;
  /** Длительность контактной проверки (3–4 с). */
  readonly detectiveScanHoldMs: number;
  /** Кулдаун между проверками Детектива. */
  readonly detectiveScanCooldownMs: number;
  /** Радиус контакта проверки (в клетках). */
  readonly detectiveScanRadiusCells: number;
  /** Длительность удержания для заражения шприца (4 с). */
  readonly contaminateHoldMs: number;
  /** Момент «тихого щелчка» внутри удержания (3 с). */
  readonly contaminateClickAtMs: number;
  /** Задержка отложенных симптомов (45–60 с). */
  readonly symptomDelayMs: number;
  /** Длительность очистки на установке (15–20 с). */
  readonly purifierDurationMs: number;
  /** Длительность удержания для саботажа генератора (3.5 с). */
  readonly generatorSabotageHoldMs: number;
  /** Длительность удержания для ремонта генератора (5 с). */
  readonly generatorRepairHoldMs: number;
  /** Кулдаун саботажа после починки (50–60 с). */
  readonly generatorSabotageCooldownMs: number;
  /** Длительность взаимодействия с урной (2.5 с). */
  readonly trashBinHoldMs: number;
  /** Заражений на этаж на всю команду предателей. */
  readonly maxContaminationsPerFloor: number;
  /** Флаконов нейтрализатора, доступных со 2-го этажа (1–2). */
  readonly neutralizerCount: number;
  /** Радиус слышимости «тихого щелчка». */
  readonly clickRadiusCells: number;
}

/** Состояние игрока в механиках v1 (серверный факт). */
export interface V1MechanicsPlayer {
  readonly participantId: ParticipantId;
  readonly role: V1Role;
  readonly status: 'active' | 'observer';
  position: V1WorldPosition;
  inventory: V1Inventory;
  /** Осознаёт ли игрок свою роль (асимметричная амнезия). */
  roleKnown: boolean;
  /** Этаж, на котором роль раскрыта игроку. */
  roleRevealedAtFloorIndex: number | null;
  /** Проявились ли отложенные симптомы заражения. */
  symptomsActive: boolean;
}

/** Runtime-состояние задачи этажа. */
export interface V1TaskRuntime {
  readonly taskId: string;
  progressMs: number;
  completed: boolean;
  startedByParticipantId: ParticipantId | null;
}

/**
 * Runtime-состояние удержания.
 *
 * ПУБЛИЧНАЯ ЧАСТЬ НЕ РАСКРЫВАЕТ ВИД ДЕЙСТВИЯ: вид удержания (`holdKind`)
 * живёт только здесь, а публичная проекция содержит лишь якорь, прогресс и
 * остаток времени. Поэтому ремонт и саботаж генератора, проверка урны и
 * сброс улики, а также реальная задача и Fake Task выглядят снаружи одинаково.
 */
export interface V1HoldRuntime {
  readonly participantId: ParticipantId;
  readonly anchorId: string;
  readonly holdKind: V1HoldKind;
  readonly durationMs: number;
  readonly startedAtMs: number;
  elapsedMs: number;
  /** Щелчок заражения уже прозвучал. */
  clickEmitted: boolean;
  /** Задача, которую «выполняет» удержание (для generic_task). */
  readonly taskId: string | null;
}

/** Публичное состояние удержания — без вида действия. */
export interface V1PublicHoldState {
  readonly anchorId: string;
  readonly progress01: number;
  readonly remainingMs: number;
}

/** Runtime-состояние контактной проверки Детектива. */
export interface V1ScanRuntime {
  readonly scanId: string;
  readonly detectiveParticipantId: ParticipantId;
  readonly targetParticipantId: ParticipantId;
  readonly startedAtMs: number;
  readonly durationMs: number;
  elapsedMs: number;
  cancelled: boolean;
}

/**
 * Локальное аудио-событие.
 *
 * БЕЗ `playerId` и без роли: «тихий щелчок» слышат только игроки рядом и не
 * могут понять, кто именно его издал.
 */
export interface V1LocalAudioEvent {
  readonly kind: 'soft_click';
  readonly anchorId: string;
  readonly radiusCells: number;
}

/**
 * Мир механик v1 — всё изменяемое состояние предметной области.
 *
 * Публичные проекции строятся из него **отдельными** функциями; наружу
 * отдаются только безличные факты.
 */
export interface V1MechanicsWorldState {
  readonly players: Map<ParticipantId, V1MechanicsPlayer>;
  readonly syringes: Map<string, V1SyringeState>;
  readonly neutralizers: Map<string, V1NeutralizerState>;
  readonly generator: V1GeneratorState;
  readonly purifier: V1PurifierState;
  readonly terminalLog: V1TerminalLogEntry[];
  readonly taskRuntime: Map<string, V1TaskRuntime>;
  readonly holds: Map<ParticipantId, V1HoldRuntime>;
  readonly scans: Map<string, V1ScanRuntime>;
  readonly scanStateByDetective: Map<ParticipantId, V1DetectiveScanState>;
  readonly transfers: Map<string, V1ItemTransferState>;
  /** Заражений на текущем этаже (лимит на всю команду предателей). */
  contaminationsThisFloor: number;
  currentFloorIndex: number;
  readonly localAudioEvents: V1LocalAudioEvent[];
  readonly completedTaskIds: Set<string>;
  readonly firedEventIds: Set<string>;
  /** Выдано чистых шприцов (совпадает со счётчиком автомата A2). */
  issuedSyringeCount: number;
}

/** Приватный результат завершённой проверки Детектива. */
export interface V1ScanCompletion {
  readonly scanId: string;
  readonly detectiveParticipantId: ParticipantId;
  readonly targetParticipantId: ParticipantId;
  readonly result: V1DetectiveScanResult;
}

/** Результат операции с предметом. */
export interface V1ItemOperationResult {
  readonly outcome: 'picked_up' | 'transferred' | 'inserted' | 'rejected';
  readonly itemId: string;
  readonly reason?: string;
}

/** Назначение ролей для партии. */
export interface V1RoleAssignment {
  readonly roles: ReadonlyMap<ParticipantId, V1Role>;
  readonly civilians: number;
  readonly detectives: number;
  readonly carriers: number;
  readonly traitors: number;
}

/**
 * Фильтр выдачи информационного терминала — **точка расширения для A4**
 * (искажения восприятия Носителя).
 *
 * По умолчанию `null`: терминал отдаёт факты без искажений. A4 подменяет
 * фильтр, чтобы сдвинуть данные для конкретного Носителя; наружу фильтр
 * всегда возвращает **безличную** сводку.
 */
export type V1TerminalOutputFilter = (summary: V1TerminalSummary, participantId: ParticipantId) => V1TerminalSummary;

/**
 * Подмена смысла действия в UI оборудования — **точка расширения для A4**.
 *
 * Возвращает подменённую подпись или `null`, чтобы оставить штатную.
 * `anchorId` передаётся, чтобы A4 мог указать в приватном флаге искажения
 * конкретный прибор (например, якорь генератора).
 */
export type V1HoldLabelFilter = (
  holdKind: V1HoldKind,
  participantId: ParticipantId,
  anchorId?: string,
) => string | null;

/** Вход валидатора удержания (точка расширения A4). */
export interface V1HoldValidationInput {
  readonly participantId: ParticipantId;
  readonly anchorId: string;
  readonly holdKind: V1HoldKind;
  readonly nowMs: number;
}

/** Решение валидатора удержания. */
export interface V1HoldValidationDecision {
  readonly accepted: boolean;
  readonly reason?: string;
  readonly taskId?: string;
}

/**
 * Валидатор удержания — **точка расширения для A4**.
 *
 * Вызывается **до** штатных правил: если вернул решение, оно используется
 * вместо стандартного. `null` означает «штатные правила решают сами».
 */
export type V1HoldValidator = (input: V1HoldValidationInput) => V1HoldValidationDecision | null;

/** Вход авторитетного разрешения удержания (точка расширения A4). */
export interface V1HoldResolutionInput {
  readonly participantId: ParticipantId;
  readonly anchorId: string;
  readonly holdKind: V1HoldKind;
  readonly nowMs: number;
}

/**
 * Результат авторитетного разрешения удержания.
 *
 * `handled: true` — действие выполнено резолвером, штатная обработка не
 * применяется. Записи журнала терминала и хронологии матча поручаются
 * фасаду механик, чтобы все они писались в одном месте.
 */
export interface V1HoldResolution {
  readonly handled: boolean;
  readonly terminalEventKind?: V1TerminalEventKind;
  readonly terminalSummary?: string;
  readonly timelineKind?: V1TimelineEventKind;
  readonly timelineSummary?: string;
}

/**
 * Авторитетное разрешение удержания — **точка расширения для A4**.
 *
 * Позволяет искажению Носителя изменить *серверный* исход действия (реальное
 * отключение питания вместо показанного в UI «сброса перегрузки»), не меняя
 * публичную проекцию удержания.
 */
export type V1HoldOutcomeResolver = (input: V1HoldResolutionInput) => V1HoldResolution;

/**
 * Сдвиг данных терминала, применяемый к Носителю на 1-м этаже.
 *
 * Значения — PROTOTYPE-ONLY (V1-05).
 */
export interface V1PerceptionShift {
  /** Сдвиг счётчика силуэтов зоны. */
  readonly zoneCountOffset: number;
  /** Сдвиг таймкодов журнала терминала (мс). */
  readonly timestampShiftMs: number;
  /** Пропустить последнюю строку журнала. */
  readonly omitEntries: boolean;
}

/** Зависимости фасада механик v1. */
export interface V1MechanicsDeps {
  /** Автомат цикла матча (A2) — источник истины по фазе и исходу. */
  readonly lifecycle: V1MatchLifecycle;
  /** Манифесты этажей по порядку: `floors[0]` — этаж 1. */
  readonly floors: readonly FloorManifest[];
  /** Игроки с их ролями (роли назначает внешний слой или `assignV1Roles`). */
  readonly players: readonly {
    readonly participantId: ParticipantId;
    readonly role: V1Role;
    readonly position: V1WorldPosition;
  }[];
  readonly config: V1MechanicsConfig;
  /** Детерминированный источник идентификаторов (не Math.random). */
  readonly idGenerator: () => string;
}
