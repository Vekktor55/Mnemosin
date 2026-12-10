import type {
  FloorManifest,
  ParticipantId,
  V1TerminalEventKind,
  V1TerminalLogEntry,
  V1TerminalSummary,
  V1TerminalZoneSummary,
} from '@mnemosin/contracts';

import type { V1MechanicsConfig, V1MechanicsWorldState } from './types.js';

/**
 * Генератор, урна и Информационный терминал прототипа v1
 * (`docs/GAME_DESIGN_V1.md` §6–§7, `docs/WORLD_SIMULATION.md` §21.5–§21.6).
 *
 * ИНВАРИАНТ БЕЗЛИЧНОСТИ. Сводка и журнал терминала **не содержат** ни имён,
 * ни `playerId`, ни ролей. Запись урны **одинакова** для проверки мирным и
 * для сброса улики Предателем — отличить их по журналу невозможно.
 */

/** Даёт ли генератор питание (свет, терминал, очистка). */
export function generatorPowered(world: V1MechanicsWorldState): boolean {
  return world.generator.status === 'online';
}

/**
 * Саботаж генератора Предателем.
 *
 * Отключает питание света, гасит Информационный терминал и ставит очистку на
 * паузу. Кулдаун после починки — 50–60 с (PROTOTYPE-ONLY).
 */
export function sabotageGenerator(
  world: V1MechanicsWorldState,
  traitorParticipantId: ParticipantId,
  nowMs: number,
): { readonly ok: boolean; readonly reason?: string } {
  const traitor = world.players.get(traitorParticipantId);
  if (traitor === undefined) return { ok: false, reason: 'unknown_participant' };
  if (traitor.role !== 'traitor') return { ok: false, reason: 'not_a_traitor' };
  if (traitor.status !== 'active') return { ok: false, reason: 'participant_not_active' };
  if (world.generator.status === 'sabotaged') return { ok: false, reason: 'already_sabotaged' };
  if (world.generator.sabotageCooldownRemainingMs > 0) {
    return { ok: false, reason: 'sabotage_cooldown' };
  }
  world.generator.status = 'sabotaged';
  world.generator.sabotagedAtFloorIndex = world.currentFloorIndex;
  void nowMs;
  return { ok: true };
}

/**
 * Ремонт генератора.
 *
 * Чинить может любой активный игрок, **кроме** носителя шприца: активный
 * слот занят — руки заняты (правило инвентаря).
 */
export function repairGenerator(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  nowMs: number,
  sabotageCooldownMs: number,
): { readonly ok: boolean; readonly reason?: string } {
  const player = world.players.get(participantId);
  if (player === undefined) return { ok: false, reason: 'unknown_participant' };
  if (player.status !== 'active') return { ok: false, reason: 'participant_not_active' };
  if (world.generator.status === 'online') return { ok: false, reason: 'generator_is_online' };
  if (player.inventory.activeSlot.kind === 'syringe') {
    return { ok: false, reason: 'active_slot_occupied' };
  }
  world.generator.status = 'online';
  world.generator.sabotagedAtFloorIndex = null;
  // Кулдаун саботажа отсчитывается **после починки** (50–60 с, PROTOTYPE-ONLY).
  world.generator.sabotageCooldownRemainingMs = sabotageCooldownMs;
  void nowMs;
  return { ok: true };
}

/** Уменьшение кулдауна саботажа. */
export function tickGeneratorCooldown(world: V1MechanicsWorldState, elapsedMs: number): void {
  const generator = world.generator;
  if (generator.status !== 'online' || generator.sabotageCooldownRemainingMs <= 0) return;
  generator.sabotageCooldownRemainingMs = Math.max(0, generator.sabotageCooldownRemainingMs - elapsedMs);
}

/**
 * Взаимодействие с урной.
 *
 * Если взаимодействует Предатель с остаточной уликой, скрытый слот
 * очищается. **Публичная запись одинакова** в обоих случаях.
 */
export function interactWithTrashBin(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  zoneId: string,
  nowMs: number,
): { readonly discardedEvidence: boolean } {
  const player = world.players.get(participantId);
  let discardedEvidence = false;
  if (player !== undefined && player.role === 'traitor' && player.inventory.hiddenSlot.kind === 'evidence_capsule') {
    player.inventory.hiddenSlot = { kind: 'empty' };
    discardedEvidence = true;
  }
  appendTerminalLog(world, {
    timestampMs: nowMs,
    zoneId,
    eventKind: 'trash_bin_interaction',
    summary: `Взаимодействие с урной, ${zoneId}`,
  });
  return { discardedEvidence };
}

/** Добавить безличную запись в журнал терминала. */
export function appendTerminalLog(world: V1MechanicsWorldState, entry: V1TerminalLogEntry): void {
  world.terminalLog.push(entry);
  if (world.terminalLog.length > 200) world.terminalLog.shift();
}

/** Запись терминала по типу события (без имён и ролей). */
export function appendTerminalEvent(
  world: V1MechanicsWorldState,
  eventKind: V1TerminalEventKind,
  zoneId: string,
  summary: string,
  nowMs: number,
): void {
  appendTerminalLog(world, { timestampMs: nowMs, zoneId, eventKind, summary });
}

/**
 * Сводка Информационного терминала.
 *
 * Без питания терминал недоступен — возвращается `null`. Сводка содержит
 * только количество силуэтов по зонам и безличный журнал.
 */
export function buildTerminalSummary(
  world: V1MechanicsWorldState,
  manifest: FloorManifest,
  zoneId: string,
  nowMs: number,
): V1TerminalSummary | null {
  if (!generatorPowered(world)) return null;
  void nowMs;
  const silhouetteCounts = countSilhouettes(world, manifest);
  return {
    zoneId,
    silhouetteCounts: [...silhouetteCounts],
    entries: [...world.terminalLog],
    powered: true,
  };
}

/**
 * Подсчёт силуэтов по зонам.
 *
 * Считаются только **активные** игроки; имена и роли не используются —
 * функция возвращает безличные счётчики.
 */
export function countSilhouettes(
  world: V1MechanicsWorldState,
  manifest: FloorManifest,
): readonly V1TerminalZoneSummary[] {
  const summaries: V1TerminalZoneSummary[] = [];
  for (const zone of manifest.zones) {
    let count = 0;
    for (const player of world.players.values()) {
      if (player.status !== 'active') continue;
      if (isInZone(player.position, zone)) count += 1;
    }
    summaries.push({ zoneId: zone.zoneId, silhouetteCount: count });
  }
  return summaries;
}

/** Принадлежит ли позиция клетке зоны (G2: клетка = floor(x), floor(y)). */
export function isInZone(
  position: { readonly x: number; readonly y: number },
  zone: FloorManifest['zones'][number],
): boolean {
  const gx = Math.floor(position.x);
  const gy = Math.floor(position.y);
  if (zone.cells.some((cell) => cell.gx === gx && cell.gy === gy)) return true;
  if (zone.rect !== undefined) {
    const rect = zone.rect;
    return gx >= rect.minGx && gx <= rect.maxGx && gy >= rect.minGy && gy <= rect.maxGy;
  }
  return false;
}

/** Конфигурация генератора под текущий этаж (значения — PROTOTYPE-ONLY). */
export function generatorStateFor(anchorId: string, config: V1MechanicsConfig): V1MechanicsWorldState['generator'] {
  return {
    anchorId,
    status: 'online',
    sabotageHoldMs: config.generatorSabotageHoldMs,
    repairHoldMs: config.generatorRepairHoldMs,
    sabotageCooldownRemainingMs: 0,
    sabotagedAtFloorIndex: null,
  };
}
