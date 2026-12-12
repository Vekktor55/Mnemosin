import { z } from 'zod';

import { ParticipantId } from '../ids.js';

/**
 * Искажения восприятия Носителя (Неофрон) — `docs/GAME_DESIGN_V1.md` §8,
 * `docs/WORLD_SIMULATION.md` §21.9.
 *
 * ИСКАЖЕНИЕ — СЕРВЕРНЫЙ ФЛАГ, А НЕ КЛИЕНТСКИЙ РАНДОМ. Сервер решает, что
 * видеть конкретному игроку, и отдаёт результат через приватный канал.
 *
 * ДВА РЕЖИМА:
 *  - 1-й этаж — `terminal_data_shift`: мягкий сдвиг данных в логах
 *    информационного терминала (неверный счётчик зоны, сдвиг таймкода,
 *    отсутствующая строка);
 *  - 2–5 этажи — `action_label_substitution`: подмена смысла действия в
 *    клиентском UI (например, подпись «сброс перегрузки генератора» при
 *    реальном отключении питания на сервере).
 *
 * АВТОРИТЕТНОСТЬ. Искажение меняет только представление: авторитетный смысл
 * действия всегда определяется сервером.
 */

/** Виды искажений восприятия. */
export const PerceptionDistortionKindSchema = z.enum(['terminal_data_shift', 'action_label_substitution']);
export type PerceptionDistortionKind = z.infer<typeof PerceptionDistortionKindSchema>;

/**
 * Полезная нагрузка режима 1-го этажа: сдвиг данных терминала.
 * Каждое поле опционально — конкретные шаблоны и частота остаются открытым
 * вопросом V1-05.
 */
export const PerceptionTerminalDataShiftPayloadSchema = z
  .object({
    /** Сдвиг счётчика силуэтов зоны. */
    zoneCountOffset: z.number().int().min(-8).max(8).optional(),
    /** Сдвиг таймкодов в журнале терминала. */
    timestampShiftMs: z.number().int().min(-60_000).max(60_000).optional(),
    /** Пропуск строк журнала. */
    omitEntries: z.boolean().optional(),
  })
  .strict();
export type PerceptionTerminalDataShiftPayload = z.infer<typeof PerceptionTerminalDataShiftPayloadSchema>;

/**
 * Полезная нагрузка режима 2–5 этажей: подмена смысла действия в UI.
 *
 * `actualAction` — авторитетное намерение сервера; `displayedLabel` — то,
 * что видит Носитель. Клиент обязан использовать подпись, но результат
 * действия определяется сервером.
 */
export const PerceptionActionLabelSubstitutionPayloadSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    /** Подпись, которую видит игрок (может быть ложной). */
    displayedLabel: z.string().min(1).max(120),
    /** Авторитетное действие сервера. */
    actualAction: z.enum(['power_cut', 'reset_overload', 'none']),
  })
  .strict();
export type PerceptionActionLabelSubstitutionPayload = z.infer<typeof PerceptionActionLabelSubstitutionPayloadSchema>;

/**
 * Приватный серверный флаг искажения восприятия.
 *
 * Полезная нагрузка **типизирована** (никакого `unknown`): закрытый набор
 * шаблонов с версией. Флаг адресован одному игроку (`targetParticipantId`) и
 * никогда не попадает в общую сцену.
 */
export const PerceptionDistortionFlagSchema = z.discriminatedUnion('kind', [
  z
    .object({
      distortionId: z.string().min(1).max(60),
      kind: z.literal('terminal_data_shift'),
      targetParticipantId: ParticipantId,
      floorIndex: z.number().int().positive(),
      payload: PerceptionTerminalDataShiftPayloadSchema,
      expiresAtTick: z.number().int().nonnegative().nullable(),
    })
    .strict(),
  z
    .object({
      distortionId: z.string().min(1).max(60),
      kind: z.literal('action_label_substitution'),
      targetParticipantId: ParticipantId,
      floorIndex: z.number().int().positive(),
      payload: PerceptionActionLabelSubstitutionPayloadSchema,
      expiresAtTick: z.number().int().nonnegative().nullable(),
    })
    .strict(),
]);
export type PerceptionDistortionFlag = z.infer<typeof PerceptionDistortionFlagSchema>;
