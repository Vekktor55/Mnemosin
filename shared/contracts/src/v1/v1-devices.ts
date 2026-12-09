import { z } from 'zod';

/**
 * Приборы, карточки и Информационный терминал прототипа v1
 * (`docs/GAME_DESIGN_V1.md` §6–§7, §10; `docs/WORLD_SIMULATION.md` §21.5–§21.7).
 *
 * ИНВАРИАНТ БЕЗЛИЧНОСТИ (главный дизайн-принцип v1). Ни один прибор не даёт
 * стопроцентного вывода «кто виноват». Публичные схемы этого модуля —
 * сводка и журнал Информационного терминала, а также безличная запись урны —
 * **не содержат** ни имён игроков, ни `playerId`, ни ролей. Поэтому они
 * объявлены `strict`-схемами без таких полей: лишнее поле отклоняется
 * валидацией, а не «случайно проскакивает».
 *
 * Приватные сведения (карточка протокола) — наоборот, адресуются ровно
 * одному игроку.
 */

/** Статус генератора. */
export const V1GeneratorStatusSchema = z.enum(['online', 'sabotaged']);
export type V1GeneratorStatus = z.infer<typeof V1GeneratorStatusSchema>;

/**
 * Состояние генератора. Генератор питает терминал, установку очистки и
 * освещение; при саботаже свет выключается, терминал гаснет, очистка встаёт
 * на паузу.
 *
 * Длительности удержания и кулдаун — PROTOTYPE-ONLY (саботаж 3.5 с, ремонт
 * 5 с, кулдаун после починки 50–60 с).
 */
export const V1GeneratorStateSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    status: V1GeneratorStatusSchema,
    /** Длительность удержания для саботажа. */
    sabotageHoldMs: z.number().int().positive().max(60_000),
    /** Длительность удержания для легитимного ремонта. */
    repairHoldMs: z.number().int().positive().max(60_000),
    /** Остаток кулдауна до следующей попытки саботажа. */
    sabotageCooldownRemainingMs: z.number().int().nonnegative().max(600_000),
    sabotagedAtFloorIndex: z.number().int().positive().nullable(),
  })
  .strict();
export type V1GeneratorState = z.infer<typeof V1GeneratorStateSchema>;

/** Статус установки очистки шприца. */
export const V1PurifierStatusSchema = z.enum(['idle', 'purifying', 'paused_no_power', 'completed']);
export type V1PurifierStatus = z.infer<typeof V1PurifierStatusSchema>;

/**
 * Установка очистки: шприц + нейтрализатор, 15–20 сек, требует питания
 * генератора. Без питания установка не принимает предметы и не накапливает
 * прогресс (`paused_no_power`).
 */
export const V1PurifierStateSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    status: V1PurifierStatusSchema,
    loadedSyringeId: z.string().min(1).max(60).nullable(),
    loadedNeutralizerId: z.string().min(1).max(60).nullable(),
    progressMs: z.number().int().nonnegative().max(600_000),
    requiredDurationMs: z.number().int().positive().max(600_000),
  })
  .strict();
export type V1PurifierState = z.infer<typeof V1PurifierStateSchema>;

/**
 * Безличная запись взаимодействия с урной.
 *
 * ИДЕНТИЧНОСТЬ ЗАПИСИ. Запись **одинакова** для проверки мирным и для сброса
 * улики Предателем — отличить их по журналу нельзя. Поэтому в схеме нет ни
 * `playerId`, ни признака «что именно сделал» игрок.
 */
export const V1TrashBinEventSchema = z
  .object({
    zoneId: z.string().min(1).max(60),
    timestampMs: z.number().int().nonnegative().safe(),
  })
  .strict();
export type V1TrashBinEvent = z.infer<typeof V1TrashBinEventSchema>;

/**
 * Двухслойная личная карточка протокола: 1–2 строки протокола + выделенная
 * ключевая пометка. Карточка — **приватное** сведение (видит только адресат).
 */
export const V1ProtocolCardSchema = z
  .object({
    cardId: z.string().min(1).max(60),
    /** 1–2 строки протокола: контекст текущего цикла. */
    protocolLines: z.array(z.string().min(1).max(240)).min(1).max(2),
    /** Выделенная ключевая пометка: то, что реально меняет вывод игрока. */
    highlightedNote: z.string().min(1).max(240),
    /** Признак приватности: карточка адресована ровно одному игроку. */
    visibility: z.literal('private'),
  })
  .strict();
export type V1ProtocolCard = z.infer<typeof V1ProtocolCardSchema>;

/**
 * Сводка терминала по одной зоне: **только** количество силуэтов, без имён.
 */
export const V1TerminalZoneSummarySchema = z
  .object({
    zoneId: z.string().min(1).max(60),
    silhouetteCount: z.number().int().nonnegative().max(64),
  })
  .strict();
export type V1TerminalZoneSummary = z.infer<typeof V1TerminalZoneSummarySchema>;

/** Виды безличных событий журнала терминала. */
export const V1TerminalEventKindSchema = z.enum([
  'trash_bin_interaction',
  'generator_sabotage',
  'power_restored',
  'purifier_started',
  'purifier_completed',
  'floor_task_completed',
  'protocol_card_issued',
]);
export type V1TerminalEventKind = z.infer<typeof V1TerminalEventKindSchema>;

/**
 * Запись журнала терминала: таймкод, зона, вид события и текст — **без имён
 * и ролей**.
 */
export const V1TerminalLogEntrySchema = z
  .object({
    timestampMs: z.number().int().nonnegative().safe(),
    zoneId: z.string().min(1).max(60),
    eventKind: V1TerminalEventKindSchema,
    summary: z.string().min(1).max(240),
  })
  .strict();
export type V1TerminalLogEntry = z.infer<typeof V1TerminalLogEntrySchema>;

/**
 * Сводка Информационного терминала.
 *
 * ПУБЛИЧНАЯ СХЕМА: ни имён, ни `playerId`, ни ролей, ни признака заражения.
 * При выключенном генераторе терминал недоступен — `powered: false`.
 */
export const V1TerminalSummarySchema = z
  .object({
    zoneId: z.string().min(1).max(60),
    silhouetteCounts: z.array(V1TerminalZoneSummarySchema).min(1),
    entries: z.array(V1TerminalLogEntrySchema).max(200),
    powered: z.boolean(),
  })
  .strict();
export type V1TerminalSummary = z.infer<typeof V1TerminalSummarySchema>;
