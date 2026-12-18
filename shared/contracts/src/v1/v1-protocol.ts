import { z } from 'zod';

import { EventId, MessageId, ObjectId, ParticipantId } from '../ids.js';

import { V1ActiveSlotSchema, V1InventorySchema } from './v1-inventory.js';
import {
  V1AirlockVoteResultSchema,
  V1MatchPhaseSchema,
  V1PostgameGuessSchema,
  V1PostgameRevealSchema,
} from './v1-match.js';
import {
  PerceptionActionLabelSubstitutionPayloadSchema,
  PerceptionTerminalDataShiftPayloadSchema,
} from './v1-perception.js';
import { V1ProtocolCardSchema, V1TerminalSummarySchema } from './v1-devices.js';
import { V1FloorGeometryEventSchema, V1MatchStateEventSchema } from './v1-views.js';
import { WsErrorPayloadSchema } from '../transport/realtime.js';

/**
 * Планируемые сообщения прототипа v1 (`docs/NETWORK_PROTOCOL.md` §27).
 *
 * ОТДЕЛЬНО ОТ АКТИВНОГО КАТАЛОГА P05-A. Схемы этого модуля **не** входят в
 * `WsEnvelopeSchema`: активный realtime-каталог (`connection:*`, `scene:input`,
 * `scene:keyframe`, `scene:delta`, …) не меняется, чтобы не сломать текущие
 * P05-A/P05-B тесты. Подключение v1-каталога к активному envelope — отдельная
 * задача (A2/A3).
 *
 * ОБЩИЕ ПРАВИЛА.
 *  1. Клиент присылает **намерение**, а не результат: прогресс, предмет,
 *     симптом и запись журнала считает сервер.
 *  2. `holdKind` — это намерение игрока; сервер решает, является ли оно
 *     легитимным действием или саботажом, **по правам и лимитам роли**.
 *     Клиент не может объявить себя предателем.
 *  3. Приватность соблюдается **до сериализации**: role-specific projection,
 *     а не фильтрация на клиенте.
 *  4. Все payload-схемы — `strict`.
 */

/** Намерение удержания: легитимное действие либо «грязное» инструментами Предателя. */
export const V1HoldKindSchema = z.enum([
  'repair_generator',
  'sabotage_generator',
  'purify_syringe',
  'inspect_trash_bin',
  'discard_evidence',
  'fake_task',
  'contaminate_syringe',
  'generic_task',
]);
export type V1HoldKind = z.infer<typeof V1HoldKindSchema>;

/** Причина отмены удержания. */
export const V1HoldCancelReasonSchema = z.enum(['released', 'moved_away', 'interrupted', 'server_rejected']);
export type V1HoldCancelReason = z.infer<typeof V1HoldCancelReasonSchema>;

// ---------------------------------------------------------------------------
// Клиентские команды
// ---------------------------------------------------------------------------

export const V1HoldStartCommandSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    holdKind: V1HoldKindSchema,
    clientSentAtMs: z.number().int().nonnegative().safe(),
  })
  .strict();
export type V1HoldStartCommand = z.infer<typeof V1HoldStartCommandSchema>;

export const V1HoldCancelCommandSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    reason: V1HoldCancelReasonSchema,
  })
  .strict();
export type V1HoldCancelCommand = z.infer<typeof V1HoldCancelCommandSchema>;

export const V1ItemPickupCommandSchema = z
  .object({
    objectId: ObjectId,
  })
  .strict();
export type V1ItemPickupCommand = z.infer<typeof V1ItemPickupCommandSchema>;

export const V1ItemTransferCommandSchema = z
  .object({
    targetParticipantId: ParticipantId,
    itemId: z.string().min(1).max(60),
  })
  .strict();
export type V1ItemTransferCommand = z.infer<typeof V1ItemTransferCommandSchema>;

/** Ответ получателя на двустороннюю передачу активного предмета. */
export const V1ItemTransferResponseCommandSchema = z
  .object({
    transferId: z.string().min(1).max(60),
    accept: z.boolean(),
  })
  .strict();
export type V1ItemTransferResponseCommand = z.infer<typeof V1ItemTransferResponseCommandSchema>;

/** Применение шприца из собственного активного слота к ближайшей цели. */
export const V1SyringeInjectCommandSchema = z
  .object({
    targetParticipantId: ParticipantId,
    syringeId: z.string().min(1).max(60),
  })
  .strict();
export type V1SyringeInjectCommand = z.infer<typeof V1SyringeInjectCommandSchema>;

export const V1ItemInsertCommandSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    itemId: z.string().min(1).max(60),
  })
  .strict();
export type V1ItemInsertCommand = z.infer<typeof V1ItemInsertCommandSchema>;

export const V1ScanStartCommandSchema = z
  .object({
    targetParticipantId: ParticipantId,
    anchorId: z.string().min(1).max(60),
  })
  .strict();
export type V1ScanStartCommand = z.infer<typeof V1ScanStartCommandSchema>;

export const V1TerminalReadCommandSchema = z
  .object({
    zoneId: z.string().min(1).max(60),
  })
  .strict();
export type V1TerminalReadCommand = z.infer<typeof V1TerminalReadCommandSchema>;

export const V1AirlockReadyCommandSchema = z
  .object({
    matchId: z.string().uuid(),
  })
  .strict();
export type V1AirlockReadyCommand = z.infer<typeof V1AirlockReadyCommandSchema>;

/**
 * Голосование в шлюзе: `skip` (пропустить) либо `eject` (изгнать одного
 * участника в наблюдатели **без раскрытия роли**).
 *
 * `targetParticipantId` — часть намерения (кого предлагают изгнать); он
 * **не** попадает в публичный результат голосования.
 */
export const V1AirlockVoteCommandSchema = z
  .object({
    matchId: z.string().uuid(),
    action: z.enum(['skip', 'eject']),
    targetParticipantId: ParticipantId.optional(),
  })
  .strict();
export type V1AirlockVoteCommand = z.infer<typeof V1AirlockVoteCommandSchema>;

export const V1PostgameGuessCommandSchema = z
  .object({
    guess: V1PostgameGuessSchema,
  })
  .strict();
export type V1PostgameGuessCommand = z.infer<typeof V1PostgameGuessCommandSchema>;

// ---------------------------------------------------------------------------
// Серверные события
// ---------------------------------------------------------------------------

export const V1HoldStateEventSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    progress01: z.number().finite().min(0).max(1),
    remainingMs: z.number().int().nonnegative().max(600_000),
    accepted: z.boolean(),
  })
  .strict();
export type V1HoldStateEvent = z.infer<typeof V1HoldStateEventSchema>;

export const V1HoldResultEventSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    outcome: z.enum(['completed', 'cancelled', 'rejected']),
    eventId: EventId.optional(),
  })
  .strict();
export type V1HoldResultEvent = z.infer<typeof V1HoldResultEventSchema>;

export const V1ItemAckEventSchema = z
  .object({
    itemId: z.string().min(1).max(60),
    outcome: z.enum(['picked_up', 'transferred', 'inserted', 'rejected']),
    activeSlot: V1ActiveSlotSchema,
    /** Только факт наличия скрытого слота; содержимое не передаётся. */
    hiddenSlotPresent: z.boolean(),
  })
  .strict();
export type V1ItemAckEvent = z.infer<typeof V1ItemAckEventSchema>;

/** Собственный инвентарь игрока. Признака заражения шприца здесь нет. */
export const V1ItemStateEventSchema = z
  .object({
    activeSlot: V1ActiveSlotSchema,
    hiddenSlotPresent: z.boolean(),
  })
  .strict();
export type V1ItemStateEvent = z.infer<typeof V1ItemStateEventSchema>;

export const V1ScanStateEventSchema = z
  .object({
    targetParticipantId: ParticipantId,
    progress01: z.number().finite().min(0).max(1),
    /** Видит ли цель уведомление о начале проверки. */
    targetNotified: z.boolean(),
  })
  .strict();
export type V1ScanStateEvent = z.infer<typeof V1ScanStateEventSchema>;

/**
 * Приватный результат проверки Детектива: только «остаточный химический фон»,
 * одинаковый для улики Предателя и для Носителя.
 */
export const V1ScanResultEventSchema = z
  .object({
    residue: z.enum(['residue_detected', 'no_residue']),
    cooldownRemainingMs: z.number().int().nonnegative().max(600_000),
  })
  .strict();
export type V1ScanResultEvent = z.infer<typeof V1ScanResultEventSchema>;

/** Приватное искажение восприятия (адресат — Носитель). */
export const V1PerceptionDistortionEventSchema = z.discriminatedUnion('kind', [
  z
    .object({
      distortionId: z.string().min(1).max(60),
      kind: z.literal('terminal_data_shift'),
      payload: PerceptionTerminalDataShiftPayloadSchema,
      expiresAtTick: z.number().int().nonnegative().nullable(),
    })
    .strict(),
  z
    .object({
      distortionId: z.string().min(1).max(60),
      kind: z.literal('action_label_substitution'),
      payload: PerceptionActionLabelSubstitutionPayloadSchema,
      expiresAtTick: z.number().int().nonnegative().nullable(),
    })
    .strict(),
]);
export type V1PerceptionDistortionEvent = z.infer<typeof V1PerceptionDistortionEventSchema>;

/** Безличная сводка информационного терминала. */
export const V1TerminalSummaryEventSchema = V1TerminalSummarySchema;
export type V1TerminalSummaryEvent = z.infer<typeof V1TerminalSummaryEventSchema>;

/** Приватная карточка протокола, выданная после завершения чтения стенда. */
export const V1ProtocolCardEventSchema = V1ProtocolCardSchema;
export type V1ProtocolCardEvent = z.infer<typeof V1ProtocolCardEventSchema>;

export const V1InjectionResultEventSchema = z
  .object({
    outcome: z.enum(['injected', 'rejected']),
    reason: z.string().min(1).max(120).optional(),
  })
  .strict();
export type V1InjectionResultEvent = z.infer<typeof V1InjectionResultEventSchema>;

export const V1MatchErrorEventSchema = WsErrorPayloadSchema;
export type V1MatchErrorEvent = z.infer<typeof V1MatchErrorEventSchema>;

export const V1AirlockStateEventSchema = z
  .object({
    phase: V1MatchPhaseSchema,
    remainingMs: z.number().int().nonnegative().max(600_000),
    votes: z.number().int().nonnegative().max(16),
    eligibleActions: z.array(z.enum(['skip', 'eject'])).min(1),
    /** Датчик дезактивации: общее предупреждение без имени. */
    evidenceDetected: z.boolean(),
  })
  .strict();
export type V1AirlockStateEvent = z.infer<typeof V1AirlockStateEventSchema>;

export const V1AirlockResultEventSchema = V1AirlockVoteResultSchema;
export type V1AirlockResultEvent = z.infer<typeof V1AirlockResultEventSchema>;

export const V1PostgameGuessAckEventSchema = z
  .object({
    accepted: z.boolean(),
  })
  .strict();
export type V1PostgameGuessAckEvent = z.infer<typeof V1PostgameGuessAckEventSchema>;

export const V1PostgameRevealEventSchema = V1PostgameRevealSchema;
export type V1PostgameRevealEvent = z.infer<typeof V1PostgameRevealEventSchema>;

// ---------------------------------------------------------------------------
// Конверты v1
// ---------------------------------------------------------------------------

/** Полезные нагрузки клиентских команд v1. */
export const V1ClientPayloadSchemas = {
  'scene:hold:start': V1HoldStartCommandSchema,
  'scene:hold:cancel': V1HoldCancelCommandSchema,
  'scene:item:pickup': V1ItemPickupCommandSchema,
  'scene:item:transfer': V1ItemTransferCommandSchema,
  'scene:item:transfer:respond': V1ItemTransferResponseCommandSchema,
  'scene:syringe:inject': V1SyringeInjectCommandSchema,
  'scene:item:insert': V1ItemInsertCommandSchema,
  'scene:scan:start': V1ScanStartCommandSchema,
  'scene:terminal:read': V1TerminalReadCommandSchema,
  'match:airlock:ready': V1AirlockReadyCommandSchema,
  'match:airlock:vote': V1AirlockVoteCommandSchema,
  'match:postgame:guess': V1PostgameGuessCommandSchema,
} as const;

/** Полезные нагрузки серверных событий v1. */
export const V1ServerPayloadSchemas = {
  'scene:hold:state': V1HoldStateEventSchema,
  'scene:hold:result': V1HoldResultEventSchema,
  'scene:item:ack': V1ItemAckEventSchema,
  'scene:item:state': V1ItemStateEventSchema,
  'scene:scan:state': V1ScanStateEventSchema,
  'scene:scan:result': V1ScanResultEventSchema,
  'scene:perception:distort': V1PerceptionDistortionEventSchema,
  'scene:terminal:summary': V1TerminalSummaryEventSchema,
  'scene:protocol:card': V1ProtocolCardEventSchema,
  'scene:syringe:result': V1InjectionResultEventSchema,
  'match:v1:state': V1MatchStateEventSchema,
  'match:v1:floor': V1FloorGeometryEventSchema,
  'match:v1:error': V1MatchErrorEventSchema,
  'match:airlock:state': V1AirlockStateEventSchema,
  'match:airlock:result': V1AirlockResultEventSchema,
  'match:postgame:guess:ack': V1PostgameGuessAckEventSchema,
  'match:postgame:reveal': V1PostgameRevealEventSchema,
} as const;

export type V1ClientMessageType = keyof typeof V1ClientPayloadSchemas;
export type V1ServerMessageType = keyof typeof V1ServerPayloadSchemas;
export const V1_CLIENT_MESSAGE_TYPES = Object.freeze(Object.keys(V1ClientPayloadSchemas) as V1ClientMessageType[]);
export const V1_SERVER_MESSAGE_TYPES = Object.freeze(Object.keys(V1ServerPayloadSchemas) as V1ServerMessageType[]);

const v1EnvelopeMetadata = {
  protocolVersion: z.literal('v1'),
  schemaVersion: z.literal(1),
  messageId: MessageId,
} as const;

function v1Envelope<TType extends string, TPayload extends z.ZodTypeAny>(type: TType, payload: TPayload) {
  return z.object({ ...v1EnvelopeMetadata, type: z.literal(type), payload }).strict();
}

/** Конверт клиентской команды v1 (отдельный от активного `WsClientEnvelope`). */
export const V1ClientEnvelopeSchema = z.discriminatedUnion('type', [
  v1Envelope('scene:hold:start', V1ClientPayloadSchemas['scene:hold:start']),
  v1Envelope('scene:hold:cancel', V1ClientPayloadSchemas['scene:hold:cancel']),
  v1Envelope('scene:item:pickup', V1ClientPayloadSchemas['scene:item:pickup']),
  v1Envelope('scene:item:transfer', V1ClientPayloadSchemas['scene:item:transfer']),
  v1Envelope('scene:item:transfer:respond', V1ClientPayloadSchemas['scene:item:transfer:respond']),
  v1Envelope('scene:syringe:inject', V1ClientPayloadSchemas['scene:syringe:inject']),
  v1Envelope('scene:item:insert', V1ClientPayloadSchemas['scene:item:insert']),
  v1Envelope('scene:scan:start', V1ClientPayloadSchemas['scene:scan:start']),
  v1Envelope('scene:terminal:read', V1ClientPayloadSchemas['scene:terminal:read']),
  v1Envelope('match:airlock:ready', V1ClientPayloadSchemas['match:airlock:ready']),
  v1Envelope('match:airlock:vote', V1ClientPayloadSchemas['match:airlock:vote']),
  v1Envelope('match:postgame:guess', V1ClientPayloadSchemas['match:postgame:guess']),
]);
export type V1ClientEnvelope = z.infer<typeof V1ClientEnvelopeSchema>;

/** Конверт серверного события v1 (отдельный от активного `WsServerEnvelope`). */
export const V1ServerEnvelopeSchema = z.discriminatedUnion('type', [
  v1Envelope('scene:hold:state', V1ServerPayloadSchemas['scene:hold:state']),
  v1Envelope('scene:hold:result', V1ServerPayloadSchemas['scene:hold:result']),
  v1Envelope('scene:item:ack', V1ServerPayloadSchemas['scene:item:ack']),
  v1Envelope('scene:item:state', V1ServerPayloadSchemas['scene:item:state']),
  v1Envelope('scene:scan:state', V1ServerPayloadSchemas['scene:scan:state']),
  v1Envelope('scene:scan:result', V1ServerPayloadSchemas['scene:scan:result']),
  v1Envelope('scene:perception:distort', V1ServerPayloadSchemas['scene:perception:distort']),
  v1Envelope('scene:terminal:summary', V1ServerPayloadSchemas['scene:terminal:summary']),
  v1Envelope('scene:protocol:card', V1ServerPayloadSchemas['scene:protocol:card']),
  v1Envelope('scene:syringe:result', V1ServerPayloadSchemas['scene:syringe:result']),
  v1Envelope('match:v1:state', V1ServerPayloadSchemas['match:v1:state']),
  v1Envelope('match:v1:floor', V1ServerPayloadSchemas['match:v1:floor']),
  v1Envelope('match:v1:error', V1ServerPayloadSchemas['match:v1:error']),
  v1Envelope('match:airlock:state', V1ServerPayloadSchemas['match:airlock:state']),
  v1Envelope('match:airlock:result', V1ServerPayloadSchemas['match:airlock:result']),
  v1Envelope('match:postgame:guess:ack', V1ServerPayloadSchemas['match:postgame:guess:ack']),
  v1Envelope('match:postgame:reveal', V1ServerPayloadSchemas['match:postgame:reveal']),
]);
export type V1ServerEnvelope = z.infer<typeof V1ServerEnvelopeSchema>;

/** Полный конверт v1 (клиент + сервер) — только для документации и тестов. */
export const V1EnvelopeSchema = z.discriminatedUnion('type', [
  ...V1ClientEnvelopeSchema.options,
  ...V1ServerEnvelopeSchema.options,
]);
export type V1Envelope = z.infer<typeof V1EnvelopeSchema>;

/** Инвентарь игрока целиком (приватное сведение; для серверных проекций). */
export const V1PlayerInventoryProjectionSchema = V1InventorySchema;
export type V1PlayerInventoryProjection = z.infer<typeof V1PlayerInventoryProjectionSchema>;
