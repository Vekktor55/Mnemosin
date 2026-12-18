import { z } from 'zod';

import { ParticipantId } from '../ids.js';

/**
 * Роли и приватные проверки прототипа v1 (`docs/GAME_DESIGN_V1.md` §3).
 *
 * АСИММЕТРИЧНАЯ АМНЕЗИЯ. Никто не начинает партию с полной картиной:
 *  - Мирный не знает ни своей, ни чужих ролей;
 *  - Детектив открывает роль на 1-м этаже через 1–2 личные карточки протокола;
 *  - Носитель осознаёт роль к 2–3 этажу;
 *  - Осознанный предатель (1–2) знает роль с начала или через 15–20 сек.
 *
 * ПРИВАТНОСТЬ. Схемы этого модуля — **приватные** сведения игрока: они
 * передаются только своему адресату. Роль **никогда** не попадает в общую
 * сцену или чужую PlayerProjection.
 *
 * ИНВАРИАНТ «БЕЗЛИЧНОСТИ». Приватный результат контактной проверки фиксирует
 * только «остаточный химический фон», который **одинаков** срабатывает и на
 * остаточную улику Предателя, и на Носителя: по одному фону вычислить, кто
 * перед Детективом, невозможно — это и есть содержание дедукции.
 */

/** Роли прототипа v1. */
export const V1RoleSchema = z.enum(['civilian', 'detective', 'carrier', 'traitor']);
export type V1Role = z.infer<typeof V1RoleSchema>;

/**
 * Ролевой состав партии. Один Носитель на матч — иначе «вычислить Носителя»
 * теряет смысл; Предателей 1–2.
 */
export const V1RoleTableSchema = z
  .object({
    civilians: z.number().int().nonnegative().max(16),
    detectives: z.number().int().nonnegative().max(2),
    carriers: z.literal(1),
    traitors: z.number().int().nonnegative().max(2),
  })
  .strict();
export type V1RoleTable = z.infer<typeof V1RoleTableSchema>;

/**
 * Приватное состояние роли игрока (видно только самому игроку).
 */
export const V1RoleStateSchema = z
  .object({
    participantId: ParticipantId,
    role: V1RoleSchema,
    /** Знает ли игрок свою роль на текущем этаже (асимметричная амнезия). */
    roleKnown: z.boolean(),
    /** Этаж, на котором роль была раскрыта игроку; `null` — ещё не раскрыта. */
    roleRevealedAtFloorIndex: z.number().int().positive().nullable(),
    /** Идентификаторы выданных личных карточек протокола. */
    revealedCardIds: z.array(z.string().min(1).max(60)).max(8),
  })
  .strict();
export type V1RoleState = z.infer<typeof V1RoleStateSchema>;

/**
 * Состояние контактных проверок Детектива за этаж: лимит 1–2 проверки и
 * кулдаун между ними (точные значения — PROTOTYPE-ONLY, см. V1-02).
 */
export const V1DetectiveScanStateSchema = z
  .object({
    scansUsedThisFloor: z.number().int().nonnegative().max(4),
    maxScansPerFloor: z.number().int().positive().max(4),
    cooldownRemainingMs: z.number().int().nonnegative().max(600_000),
    lastScanFloorIndex: z.number().int().positive().nullable(),
  })
  .strict();
export type V1DetectiveScanState = z.infer<typeof V1DetectiveScanStateSchema>;

/**
 * Приватный результат контактной проверки — **только** Детективу.
 *
 * Внимание: в схеме **нет** поля роли цели. `residue` одинаков для остаточной
 * улики Предателя и для Носителя, поэтому протокол физически не различает их.
 */
export const V1DetectiveScanResultSchema = z
  .object({
    scanId: z.string().min(1).max(60),
    targetParticipantId: ParticipantId,
    /** Остаточный химический фон: одинаков для улики Предателя и Носителя. */
    residue: z.enum(['residue_detected', 'no_residue']),
    cooldownRemainingMs: z.number().int().nonnegative().max(600_000),
    checkedAtMs: z.number().int().nonnegative().safe(),
  })
  .strict();
export type V1DetectiveScanResult = z.infer<typeof V1DetectiveScanResultSchema>;

/**
 * Уведомление цели о начале проверки: цель **видит**, что её проверяют, и
 * может уйти. Роль проверяющего в уведомлении не раскрывается.
 */
export const V1ScanTargetNotificationSchema = z
  .object({
    scanId: z.string().min(1).max(60),
    startedAtMs: z.number().int().nonnegative().safe(),
  })
  .strict();
export type V1ScanTargetNotification = z.infer<typeof V1ScanTargetNotificationSchema>;
