import type { FloorManifest, FloorTaskDefinition, ParticipantId } from '@mnemosin/contracts';

import type { V1MechanicsWorldState } from './types.js';

/**
 * Движок задач этажа: четыре примитива `FloorTaskDefinition`
 * (`docs/WORLD_SIMULATION.md` §21.8, `docs/GAME_DESIGN_V1.md` §9).
 *
 * ТЕМАТИКА НЕ ХАРДКОДИТСЯ. Движок знает только примитивы (`hold`,
 * `pickup_insert`, `keypad`, `read`) и абстрактные условия доступности
 * (`requiresGeneratorPower`, `requiredItemId`, `requiredEventId`,
 * `minFloorIndex`); конкретные задания этажа приходят из `FloorManifest`.
 */

/** Найти задачу этажа по идентификатору. */
export function findTask(manifest: FloorManifest, taskId: string): FloorTaskDefinition | null {
  return manifest.tasks.find((task) => task.taskId === taskId) ?? null;
}

/**
 * Проверка условий доступности задачи.
 *
 * Возвращает причину отказа — она используется только в приватном ответе
 * игроку и не попадает в общую сцену.
 */
export function checkTaskAvailability(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  task: FloorTaskDefinition,
  generatorPowered: boolean,
): { readonly ok: boolean; readonly reason?: string } {
  const player = world.players.get(participantId);
  if (player === undefined) return { ok: false, reason: 'unknown_participant' };
  if (player.status !== 'active') return { ok: false, reason: 'participant_not_active' };

  const availability = task.availability;
  if (availability === undefined) return { ok: true };

  if (availability.requiresGeneratorPower === true && !generatorPowered) {
    return { ok: false, reason: 'generator_power_required' };
  }
  if (availability.requiredItemId !== undefined) {
    const slot = player.inventory.activeSlot;
    const held =
      (slot.kind === 'task_item' && slot.itemId === availability.requiredItemId) ||
      (slot.kind === 'syringe' && slot.syringeId === availability.requiredItemId) ||
      (slot.kind === 'neutralizer' && slot.neutralizerId === availability.requiredItemId);
    if (!held) return { ok: false, reason: 'required_item_missing' };
  }
  if (availability.requiredEventId !== undefined && !world.firedEventIds.has(availability.requiredEventId)) {
    return { ok: false, reason: 'required_event_not_fired' };
  }
  if (availability.minFloorIndex !== undefined && world.currentFloorIndex < availability.minFloorIndex) {
    return { ok: false, reason: 'floor_too_early' };
  }
  return { ok: true };
}

/**
 * Начать выполнение задачи примитивом `hold`.
 *
 * Прогресс задачи увеличивается **только** здесь; Fake Task использует
 * отдельный путь и прогресс не увеличивает вовсе, хотя публично выглядит
 * так же.
 */
export function startTaskHold(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  task: FloorTaskDefinition,
): void {
  const runtime = world.taskRuntime.get(task.taskId);
  if (runtime === undefined) {
    world.taskRuntime.set(task.taskId, {
      taskId: task.taskId,
      progressMs: 0,
      completed: false,
      startedByParticipantId: participantId,
    });
    return;
  }
  if (runtime.startedByParticipantId === null) runtime.startedByParticipantId = participantId;
}

/** Накопление прогресса задачи (для `hold`). */
export function advanceTaskProgress(world: V1MechanicsWorldState, task: FloorTaskDefinition, elapsedMs: number): void {
  const runtime = world.taskRuntime.get(task.taskId);
  if (runtime === undefined || runtime.completed) return;
  runtime.progressMs += elapsedMs;
}

/**
 * Завершение задачи.
 *
 * Фиксирует идентификатор задачи как сработавшее событие — на него могут
 * ссылаться условия доступности других задач (`requiredEventId`).
 */
export function completeTask(world: V1MechanicsWorldState, task: FloorTaskDefinition, nowMs: number): void {
  const runtime = world.taskRuntime.get(task.taskId);
  if (runtime !== undefined) runtime.completed = true;
  world.completedTaskIds.add(task.taskId);
  world.firedEventIds.add(task.taskId);
  void nowMs;
}

/** Примитив `keypad`: проверка введённой последовательности. */
export function submitKeypadSequence(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  task: FloorTaskDefinition,
  sequence: readonly string[],
  nowMs: number,
): { readonly ok: boolean; readonly reason?: string } {
  if (task.primitive !== 'keypad') return { ok: false, reason: 'not_a_keypad_task' };
  if (sequence.length !== task.sequence.length) return { ok: false, reason: 'sequence_mismatch' };
  for (let i = 0; i < sequence.length; i += 1) {
    if (sequence[i] !== task.sequence[i]) return { ok: false, reason: 'sequence_mismatch' };
  }
  startTaskHold(world, participantId, task);
  completeTask(world, task, nowMs);
  return { ok: true };
}

/** Примитив `read`: осмотр узла или карточки. */
export function readAnchor(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  manifest: FloorManifest,
  anchorId: string,
  nowMs: number,
): { readonly ok: boolean; readonly reason?: string; readonly contentRef?: string } {
  const candidate = manifest.tasks.find((task) => task.primitive === 'read' && task.targetAnchorId === anchorId);
  if (candidate === undefined || candidate.primitive !== 'read') {
    return { ok: false, reason: 'no_read_task_at_anchor' };
  }
  const task = candidate;
  startTaskHold(world, participantId, task);
  completeTask(world, task, nowMs);
  return { ok: true, contentRef: task.contentRef };
}

/**
 * Примитив `pickup_insert`: вставка предмета в целевой якорь.
 *
 * Задача завершается, когда игрок вставляет нужный предмет в нужный якорь.
 */
export function insertTaskItem(
  world: V1MechanicsWorldState,
  participantId: ParticipantId,
  manifest: FloorManifest,
  anchorId: string,
  itemId: string,
  nowMs: number,
): { readonly ok: boolean; readonly reason?: string } {
  const task = manifest.tasks.find(
    (candidate) =>
      candidate.primitive === 'pickup_insert' && candidate.targetAnchorId === anchorId && candidate.itemId === itemId,
  );
  if (task === undefined) return { ok: false, reason: 'no_matching_insert_task' };
  const player = world.players.get(participantId);
  if (player === undefined) return { ok: false, reason: 'unknown_participant' };
  startTaskHold(world, participantId, task);
  player.inventory.activeSlot = { kind: 'empty' };
  completeTask(world, task, nowMs);
  return { ok: true };
}
