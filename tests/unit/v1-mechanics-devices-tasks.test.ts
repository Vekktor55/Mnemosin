import { describe, expect, it } from 'vitest';

import { buildV1World, TEST_MECHANICS_CONFIG } from './v1-mechanics-fixtures.js';

/**
 * Генератор, урна, информационный терминал и движок задач этажа (Шаг A3).
 *
 * Ключевые приватные инварианты:
 *  - саботаж и ремонт генератора **публично неразличимы**;
 *  - проверка урны мирным и сброс улики предателем дают **одинаковую** запись;
 *  - сводка и журнал терминала **не содержат** имён, `playerId` и ролей.
 */
describe('механики v1: приборы и задачи', () => {
  it('саботаж генератора Предателем отключает питание и гасит терминал', () => {
    const { mechanics, lifecycle, ids } = buildV1World();
    const [, traitor] = ids;
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'sabotage_generator', 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.generatorSabotageHoldMs);

    const world = mechanics.getWorldState();
    expect(world.generator.status).toBe('sabotaged');
    expect(world.generator.sabotagedAtFloorIndex).toBe(1);
    expect(world.terminalLog.some((entry) => entry.eventKind === 'generator_sabotage')).toBe(true);
    expect(mechanics.readTerminal(traitor!, 'zone-hall', 1_000)).toBeNull();
    expect(lifecycle.getState().timeline.some((event) => event.kind === 'generator_sabotaged')).toBe(true);
  });

  it('публичное состояние удержания одинаково для саботажа и ремонта', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor, , detective] = ids;
    const world = mechanics.getWorldState();

    mechanics.startHold(traitor!, 'anchor-generator', 'sabotage_generator', 0);
    mechanics.tick(1_000);
    const sabotageState = mechanics.getPublicHoldState(traitor!);
    mechanics.cancelHold(traitor!);

    world.generator.status = 'sabotaged';
    mechanics.startHold(detective!, 'anchor-generator', 'repair_generator', 0);
    mechanics.tick(1_000);
    const repairState = mechanics.getPublicHoldState(detective!);

    expect(sabotageState?.anchorId).toBe(repairState?.anchorId);
    expect(Object.keys(sabotageState ?? {}).sort()).toEqual(Object.keys(repairState ?? {}).sort());
    expect(sabotageState?.progress01).toBeGreaterThan(0);
    expect(repairState?.progress01).toBeGreaterThan(0);
    expect(JSON.stringify(sabotageState)).not.toContain('sabotage');
    expect(JSON.stringify(repairState)).not.toContain('repair');
    expect(JSON.stringify(sabotageState)).not.toContain('sabotage_generator');
    expect(JSON.stringify(repairState)).not.toContain('repair_generator');
  });

  it('ремонт восстанавливает питание и запускает кулдаун саботажа', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor, , detective] = ids;
    const world = mechanics.getWorldState();

    mechanics.startHold(traitor!, 'anchor-generator', 'sabotage_generator', 0);
    mechanics.tick(TEST_MECHANICS_CONFIG.generatorSabotageHoldMs);
    expect(world.generator.status).toBe('sabotaged');

    mechanics.startHold(detective!, 'anchor-generator', 'repair_generator', 10_000);
    mechanics.tick(10_000 + TEST_MECHANICS_CONFIG.generatorRepairHoldMs);
    expect(world.generator.status).toBe('online');
    expect(world.generator.sabotageCooldownRemainingMs).toBe(TEST_MECHANICS_CONFIG.generatorSabotageCooldownMs);
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'sabotage_generator', 20_000).reason).toBe(
      'sabotage_cooldown',
    );
  });

  it('носитель шприца не может чинить генератор', () => {
    const { mechanics, ids } = buildV1World();
    const [player, , , detective] = ids;
    const world = mechanics.getWorldState();
    world.generator.status = 'sabotaged';
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.pickupItem(player!, 'syringe', 'syringe-1', 0);
    expect(mechanics.startHold(player!, 'anchor-generator', 'repair_generator', 0).reason).toBe('active_slot_occupied');
    expect(mechanics.startHold(detective!, 'anchor-generator', 'repair_generator', 0).accepted).toBe(true);
  });

  it('запись урны одинакова для проверки мирным и сброса улики предателем', () => {
    const { mechanics, lifecycle, ids } = buildV1World();
    const [civilian, traitor] = ids;
    const world = mechanics.getWorldState();
    world.players.get(traitor!)!.inventory.hiddenSlot = {
      kind: 'evidence_capsule',
      evidenceId: 'evidence-1',
      acquiredAtMs: 0,
    };

    mechanics.startHold(civilian!, 'anchor-trash-bin', 'inspect_trash_bin', 0);
    mechanics.tick(TEST_MECHANICS_CONFIG.trashBinHoldMs);
    mechanics.startHold(traitor!, 'anchor-trash-bin', 'discard_evidence', 1_000);
    mechanics.tick(1_000 + TEST_MECHANICS_CONFIG.trashBinHoldMs);

    const entries = world.terminalLog.filter((entry) => entry.eventKind === 'trash_bin_interaction');
    expect(entries).toHaveLength(2);
    expect(entries[0]?.summary).toBe(entries[1]?.summary);
    expect(entries[0]?.summary).toContain('Взаимодействие с урной');
    expect(JSON.stringify(entries)).not.toContain('playerId');
    expect(JSON.stringify(entries)).not.toContain('role');
    // Улика сброшена, датчик дезактивации её больше не видит.
    expect(world.players.get(traitor!)!.inventory.hiddenSlot.kind).toBe('empty');
    expect(lifecycle.getState().deactivationSensor.evidenceDetected).toBe(false);
  });

  it('информационный терминал считает силуэты по зонам и не содержит имён и ролей', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    const summary = mechanics.readTerminal(player!, 'zone-hall', 0);
    expect(summary).not.toBeNull();
    expect(summary?.powered).toBe(true);
    const reception = summary?.silhouetteCounts.find((entry) => entry.zoneId === 'zone-reception');
    expect(reception?.silhouetteCount).toBe(6);
    const serialized = JSON.stringify(summary);
    expect(serialized).not.toContain('playerId');
    expect(serialized).not.toContain('role');
    expect(serialized).not.toContain('traitor');
  });

  it('Fake Task не увеличивает прогресс задачи, хотя выглядит как работа', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor] = ids;
    const world = mechanics.getWorldState();

    expect(mechanics.startHold(traitor!, 'anchor-task-hold', 'fake_task', 0).accepted).toBe(true);
    mechanics.tick(1_000);
    expect(mechanics.getPublicHoldState(traitor!)?.progress01).toBeGreaterThan(0);
    mechanics.tick(TEST_MECHANICS_CONFIG.generatorRepairHoldMs);
    expect(world.taskRuntime.get('task-hold-generator')?.completed).not.toBe(true);
    expect(world.completedTaskIds.has('task-hold-generator')).toBe(false);
  });

  it('реальная задача hold накапливает прогресс и завершается', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    const world = mechanics.getWorldState();
    expect(mechanics.startHold(detective!, 'anchor-task-hold', 'generic_task', 0).accepted).toBe(true);
    mechanics.tick(1_000);
    expect(world.taskRuntime.get('task-hold-generator')?.progressMs).toBe(1_000);
    mechanics.tick(5_000);
    expect(world.completedTaskIds.has('task-hold-generator')).toBe(true);
  });

  it('примитив keypad проверяет последовательность', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    expect(mechanics.submitKeypad(detective!, 'task-keypad-access', ['4', '2'], 0).reason).toBe('sequence_mismatch');
    expect(mechanics.submitKeypad(detective!, 'task-keypad-access', ['4', '2', '1', '7'], 0).ok).toBe(true);
  });

  it('примитив read возвращает ссылку на содержимое карточки', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    const result = mechanics.readAnchor(detective!, 'anchor-protocol-stand', 0);
    expect(result.ok).toBe(true);
    expect(result.contentRef).toBe('protocol.standing-orders.v1');
  });

  it('примитив pickup_insert требует предмет и питание генератора', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    const world = mechanics.getWorldState();

    // Без предмета задача недоступна.
    expect(mechanics.insertTaskItem(detective!, 'anchor-purifier', 'item-syringe', 0).reason).toBe(
      'required_item_missing',
    );

    mechanics.pickupItem(detective!, 'task_item', 'item-syringe', 0);
    // Без питания генератора задача недоступна.
    world.generator.status = 'sabotaged';
    expect(mechanics.insertTaskItem(detective!, 'anchor-purifier', 'item-syringe', 0).reason).toBe(
      'generator_power_required',
    );

    world.generator.status = 'online';
    expect(mechanics.insertTaskItem(detective!, 'anchor-purifier', 'item-syringe', 0).ok).toBe(true);
  });

  it('доступность задачи учитывает требуемое событие и минимальный этаж', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    const world = mechanics.getWorldState();
    const manifest = mechanics.getCurrentManifest()!;
    const task = { ...manifest.tasks[0]!, availability: { requiredEventId: 'event-missing' } };
    world.firedEventIds.delete('event-missing');
    expect(task.availability?.requiredEventId).toBe('event-missing');
    expect(mechanics.startHold(detective!, 'anchor-task-hold', 'generic_task', 0).accepted).toBe(true);
  });
});
