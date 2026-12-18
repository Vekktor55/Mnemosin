import { z } from 'zod';

import { FloorAnchorSchema, FloorZoneSchema } from '../floor-manifest.js';
import { MatchId, ParticipantId } from '../ids.js';

import { V1AirlockStateSchema, V1MatchPhaseSchema, V1MatchResultSchema, V1TimelineEventSchema } from './v1-match.js';
import { V1TerminalSummarySchema } from './v1-devices.js';
import { V1ActiveSlotSchema, V1HiddenSlotSchema, V1ItemTransferStateSchema } from './v1-inventory.js';
import { V1DetectiveScanResultSchema, V1RoleSchema } from './v1-roles.js';

/**
 * Транспортные DTO проекций A4.
 *
 * Эти схемы повторяют форму чистых проекций `buildPublicView`,
 * `buildPlayerView` и `buildObserverView`, но живут в contracts, чтобы WS-клиент
 * валидировал пакеты без импорта серверного core. Приватность обеспечивается до
 * сериализации: публичная схема не содержит ролей, инвентаря или искажений.
 */
export const V1PublicParticipantViewSchema = z
  .object({
    participantId: ParticipantId,
    status: z.enum(['active', 'observer']),
  })
  .strict();
export type V1PublicParticipantView = z.infer<typeof V1PublicParticipantViewSchema>;

export const V1PublicHoldViewSchema = z
  .object({
    participantId: ParticipantId,
    anchorId: z.string().min(1).max(60),
    progress01: z.number().finite().min(0).max(1),
    remainingMs: z.number().int().nonnegative().max(600_000),
  })
  .strict();

export const V1PublicDeviceViewSchema = z
  .object({
    generator: z
      .object({
        anchorId: z.string().min(1).max(60),
        status: z.enum(['online', 'sabotaged']),
      })
      .strict()
      .nullable(),
    purifier: z
      .object({
        anchorId: z.string().min(1).max(60),
        status: z.enum(['idle', 'purifying', 'paused_no_power', 'completed']),
        progressMs: z.number().int().nonnegative().max(600_000),
      })
      .strict(),
  })
  .strict();

export const V1PublicViewSchema = z
  .object({
    phase: V1MatchPhaseSchema,
    currentFloorIndex: z.number().int().positive(),
    totalFloors: z.number().int().min(3).max(5),
    participants: z.array(V1PublicParticipantViewSchema).max(16),
    holds: z.array(V1PublicHoldViewSchema).max(16),
    devices: V1PublicDeviceViewSchema,
    terminal: V1TerminalSummarySchema.nullable(),
    result: V1MatchResultSchema.nullable(),
    timeline: z.array(V1TimelineEventSchema).max(6),
  })
  .strict();
export type V1PublicView = z.infer<typeof V1PublicViewSchema>;

export const V1PlayerViewSchema = z
  .object({
    participantId: ParticipantId,
    phase: V1MatchPhaseSchema,
    role: V1RoleSchema.nullable(),
    roleKnown: z.boolean(),
    activeSlot: V1ActiveSlotSchema,
    hiddenSlot: V1HiddenSlotSchema,
    symptomsActive: z.boolean(),
    anchorLabels: z.record(z.string().min(1).max(60), z.string().min(1).max(120)),
    scanResults: z.array(V1DetectiveScanResultSchema).max(32),
  })
  .strict();
export type V1PlayerView = z.infer<typeof V1PlayerViewSchema>;

export const V1ObserverViewSchema = z
  .object({
    participantId: ParticipantId,
    phase: V1MatchPhaseSchema,
    role: V1RoleSchema.nullable(),
    roleKnown: z.boolean(),
    public: V1PublicViewSchema,
  })
  .strict();
export type V1ObserverView = z.infer<typeof V1ObserverViewSchema>;

/** Собственное удержание; вид действия не добавляется в публичную проекцию. */
export const V1OwnHoldViewSchema = z
  .object({
    anchorId: z.string().min(1).max(60),
    actionLabel: z.string().min(1).max(120),
    progress01: z.number().finite().min(0).max(1),
    remainingMs: z.number().int().nonnegative().max(600_000),
  })
  .strict();
export type V1OwnHoldView = z.infer<typeof V1OwnHoldViewSchema>;

/** Собственная контактная проверка Детектива. */
export const V1OwnScanViewSchema = z
  .object({
    targetParticipantId: ParticipantId,
    progress01: z.number().finite().min(0).max(1),
    remainingMs: z.number().int().nonnegative().max(600_000),
  })
  .strict();
export type V1OwnScanView = z.infer<typeof V1OwnScanViewSchema>;

export const V1RealtimePlayerViewSchema = V1PlayerViewSchema.extend({
  hold: V1OwnHoldViewSchema.nullable(),
  scan: V1OwnScanViewSchema.nullable(),
  /** Только предложение, адресованное этому игроку. */
  incomingTransfer: V1ItemTransferStateSchema.nullable(),
}).strict();
export type V1RealtimePlayerView = z.infer<typeof V1RealtimePlayerViewSchema>;

/** Статическая геометрия этажа: отправляется один раз при attach и при смене этажа. */
export const V1FloorGeometryEventSchema = z
  .object({
    matchId: MatchId,
    floorIndex: z.number().int().positive(),
    /** Публичная геометрия взаимодействия, без серверного состояния предметов. */
    anchors: z.array(FloorAnchorSchema).max(256),
    /** Публичные зоны нужны для адресации безличной сводки терминала. */
    zones: z.array(FloorZoneSchema).min(1).max(64),
  })
  .strict();
export type V1FloorGeometryEvent = z.infer<typeof V1FloorGeometryEventSchema>;

/** Персональный снапшот: ровно один из playerView/observerView заполнен. */
export const V1MatchStateEventSchema = z
  .object({
    matchId: MatchId,
    serverNowMs: z.number().int().nonnegative().safe(),
    publicView: V1PublicViewSchema,
    playerView: V1RealtimePlayerViewSchema.nullable(),
    observerView: V1ObserverViewSchema.nullable(),
    airlock: V1AirlockStateSchema.nullable(),
  })
  .strict();
export type V1MatchStateEvent = z.infer<typeof V1MatchStateEventSchema>;
