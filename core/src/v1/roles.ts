import type { ParticipantId, V1DetectiveScanResult, V1Role } from '@mnemosin/contracts';

import type {
  V1MechanicsConfig,
  V1MechanicsPlayer,
  V1MechanicsWorldState,
  V1RoleAssignment,
  V1ScanCompletion,
} from './types.js';

/**
 * Роли, асимметричная амнезия и контактная проверка Детектива
 * (`docs/GAME_DESIGN_V1.md` §3, `docs/WORLD_SIMULATION.md` §21.1).
 *
 * ПРИВАТНОСТЬ. Роль игрока — приватный факт: она никогда не попадает в
 * публичную проекцию. Результат контактной проверки фиксирует **только**
 * «остаточный химический фон», который одинаков для остаточной улики
 * Предателя и для Носителя, — по одному фону вычислить, кто перед
 * Детективом, невозможно.
 */

/** Шансы ролей для составов меньше 6 игроков — PROTOTYPE-ONLY. */
const TRAITORS_FOR_FULL_LOBBY = 2;
const TRAITORS_FOR_SMALL_LOBBY = 1;
const DETECTIVES_MIN_PLAYERS = 4;

/**
 * Детерминированное распределение ролей.
 *
 * Состав: 1 Носитель, 1–2 Предателя, 1 Детектив, остальные — Мирные.
 * Порядок определяется **инжектируемым** RNG: один и тот же seed и тот же
 * генератор всегда дают одну и ту же расстановку.
 */
export function assignV1Roles(participantIds: readonly ParticipantId[], rng: () => number): V1RoleAssignment {
  if (participantIds.length < 2) {
    throw new Error('assignV1Roles: требуется минимум 2 участника');
  }
  const shuffled = shuffle([...participantIds], rng);
  const carrier = shuffled[0]!;
  const traitorCount = shuffled.length >= 6 ? TRAITORS_FOR_FULL_LOBBY : TRAITORS_FOR_SMALL_LOBBY;
  const traitors = shuffled.slice(1, 1 + traitorCount);
  const detectiveCount = shuffled.length >= DETECTIVES_MIN_PLAYERS ? 1 : 0;
  const detectives = shuffled.slice(1 + traitorCount, 1 + traitorCount + detectiveCount);

  const roles = new Map<ParticipantId, V1Role>();
  for (const id of participantIds) roles.set(id, 'civilian');
  roles.set(carrier, 'carrier');
  for (const id of traitors) roles.set(id, 'traitor');
  for (const id of detectives) roles.set(id, 'detective');

  return {
    roles,
    civilians: participantIds.length - 1 - traitorCount - detectiveCount,
    detectives: detectiveCount,
    carriers: 1,
    traitors: traitorCount,
  };
}

/** Детерминированная перетасовка Фишера–Йетса на инжектируемом RNG. */
function shuffle<T>(items: readonly T[], rng: () => number): T[] {
  const result = [...items];
  for (let i = result.length - 1; i > 0; i -= 1) {
    const j = Math.floor(clamp01(rng()) * (i + 1));
    const a = result[i]!;
    const b = result[j]!;
    result[i] = b;
    result[j] = a;
  }
  return result;
}

function clamp01(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return 0;
  if (value >= 1) return 0.999999999;
  return value;
}

/**
 * Продвижение осознания роли при переходе на этаж (асимметричная амнезия).
 *
 * - Предатель знает роль **со старта**;
 * - Детектив открывает роль на **1-м** этаже (через карточки протокола);
 * - Носитель осознаёт роль к **2-му** этажу;
 * - Мирный не узнаёт свою роль никогда.
 */
export function advanceRoleAwareness(player: V1MechanicsPlayer, floorIndex: number): boolean {
  if (player.role === 'traitor') {
    if (!player.roleKnown) {
      player.roleKnown = true;
      player.roleRevealedAtFloorIndex = floorIndex;
      return true;
    }
    return false;
  }
  if (player.role === 'detective' && floorIndex >= 1 && !player.roleKnown) {
    player.roleKnown = true;
    player.roleRevealedAtFloorIndex = 1;
    return true;
  }
  if (player.role === 'carrier' && floorIndex >= 2 && !player.roleKnown) {
    player.roleKnown = true;
    player.roleRevealedAtFloorIndex = floorIndex;
    return true;
  }
  return false;
}

/** Расстояние между игроками в клетках (G2 — непрерывные координаты). */
export function distanceCells(
  a: { readonly x: number; readonly y: number },
  b: { readonly x: number; readonly y: number },
): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/**
 * Начать контактную проверку.
 *
 * Проверка — **публичное действие**: цель получает уведомление и может
 * отбежать (прервать проверку, выйдя из радиуса). Результат — приватный.
 */
export function startDetectiveScan(
  world: V1MechanicsWorldState,
  detectiveParticipantId: ParticipantId,
  targetParticipantId: ParticipantId,
  nowMs: number,
  config: V1MechanicsConfig,
  idGenerator: () => string,
): { readonly accepted: boolean; readonly reason?: string } {
  const detective = world.players.get(detectiveParticipantId);
  const target = world.players.get(targetParticipantId);
  if (detective === undefined || target === undefined) {
    return { accepted: false, reason: 'unknown_participant' };
  }
  if (detective.role !== 'detective') {
    return { accepted: false, reason: 'not_a_detective' };
  }
  if (detective.status !== 'active' || target.status !== 'active') {
    return { accepted: false, reason: 'participant_not_active' };
  }
  const scanState = scanStateFor(world, detectiveParticipantId, config);
  if (scanState.scansUsedThisFloor >= scanState.maxScansPerFloor) {
    return { accepted: false, reason: 'scan_limit_reached' };
  }
  if (scanState.cooldownRemainingMs > 0) {
    return { accepted: false, reason: 'scan_cooldown' };
  }
  if (distanceCells(detective.position, target.position) > config.detectiveScanRadiusCells) {
    return { accepted: false, reason: 'out_of_contact_range' };
  }
  const scanId = idGenerator();
  world.scans.set(scanId, {
    scanId,
    detectiveParticipantId,
    targetParticipantId,
    startedAtMs: nowMs,
    durationMs: config.detectiveScanHoldMs,
    elapsedMs: 0,
    cancelled: false,
  });
  return { accepted: true };
}

/**
 * Продвижение проверок: отмена при отбегании цели или завершение по таймеру.
 *
 * Возвращает **приватные** результаты завершённых проверок — только для
 * вызывающего Детектива.
 */
export function tickDetectiveScans(
  world: V1MechanicsWorldState,
  nowMs: number,
  config: V1MechanicsConfig,
): readonly V1ScanCompletion[] {
  const completions: V1ScanCompletion[] = [];
  for (const scan of world.scans.values()) {
    if (scan.cancelled) continue;
    const detective = world.players.get(scan.detectiveParticipantId);
    const target = world.players.get(scan.targetParticipantId);
    if (detective === undefined || target === undefined) {
      scan.cancelled = true;
      continue;
    }
    if (distanceCells(detective.position, target.position) > config.detectiveScanRadiusCells) {
      scan.cancelled = true;
      continue;
    }
    scan.elapsedMs = Math.max(0, nowMs - scan.startedAtMs);
    if (scan.elapsedMs < scan.durationMs) continue;

    const state = scanStateFor(world, scan.detectiveParticipantId, config);
    state.scansUsedThisFloor += 1;
    state.cooldownRemainingMs = config.detectiveScanCooldownMs;
    state.lastScanFloorIndex = world.currentFloorIndex;

    const residueDetected = target.inventory.hiddenSlot.kind === 'evidence_capsule' || target.role === 'carrier';
    const result: V1DetectiveScanResult = {
      scanId: scan.scanId,
      targetParticipantId: scan.targetParticipantId,
      residue: residueDetected ? 'residue_detected' : 'no_residue',
      cooldownRemainingMs: state.cooldownRemainingMs,
      checkedAtMs: nowMs,
    };
    world.scans.delete(scan.scanId);
    completions.push({
      scanId: scan.scanId,
      detectiveParticipantId: scan.detectiveParticipantId,
      targetParticipantId: scan.targetParticipantId,
      result,
    });
  }
  return completions;
}

/** Уменьшение кулдауна проверок (на каждом тике). */
export function tickScanCooldowns(world: V1MechanicsWorldState, elapsedMs: number): void {
  for (const state of world.scanStateByDetective.values()) {
    if (state.cooldownRemainingMs > 0) {
      state.cooldownRemainingMs = Math.max(0, state.cooldownRemainingMs - elapsedMs);
    }
  }
}

/** Сброс счётчиков проверок при смене этажа. */
export function resetScanCountersForFloor(world: V1MechanicsWorldState): void {
  for (const [detectiveId, state] of world.scanStateByDetective) {
    world.scanStateByDetective.set(detectiveId, {
      ...state,
      scansUsedThisFloor: 0,
      cooldownRemainingMs: 0,
      lastScanFloorIndex: null,
    });
  }
}

function scanStateFor(
  world: V1MechanicsWorldState,
  detectiveParticipantId: ParticipantId,
  config: V1MechanicsConfig,
): {
  scansUsedThisFloor: number;
  maxScansPerFloor: number;
  cooldownRemainingMs: number;
  lastScanFloorIndex: number | null;
} {
  const existing = world.scanStateByDetective.get(detectiveParticipantId);
  if (existing !== undefined) return existing;
  const created = {
    scansUsedThisFloor: 0,
    maxScansPerFloor: config.detectiveMaxScansPerFloor,
    cooldownRemainingMs: 0,
    lastScanFloorIndex: null,
  };
  world.scanStateByDetective.set(detectiveParticipantId, created);
  return created;
}
