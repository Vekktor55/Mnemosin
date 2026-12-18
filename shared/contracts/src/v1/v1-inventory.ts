import { z } from 'zod';

import { ParticipantId } from '../ids.js';

/**
 * Инвентарь, шприцы и нейтрализатор прототипа v1
 * (`docs/GAME_DESIGN_V1.md` §4–§5, `docs/WORLD_SIMULATION.md` §21.2–§21.4).
 *
 * ИНВАРИАНТ СЛОТОВ. Ровно **один активный слот** (шприц / предмет задачи /
 * флакон нейтрализатора) и **один скрытый слот улики** (остаточная капсула
 * Предателя). Шприц занимает активный слот, поэтому одновременно нести
 * шприц и тяжёлый предмет задачи нельзя — это естественно стимулирует
 * передавать шприцы между игроками.
 *
 * ПРИВАТНОСТЬ. Скрытый слот виден **только владельцу** и только как факт
 * наличия; содержимое другим игрокам не передаётся. Заражение шприца —
 * приватный факт: в сетевых полях его нет вовсе (см. `v1-protocol.ts`).
 */

/** Активный слот инвентаря. */
export const V1ActiveSlotSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('empty') }).strict(),
  z
    .object({
      kind: z.literal('syringe'),
      syringeId: z.string().min(1).max(60),
    })
    .strict(),
  z
    .object({
      kind: z.literal('task_item'),
      itemId: z.string().min(1).max(60),
      taskId: z.string().min(1).max(60).optional(),
    })
    .strict(),
  z
    .object({
      kind: z.literal('neutralizer'),
      neutralizerId: z.string().min(1).max(60),
    })
    .strict(),
]);
export type V1ActiveSlot = z.infer<typeof V1ActiveSlotSchema>;

/** Скрытый слот улики. */
export const V1HiddenSlotSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('empty') }).strict(),
  z
    .object({
      kind: z.literal('evidence_capsule'),
      evidenceId: z.string().min(1).max(60),
      acquiredAtMs: z.number().int().nonnegative().safe(),
    })
    .strict(),
]);
export type V1HiddenSlot = z.infer<typeof V1HiddenSlotSchema>;

/** Инвентарь игрока: один активный слот + один скрытый слот улики. */
export const V1InventorySchema = z
  .object({
    activeSlot: V1ActiveSlotSchema,
    hiddenSlot: V1HiddenSlotSchema,
  })
  .strict();
export type V1Inventory = z.infer<typeof V1InventorySchema>;

/** Признак заражения шприца. */
export const V1SyringeContaminationSchema = z.enum(['clean', 'contaminated']);
export type V1SyringeContamination = z.infer<typeof V1SyringeContaminationSchema>;

/**
 * Отложенные симптомы заражения: срабатывают через 45–60 сек **или** на
 * следующем этаже — что наступит раньше (PROTOTYPE-ONLY).
 */
export const V1SyringeSymptomSchema = z
  .object({
    active: z.boolean(),
    dueAtMs: z.number().int().nonnegative().safe().nullable(),
    nextFloorIndex: z.number().int().positive().nullable(),
  })
  .strict();
export type V1SyringeSymptom = z.infer<typeof V1SyringeSymptomSchema>;

/**
 * Состояние шприца (приватный серверный факт): чистый или заражённый, с
 * отложенными симптомами; привязан к носителю либо к слоту установки очистки.
 */
export const V1SyringeStateSchema = z
  .object({
    syringeId: z.string().min(1).max(60),
    contamination: V1SyringeContaminationSchema,
    symptom: V1SyringeSymptomSchema.nullable(),
    /** Кто несёт шприц сейчас; `null` — лежит в мире. */
    holderParticipantId: ParticipantId.nullable(),
    /** Слот установки очистки, если шприц загружен в установку. */
    purifierSlotId: z.string().min(1).max(60).nullable(),
  })
  .strict();
export type V1SyringeState = z.infer<typeof V1SyringeStateSchema>;

/**
 * Флакон нейтрализатора. Очистка **без крафта**; флакон одноразовый
 * (одна очистка — один флакон).
 */
export const V1NeutralizerStateSchema = z
  .object({
    neutralizerId: z.string().min(1).max(60),
    consumed: z.boolean(),
    remainingUses: z.number().int().nonnegative().max(1),
  })
  .strict();
export type V1NeutralizerState = z.infer<typeof V1NeutralizerStateSchema>;

/**
 * Передача активного предмета между игроками — двустороннее действие:
 * получатель подтверждает подбор либо отказывается.
 */
export const V1ItemTransferStateSchema = z
  .object({
    transferId: z.string().min(1).max(60),
    itemId: z.string().min(1).max(60),
    fromParticipantId: ParticipantId,
    toParticipantId: ParticipantId,
    status: z.enum(['pending', 'accepted', 'rejected']),
    requestedAtMs: z.number().int().nonnegative().safe(),
  })
  .strict();
export type V1ItemTransferState = z.infer<typeof V1ItemTransferStateSchema>;
