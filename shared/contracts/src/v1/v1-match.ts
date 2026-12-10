import { z } from 'zod';

import { MatchId, ParticipantId } from '../ids.js';

import { V1RoleSchema } from './v1-roles.js';

/**
 * Цикл матча, шлюз и пост-матч прототипа v1
 * (`docs/MATCH_LIFECYCLE.md`, `docs/GAME_DESIGN_V1.md` §2).
 *
 * ФАЗЫ v1 (шесть, без «пяти фаз этажа» старой модели):
 * `lobby → floor_active → evacuation → airlock → postgame_guess → postgame_reveal`.
 *
 * ФИНАЛ БЕЗ ТАЙМЕРА. `postgame_guess` — свободное обсуждение и фиксация
 * догадок при **скрытых** ролях; `postgame_reveal` — раскрытие ролей и
 * хронология 4–6 ключевых событий цикла.
 *
 * ПРИВАТНОСТЬ ШЛЮЗА. Датчик дезактивации даёт **общее** предупреждение без
 * имени, а результат голосования не называет изгнанного и не раскрывает его
 * роль: это безличные факты, а не разоблачение.
 */

/** Фазы матча прототипа v1. */
export const V1MatchPhaseSchema = z.enum([
  'lobby',
  'floor_active',
  'evacuation',
  'airlock',
  'postgame_guess',
  'postgame_reveal',
]);
export type V1MatchPhase = z.infer<typeof V1MatchPhaseSchema>;

/**
 * Конфигурация партии.
 *
 * Числа — PROTOTYPE-ONLY (согласованы как диапазоны, не как точные значения):
 * `totalFloors` 3..5, окно эвакуации/таймер стерилизации 10–20 с, таймер шлюза
 * 90–120 с. Разгонный 1-й этаж короче остальных.
 */
export const V1MatchConfigSchema = z
  .object({
    /** Количество этажей: 5 по умолчанию, диапазон 3..5. */
    totalFloors: z.number().int().min(3).max(5),
    /** Длительность разгонного 1-го этажа. */
    introFloorDurationMs: z.number().int().positive().max(1_800_000),
    /** Длительность обычного этажа. */
    standardFloorDurationMs: z.number().int().positive().max(1_800_000),
    /** Таймер стерилизации в эвакуации (10–20 сек). */
    sterilizationDurationMs: z.number().int().min(10_000).max(20_000),
    /** Окно эвакуации (10–20 сек). */
    evacuationWindowMs: z.number().int().min(10_000).max(20_000),
    /** Таймер шлюза (90–120 сек). */
    airlockDurationMs: z.number().int().min(90_000).max(120_000),
  })
  .strict();
export type V1MatchConfig = z.infer<typeof V1MatchConfigSchema>;

/** Состояние голосования в шлюзе (без имён голосовавших). */
export const V1AirlockVoteStateSchema = z
  .object({
    status: z.enum(['not_started', 'open', 'resolved']),
    action: z.enum(['skip', 'eject']).nullable(),
    votesFor: z.number().int().nonnegative().max(16),
    votesAgainst: z.number().int().nonnegative().max(16),
    threshold: z.number().int().positive().max(16),
  })
  .strict();
export type V1AirlockVoteState = z.infer<typeof V1AirlockVoteStateSchema>;

/**
 * Датчик дезактивации в шлюзе.
 *
 * ПУБЛИЧНАЯ СХЕМА: только факт наличия чьей-то улики. Ни имени, ни
 * `playerId`, ни роли — предупреждение общее.
 */
export const V1DeactivationSensorSchema = z
  .object({
    evidenceDetected: z.boolean(),
  })
  .strict();
export type V1DeactivationSensor = z.infer<typeof V1DeactivationSensorSchema>;

/** Состояние шлюза: таймер, досрочная готовность, голосование, датчик. */
export const V1AirlockStateSchema = z
  .object({
    phase: z.literal('airlock'),
    remainingMs: z.number().int().nonnegative().max(600_000),
    /** Запрошена ли досрочная готовность. */
    earlyReadyRequested: z.boolean(),
    vote: V1AirlockVoteStateSchema,
    deactivationSensor: V1DeactivationSensorSchema,
  })
  .strict();
export type V1AirlockState = z.infer<typeof V1AirlockStateSchema>;

/**
 * Результат голосования в шлюзе.
 *
 * ПУБЛИЧНАЯ СХЕМА: ни `playerId`, ни имени, ни роли изгнанного. Уточнение к
 * наброску `NETWORK_PROTOCOL.md` §27.7: идентичность изгнанного не
 * передаётся в публичном результате — изгнанный получает **приватное**
 * уведомление (см. `V1EjectionNoticeSchema`).
 */
export const V1AirlockVoteResultSchema = z
  .object({
    outcome: z.enum(['passed', 'skipped', 'ejected']),
    /** Сколько участников изгнано (0 или 1). */
    ejectedCount: z.number().int().nonnegative().max(1),
  })
  .strict();
export type V1AirlockVoteResult = z.infer<typeof V1AirlockVoteResultSchema>;

/**
 * Приватное уведомление об изгнании — адресату изгнания.
 * Без идентификатора изгнанного и без раскрытия роли.
 */
export const V1EjectionNoticeSchema = z
  .object({
    reason: z.literal('voted_out'),
    observedAtMs: z.number().int().nonnegative().safe(),
  })
  .strict();
export type V1EjectionNotice = z.infer<typeof V1EjectionNoticeSchema>;

/** Причины окончания цикла. */
export const V1MatchEndReasonSchema = z.enum([
  'carrier_ejected',
  'contaminated_syringe_injected',
  'goal_unreachable',
  'two_clean_syringes_delivered',
  'all_traitors_ejected',
  'floors_exhausted',
]);
export type V1MatchEndReason = z.infer<typeof V1MatchEndReasonSchema>;

/**
 * Исход матча — серверный факт. Раскрывается в `postgame_reveal`.
 */
export const V1MatchResultSchema = z
  .object({
    outcome: z.enum(['civilians_win', 'civilians_lose']),
    reason: V1MatchEndReasonSchema,
    /** Сколько чистых шприцов донесено до финального этажа (0..2). */
    cleanSyringesDelivered: z.number().int().nonnegative().max(2),
  })
  .strict();
export type V1MatchResult = z.infer<typeof V1MatchResultSchema>;

/**
 * Догадка игрока в `postgame_guess`.
 *
 * ПРИВАТНО ДО РАСКРЫТИЯ: догадки сохраняются сервером и не показываются
 * другим игрокам до `postgame_reveal`.
 */
export const V1PostgameGuessSchema = z
  .object({
    carrierParticipantId: ParticipantId.optional(),
    traitorParticipantIds: z.array(ParticipantId).max(2).optional(),
    submittedAtMs: z.number().int().nonnegative().safe(),
  })
  .strict();
export type V1PostgameGuess = z.infer<typeof V1PostgameGuessSchema>;

/**
 * Виды ключевых событий хронологии матча.
 *
 * Кроме событий предметов и приборов (A3) сюда входят **жизненные** события
 * цикла, которые собирает автомат матча (A2): старт партии, переходы этажей,
 * эвакуация, срабатывание датчика дезактивации, выдача шприцов и завершение
 * матча. Набор расширен аддитивно — прежние значения не менялись.
 */
export const V1TimelineEventKindSchema = z.enum([
  'syringe_contaminated',
  'generator_sabotaged',
  'evidence_discarded',
  'player_ejected',
  'clean_syringe_delivered',
  'carrier_injected',
  'purifier_completed',
  'match_started',
  'floor_started',
  'evacuation_started',
  'deactivation_detected',
  'clean_syringes_issued',
  'match_ended',
]);
export type V1TimelineEventKind = z.infer<typeof V1TimelineEventKindSchema>;

/**
 * Событие хронологии: 4–6 ключевых событий цикла без технических полей.
 * Приватные сведения (результаты проверок Детектива, искажения Носителя) в
 * хронологию **не** попадают по умолчанию.
 */
export const V1TimelineEventSchema = z
  .object({
    timestampMs: z.number().int().nonnegative().safe(),
    kind: V1TimelineEventKindSchema,
    summary: z.string().min(1).max(240),
  })
  .strict();
export type V1TimelineEvent = z.infer<typeof V1TimelineEventSchema>;

/** Раскрытие ролей и хронологии в `postgame_reveal`. */
export const V1PostgameRevealSchema = z
  .object({
    result: V1MatchResultSchema,
    roles: z
      .array(
        z
          .object({
            participantId: ParticipantId,
            role: V1RoleSchema,
          })
          .strict(),
      )
      .min(1),
    timeline: z.array(V1TimelineEventSchema).min(4).max(6),
  })
  .strict();
export type V1PostgameReveal = z.infer<typeof V1PostgameRevealSchema>;

/** Привязка матча к его идентификатору (используется в клиентских командах). */
export const V1MatchRefSchema = z
  .object({
    matchId: MatchId,
  })
  .strict();
export type V1MatchRef = z.infer<typeof V1MatchRefSchema>;
