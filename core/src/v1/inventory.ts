import type {
  ParticipantId,
  V1ActiveSlot,
  V1Inventory,
  V1ItemTransferState,
  V1NeutralizerState,
  V1SyringeState,
} from '@mnemosin/contracts';

import { distanceCells } from './roles.js';
import type { V1ItemOperationResult, V1MechanicsConfig, V1MechanicsWorldState } from './types.js';

/**
 * Инвентарь, шприцы, заражение и очистка прототипа v1
 * (`docs/GAME_DESIGN_V1.md` §4–§5, `docs/WORLD_SIMULATION.md` §21.2–§21.4).
 *
 * ИНВАРИАНТ СЛОТОВ. Ровно один активный слот и один скрытый слот улики.
 * Шприц занимает активный слот, поэтому одновременно нести шприц и тяжёлый
 * предмет задачи нельзя — это естественно стимулирует передавать шприцы.
 *
 * ПРИВАТНОСТЬ. Скрытый слот виден только владельцу и только как факт
 * наличия. Заражение шприца — приватный серверный факт.
 */

/** Пустой инвентарь. */
export function emptyInventory(): V1Inventory {
  return {
    activeSlot: { kind: 'empty' },
    hiddenSlot: { kind: 'empty' },
  };
}

/** Может ли игрок взять предмет в активный слот. */
export function canAcceptActiveItem(inventory: V1Inventory): boolean {
  return inventory.activeSlot.kind === 'empty';
}

/**
 * Подбор предмета в активный слот.
 *
 * Занятый слот (в том числе шприцем) блокирует подбор — это правило
 * «нельзя нести шприц и тяжёлый предмет одновременно».
 */
export function pickupItem(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  kind: 'task_item' | 'neutralizer' | 'syringe',
  itemId: string,
  nowMs: number,
): V1ItemOperationResult {
  const player = world.players.get(participantId);
  if (player === undefined) return { outcome: 'rejected', itemId, reason: 'unknown_participant' };
  if (player.status !== 'active') {
    return { outcome: 'rejected', itemId, reason: 'participant_not_active' };
  }
  if (!canAcceptActiveItem(player.inventory)) {
    return { outcome: 'rejected', itemId, reason: 'active_slot_occupied' };
  }

  if (kind === 'syringe') {
    const syringe = world.syringes.get(itemId);
    if (syringe === undefined) return { outcome: 'rejected', itemId, reason: 'unknown_item' };
    if (syringe.holderParticipantId !== null) {
      return { outcome: 'rejected', itemId, reason: 'item_already_held' };
    }
    syringe.holderParticipantId = participantId;
    syringe.purifierSlotId = null;
    player.inventory.activeSlot = { kind: 'syringe', syringeId: itemId };
    activatePendingSymptom(world, syringe, nowMs);
    return { outcome: 'picked_up', itemId };
  }

  if (kind === 'neutralizer') {
    const neutralizer = world.neutralizers.get(itemId);
    if (neutralizer === undefined) return { outcome: 'rejected', itemId, reason: 'unknown_item' };
    if (neutralizer.consumed) return { outcome: 'rejected', itemId, reason: 'item_already_used' };
    player.inventory.activeSlot = { kind: 'neutralizer', neutralizerId: itemId };
    return { outcome: 'picked_up', itemId };
  }

  player.inventory.activeSlot = { kind: 'task_item', itemId };
  return { outcome: 'picked_up', itemId };
}

/**
 * Запрос передачи активного предмета.
 *
 * Двустороннее действие: получатель подтверждает подбор либо отказывается.
 * До подтверждения предмет остаётся у отправителя.
 */
export function requestTransfer(
  world: V1MechanicsWorldState,
  fromParticipantId: ParticipantId,
  toParticipantId: ParticipantId,
  itemId: string,
  nowMs: number,
  contactRadiusCells: number,
  idGenerator: () => string,
): V1ItemOperationResult {
  const from = world.players.get(fromParticipantId);
  const to = world.players.get(toParticipantId);
  if (from === undefined || to === undefined) {
    return { outcome: 'rejected', itemId, reason: 'unknown_participant' };
  }
  if (from.status !== 'active' || to.status !== 'active') {
    return { outcome: 'rejected', itemId, reason: 'participant_not_active' };
  }
  if (!activeSlotHolds(from.inventory.activeSlot, itemId)) {
    return { outcome: 'rejected', itemId, reason: 'item_not_held' };
  }
  if (!canAcceptActiveItem(to.inventory)) {
    return { outcome: 'rejected', itemId, reason: 'target_active_slot_occupied' };
  }
  if (distanceCells(from.position, to.position) > contactRadiusCells) {
    return { outcome: 'rejected', itemId, reason: 'out_of_contact_range' };
  }
  const transferId = idGenerator();
  const transfer: V1ItemTransferState = {
    transferId,
    itemId,
    fromParticipantId,
    toParticipantId,
    status: 'pending',
    requestedAtMs: nowMs,
  };
  world.transfers.set(transferId, transfer);
  return { outcome: 'rejected', itemId, reason: 'transfer_requested' };
}

/** Подтверждение передачи получателем. */
export function acceptTransfer(world: V1MechanicsWorldState, transferId: string, nowMs: number): V1ItemOperationResult {
  const transfer = world.transfers.get(transferId);
  if (transfer === undefined) {
    return { outcome: 'rejected', itemId: 'unknown', reason: 'unknown_transfer' };
  }
  if (transfer.status !== 'pending') {
    return { outcome: 'rejected', itemId: transfer.itemId, reason: 'transfer_already_resolved' };
  }
  const from = world.players.get(transfer.fromParticipantId);
  const to = world.players.get(transfer.toParticipantId);
  if (from === undefined || to === undefined) {
    world.transfers.set(transferId, { ...transfer, status: 'rejected' });
    return { outcome: 'rejected', itemId: transfer.itemId, reason: 'unknown_participant' };
  }
  if (!activeSlotHolds(from.inventory.activeSlot, transfer.itemId)) {
    world.transfers.set(transferId, { ...transfer, status: 'rejected' });
    return { outcome: 'rejected', itemId: transfer.itemId, reason: 'item_not_held' };
  }
  if (!canAcceptActiveItem(to.inventory)) {
    world.transfers.set(transferId, { ...transfer, status: 'rejected' });
    return { outcome: 'rejected', itemId: transfer.itemId, reason: 'target_active_slot_occupied' };
  }
  const movedSlot = from.inventory.activeSlot;
  from.inventory.activeSlot = { kind: 'empty' };
  to.inventory.activeSlot = movedSlot;
  if (to.inventory.activeSlot.kind === 'syringe') {
    const syringe = world.syringes.get(to.inventory.activeSlot.syringeId);
    if (syringe !== undefined) syringe.holderParticipantId = transfer.toParticipantId;
  }
  world.transfers.set(transferId, { ...transfer, status: 'accepted', requestedAtMs: nowMs });
  return { outcome: 'transferred', itemId: transfer.itemId };
}

/** Отказ получателя от передачи. */
export function rejectTransfer(world: V1MechanicsWorldState, transferId: string): V1ItemOperationResult {
  const transfer = world.transfers.get(transferId);
  if (transfer === undefined) {
    return { outcome: 'rejected', itemId: 'unknown', reason: 'unknown_transfer' };
  }
  if (transfer.status !== 'pending') {
    return { outcome: 'rejected', itemId: transfer.itemId, reason: 'transfer_already_resolved' };
  }
  world.transfers.set(transferId, { ...transfer, status: 'rejected' });
  return { outcome: 'rejected', itemId: transfer.itemId, reason: 'rejected_by_receiver' };
}

/**
 * Загрузка предмета в установку очистки.
 *
 * Установка принимает шприц и нейтрализатор **по одному** (активный слот
 * игрока один). Работать она может **только** при включённом генераторе; без
 * питания переходит в `paused_no_power`, сохраняя прогресс.
 */
export function loadPurifier(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  anchorId: string,
  itemId: string,
  generatorPowered: boolean,
): V1ItemOperationResult {
  const player = world.players.get(participantId);
  if (player === undefined) return { outcome: 'rejected', itemId, reason: 'unknown_participant' };
  if (!activeSlotHolds(player.inventory.activeSlot, itemId)) {
    return { outcome: 'rejected', itemId, reason: 'item_not_held' };
  }
  if (world.purifier.status === 'completed') {
    return { outcome: 'rejected', itemId, reason: 'purifier_busy' };
  }
  const slot = player.inventory.activeSlot;
  if (slot.kind === 'syringe') {
    const syringe = world.syringes.get(slot.syringeId);
    if (syringe === undefined) return { outcome: 'rejected', itemId, reason: 'unknown_item' };
    if (syringe.holderParticipantId !== null && syringe.holderParticipantId !== participantId) {
      return { outcome: 'rejected', itemId, reason: 'item_already_held' };
    }
    syringe.holderParticipantId = null;
    syringe.purifierSlotId = anchorId;
    world.purifier.loadedSyringeId = syringe.syringeId;
  } else if (slot.kind === 'neutralizer') {
    const neutralizer = world.neutralizers.get(slot.neutralizerId);
    if (neutralizer === undefined) return { outcome: 'rejected', itemId, reason: 'unknown_item' };
    if (neutralizer.consumed) return { outcome: 'rejected', itemId, reason: 'item_already_used' };
    world.purifier.loadedNeutralizerId = neutralizer.neutralizerId;
  } else {
    return { outcome: 'rejected', itemId, reason: 'item_not_accepted' };
  }
  player.inventory.activeSlot = { kind: 'empty' };
  world.purifier.progressMs = 0;
  world.purifier.status =
    world.purifier.loadedSyringeId !== null && world.purifier.loadedNeutralizerId !== null
      ? generatorPowered
        ? 'purifying'
        : 'paused_no_power'
      : 'idle';
  return { outcome: 'inserted', itemId };
}

/**
 * Заражение шприца Предателем.
 *
 * Правила: только `traitor`, только со 2-го этажа, жёсткий лимит **1
 * заражение на этаж на всю команду предателей**. Шприц должен быть в руках
 * предателя либо в открытом слоте установки очистки.
 */
export function contaminateSyringe(
  world: V1MechanicsWorldState,
  traitorParticipantId: ParticipantId,
  syringeId: string,
  nowMs: number,
  config: V1MechanicsConfig,
): { readonly ok: boolean; readonly reason?: string } {
  const traitor = world.players.get(traitorParticipantId);
  if (traitor === undefined) return { ok: false, reason: 'unknown_participant' };
  if (traitor.role !== 'traitor') return { ok: false, reason: 'not_a_traitor' };
  if (traitor.status !== 'active') return { ok: false, reason: 'participant_not_active' };
  if (world.currentFloorIndex < 2) return { ok: false, reason: 'floor_too_early' };
  if (world.contaminationsThisFloor >= config.maxContaminationsPerFloor) {
    return { ok: false, reason: 'contamination_limit_reached' };
  }
  const syringe = world.syringes.get(syringeId);
  if (syringe === undefined) return { ok: false, reason: 'unknown_item' };
  if (syringe.contamination === 'contaminated') return { ok: false, reason: 'already_contaminated' };

  const inHand = activeSlotHolds(traitor.inventory.activeSlot, syringeId);
  const inPurifier = world.purifier.loadedSyringeId === syringeId && world.purifier.status !== 'completed';
  if (!inHand && !inPurifier) return { ok: false, reason: 'syringe_not_available' };

  syringe.contamination = 'contaminated';
  syringe.symptom = {
    active: false,
    dueAtMs: nowMs + config.symptomDelayMs,
    nextFloorIndex: world.currentFloorIndex + 1,
  };
  world.contaminationsThisFloor += 1;
  traitor.inventory.hiddenSlot = {
    kind: 'evidence_capsule',
    evidenceId: `evidence-${syringeId}`,
    acquiredAtMs: nowMs,
  };
  return { ok: true };
}

/**
 * Продвижение установки очистки.
 *
 * Без питания — пауза с сохранением прогресса; по завершении шприц становится
 * чистым, а отложенные симптомы снимаются.
 */
export function tickPurifier(
  world: V1MechanicsWorldState,
  elapsedMs: number,
  generatorPowered: boolean,
): { readonly completed: boolean; readonly syringeId: string | null } {
  const purifier = world.purifier;
  if (purifier.status === 'completed') return { completed: false, syringeId: null };
  if (purifier.loadedSyringeId === null) return { completed: false, syringeId: null };

  if (!generatorPowered) {
    if (purifier.status !== 'paused_no_power') purifier.status = 'paused_no_power';
    return { completed: false, syringeId: purifier.loadedSyringeId };
  }
  if (purifier.status === 'paused_no_power') purifier.status = 'purifying';
  if (purifier.status !== 'purifying') return { completed: false, syringeId: purifier.loadedSyringeId };

  purifier.progressMs += elapsedMs;
  if (purifier.progressMs < purifier.requiredDurationMs) {
    return { completed: false, syringeId: purifier.loadedSyringeId };
  }
  const syringe = world.syringes.get(purifier.loadedSyringeId);
  if (syringe !== undefined) {
    syringe.contamination = 'clean';
    syringe.symptom = { active: false, dueAtMs: null, nextFloorIndex: null };
    syringe.purifierSlotId = null;
    const holder = syringe.holderParticipantId;
    if (holder !== null) {
      const holderState = world.players.get(holder);
      if (holderState !== undefined) holderState.symptomsActive = false;
    }
  }
  const neutralizer = purifier.loadedNeutralizerId;
  if (neutralizer !== null) {
    const state = world.neutralizers.get(neutralizer);
    if (state !== undefined) {
      state.consumed = true;
      state.remainingUses = 0;
    }
  }
  const completedSyringeId = purifier.loadedSyringeId;
  purifier.status = 'completed';
  purifier.loadedSyringeId = null;
  purifier.loadedNeutralizerId = null;
  return { completed: true, syringeId: completedSyringeId };
}

/** Проявление отложенных симптомов (по таймеру или при переходе этажа). */
export function tickSyringeSymptoms(world: V1MechanicsWorldState, nowMs: number): void {
  for (const syringe of world.syringes.values()) {
    const symptom = syringe.symptom;
    if (symptom === null || symptom.active) continue;
    const due = symptom.dueAtMs !== null && symptom.dueAtMs <= nowMs;
    const floorReached = symptom.nextFloorIndex !== null && world.currentFloorIndex >= symptom.nextFloorIndex;
    if (!due && !floorReached) continue;
    symptom.active = true;
    const holder = syringe.holderParticipantId;
    if (holder !== null) {
      const holderState = world.players.get(holder);
      if (holderState !== undefined) holderState.symptomsActive = true;
    }
  }
}

/** Выдача чистых шприцов (2 шт. — на выходе из 1-го шлюза). */
export function issueCleanSyringes(
  world: V1MechanicsWorldState,
  count: number,
  idGenerator: () => string,
): readonly V1SyringeState[] {
  const issued: V1SyringeState[] = [];
  for (let i = 0; i < count; i += 1) {
    const syringeId = idGenerator();
    const syringe: V1SyringeState = {
      syringeId,
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    };
    world.syringes.set(syringeId, syringe);
    issued.push(syringe);
  }
  world.issuedSyringeCount += count;
  return issued;
}

/** Создание флаконов нейтрализатора (со 2-го этажа). */
export function spawnNeutralizers(
  world: V1MechanicsWorldState,
  count: number,
  idGenerator: () => string,
): readonly V1NeutralizerState[] {
  const created: V1NeutralizerState[] = [];
  for (let i = 0; i < count; i += 1) {
    const neutralizerId = idGenerator();
    const state: V1NeutralizerState = {
      neutralizerId,
      consumed: false,
      remainingUses: 1,
    };
    world.neutralizers.set(neutralizerId, state);
    created.push(state);
  }
  return created;
}

function activatePendingSymptom(world: V1MechanicsWorldState, syringe: V1SyringeState, nowMs: number): void {
  const symptom = syringe.symptom;
  if (symptom === null || symptom.active) return;
  const due = symptom.dueAtMs !== null && symptom.dueAtMs <= nowMs;
  if (!due) return;
  symptom.active = true;
  const holder = syringe.holderParticipantId;
  if (holder !== null) {
    const holderState = world.players.get(holder);
    if (holderState !== undefined) holderState.symptomsActive = true;
  }
}

function activeSlotHolds(slot: V1ActiveSlot, itemId: string): boolean {
  if (slot.kind === 'syringe') return slot.syringeId === itemId;
  if (slot.kind === 'neutralizer') return slot.neutralizerId === itemId;
  if (slot.kind === 'task_item') return slot.itemId === itemId;
  return false;
}
