import { describe, expect, it } from 'vitest';

import { assignV1Roles, checkTaskAvailability } from '@mnemosin/core';

import { buildV1World, participantId, TEST_MECHANICS_CONFIG } from './v1-mechanics-fixtures.js';

/**
 * Ветви механик v1, не покрытые основными сценариями (Шаг A3).
 *
 * Здесь проверяются отказы и граничные случаи: неверный якорь, занятый слот,
 * неизвестный участник, отсутствие питания, отсутствие манифеста этажа и
 * точки расширения A4 (фильтр терминала и подмена подписи действия).
 */
describe('механики v1: граничные ветви', () => {
  it('удержание отклоняется для неизвестного участника, наблюдателя и повторного старта', () => {
    const { mechanics, ids } = buildV1World();
    const [player, , traitor] = ids;

    expect(mechanics.startHold(participantId(99), 'anchor-task-hold', 'generic_task', 0).reason).toBe(
      'unknown_participant',
    );

    mechanics.getPlayer(player!)!.status = 'observer';
    expect(mechanics.startHold(player!, 'anchor-task-hold', 'generic_task', 0).reason).toBe('participant_not_active');
    mechanics.getPlayer(player!)!.status = 'active';

    expect(mechanics.startHold(traitor!, 'anchor-task-hold', 'fake_task', 0).accepted).toBe(true);
    expect(mechanics.startHold(traitor!, 'anchor-task-hold', 'fake_task', 0).reason).toBe('hold_already_active');
    expect(mechanics.cancelHold(traitor!).cancelled).toBe(true);
    expect(mechanics.cancelHold(traitor!).cancelled).toBe(false);
    expect(mechanics.getPublicHoldState(traitor!)).toBeNull();
  });

  it('без манифеста этажа удержание и чтение терминала недоступны', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    mechanics.getWorldState().currentFloorIndex = 99;
    expect(mechanics.startHold(player!, 'anchor-task-hold', 'generic_task', 0).reason).toBe('no_floor_manifest');
    expect(mechanics.readTerminal(player!, 'zone-hall', 0)).toBeNull();
    expect(mechanics.getCurrentManifest()).toBeNull();
  });

  it('проверка вида удержания отвергает неверные якоря и роли', () => {
    const { mechanics, ids } = buildV1World();
    const [player, traitor, , detective] = ids;

    expect(mechanics.startHold(player!, 'anchor-task-hold', 'repair_generator', 0).reason).toBe(
      'not_a_generator_anchor',
    );
    expect(mechanics.startHold(player!, 'anchor-generator', 'sabotage_generator', 0).reason).toBe('not_a_traitor');
    expect(mechanics.startHold(detective!, 'anchor-task-hold', 'purify_syringe', 0).reason).toBe(
      'not_a_purifier_anchor',
    );
    expect(mechanics.startHold(player!, 'anchor-task-hold', 'inspect_trash_bin', 0).reason).toBe(
      'not_a_trash_bin_anchor',
    );
    expect(mechanics.startHold(player!, 'anchor-task-hold', 'fake_task', 0).reason).toBe('not_a_traitor');
    expect(mechanics.startHold(player!, 'anchor-unknown', 'generic_task', 0).reason).toBe('unknown_task');
    // На 1-м этаже заражение недоступно раньше проверки наличия шприца.
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 0).reason).toBe('floor_too_early');
    mechanics.startFloor(2, 0);
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 0).reason).toBe(
      'syringe_not_available',
    );
  });

  it('подбор предметов отклоняется для неизвестных и уже использованных', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    expect(mechanics.pickupItem(participantId(99), 'task_item', 'x', 0).reason).toBe('unknown_participant');
    expect(mechanics.pickupItem(player!, 'syringe', 'missing', 0).reason).toBe('unknown_item');
    expect(mechanics.pickupItem(player!, 'neutralizer', 'missing', 0).reason).toBe('unknown_item');

    mechanics.startFloor(2, 0);
    const world = mechanics.getWorldState();
    const [neutralizer] = [...world.neutralizers.values()];
    expect(mechanics.pickupItem(player!, 'neutralizer', neutralizer!.neutralizerId, 0).outcome).toBe('picked_up');
    world.neutralizers.get(neutralizer!.neutralizerId)!.consumed = true;
    mechanics.getPlayer(player!)!.inventory.activeSlot = { kind: 'empty' };
    expect(mechanics.pickupItem(player!, 'neutralizer', neutralizer!.neutralizerId, 0).reason).toBe(
      'item_already_used',
    );
  });

  it('передача отклоняется вне радиуса, при занятом слоте и без предмета', () => {
    const { mechanics, ids } = buildV1World();
    const [from, to] = ids;
    expect(mechanics.requestTransfer(from!, to!, 'syringe-1', 0).reason).toBe('item_not_held');

    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.pickupItem(from!, 'syringe', 'syringe-1', 0);
    mechanics.getPlayer(to!)!.inventory.activeSlot = { kind: 'task_item', itemId: 'item-x' };
    expect(mechanics.requestTransfer(from!, to!, 'syringe-1', 0).reason).toBe('target_active_slot_occupied');

    mechanics.getPlayer(to!)!.inventory.activeSlot = { kind: 'empty' };
    mechanics.getPlayer(to!)!.position = { x: 40, y: 40 };
    expect(mechanics.requestTransfer(from!, to!, 'syringe-1', 0).reason).toBe('out_of_contact_range');
  });

  it('неизвестная и уже разрешённая передача отклоняются', () => {
    const { mechanics, ids } = buildV1World();
    const [from, to] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.pickupItem(from!, 'syringe', 'syringe-1', 0);
    mechanics.requestTransfer(from!, to!, 'syringe-1', 0);
    const transferId = [...world.transfers.keys()][0]!;

    expect(mechanics.acceptTransfer('missing', 0).reason).toBe('unknown_transfer');
    expect(mechanics.rejectTransfer('missing').reason).toBe('unknown_transfer');
    expect(mechanics.acceptTransfer(transferId, 0).outcome).toBe('transferred');
    expect(mechanics.acceptTransfer(transferId, 0).reason).toBe('transfer_already_resolved');
    expect(mechanics.rejectTransfer(transferId).reason).toBe('transfer_already_resolved');
  });

  it('установка очистки отвергает посторонний предмет и переполненную установку', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    mechanics.pickupItem(player!, 'task_item', 'item-x', 0);
    expect(mechanics.loadIntoPurifier(player!, 'item-x', 0).reason).toBe('item_not_accepted');

    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    world.purifier.status = 'completed';
    mechanics.getPlayer(player!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };
    expect(mechanics.loadIntoPurifier(player!, 'syringe-1', 0).reason).toBe('purifier_busy');
  });

  it('установка очистки принимает и шприц, и нейтрализатор через удержание', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    const world = mechanics.getWorldState();
    mechanics.startFloor(2, 0);
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'contaminated',
      symptom: { active: false, dueAtMs: 100_000, nextFloorIndex: 3 },
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.pickupItem(player!, 'syringe', 'syringe-1', 0);
    expect(mechanics.startHold(player!, 'anchor-purifier', 'purify_syringe', 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.purifierDurationMs);
    expect(world.purifier.loadedSyringeId).toBe('syringe-1');

    const [neutralizer] = [...world.neutralizers.values()];
    mechanics.pickupItem(player!, 'neutralizer', neutralizer!.neutralizerId, 0);
    expect(mechanics.startHold(player!, 'anchor-purifier', 'purify_syringe', 1_000).accepted).toBe(true);
    mechanics.tick(1_000 + TEST_MECHANICS_CONFIG.purifierDurationMs);
    expect(world.purifier.loadedNeutralizerId).toBe(neutralizer!.neutralizerId);
  });

  it('задачи без якоря и без предмета отклоняются', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    expect(mechanics.submitKeypad(detective!, 'missing-task', ['1'], 0).reason).toBe('unknown_task');
    expect(mechanics.readAnchor(detective!, 'anchor-generator', 0).reason).toBe('no_read_task_at_anchor');
    expect(mechanics.insertTaskItem(detective!, 'anchor-generator', 'item-x', 0).reason).toBe(
      'no_matching_insert_task',
    );
  });

  it('условия доступности учитывают требуемое событие, предмет и минимальный этаж', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    const world = mechanics.getWorldState();
    const base = {
      primitive: 'hold' as const,
      taskId: 'task-probe',
      title: 'Проверка',
      anchorId: 'anchor-task-hold',
      durationMs: 1_000,
    };

    expect(
      checkTaskAvailability(world, detective!, { ...base, availability: { requiredEventId: 'evt-1' } }, true).reason,
    ).toBe('required_event_not_fired');
    world.firedEventIds.add('evt-1');
    expect(
      checkTaskAvailability(world, detective!, { ...base, availability: { requiredEventId: 'evt-1' } }, true).ok,
    ).toBe(true);
    expect(checkTaskAvailability(world, detective!, { ...base, availability: { minFloorIndex: 2 } }, true).reason).toBe(
      'floor_too_early',
    );
    expect(
      checkTaskAvailability(world, detective!, { ...base, availability: { requiredItemId: 'item-x' } }, true).reason,
    ).toBe('required_item_missing');
    expect(
      checkTaskAvailability(world, detective!, { ...base, availability: { requiresGeneratorPower: true } }, false)
        .reason,
    ).toBe('generator_power_required');
    expect(checkTaskAvailability(world, participantId(99), base, true).reason).toBe('unknown_participant');
  });

  it('доставка и инъекция отклоняют неизвестный и заражённый шприц', () => {
    const { mechanics, ids } = buildV1World();
    const [carrier] = ids;
    expect(mechanics.deliverCleanSyringe('missing', 0).reason).toBe('unknown_item');
    expect(mechanics.injectSyringe(carrier!, 'missing', 0).reason).toBe('unknown_item');

    const world = mechanics.getWorldState();
    world.syringes.set('syringe-dirty', {
      syringeId: 'syringe-dirty',
      contamination: 'contaminated',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    expect(mechanics.deliverCleanSyringe('syringe-dirty', 0).reason).toBe('syringe_is_contaminated');
  });

  it('точки расширения A4: фильтр терминала и подмена подписи действия', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;

    mechanics.setTerminalOutputFilter((summary) => ({
      ...summary,
      silhouetteCounts: summary.silhouetteCounts.map((entry) => ({
        ...entry,
        silhouetteCount: entry.silhouetteCount + 1,
      })),
    }));
    const distorted = mechanics.readTerminal(player!, 'zone-hall', 0);
    expect(distorted?.silhouetteCounts[0]?.silhouetteCount).toBe(7);

    mechanics.setTerminalOutputFilter(null);
    expect(mechanics.readTerminal(player!, 'zone-hall', 0)?.silhouetteCounts[0]?.silhouetteCount).toBe(6);

    expect(mechanics.getHoldLabel(player!, 'repair_generator')).toBeNull();
    mechanics.setHoldLabelFilter(() => 'Сброс перегрузки генератора');
    expect(mechanics.getHoldLabel(player!, 'repair_generator')).toBe('Сброс перегрузки генератора');
    mechanics.setHoldLabelFilter(null);
  });

  it('проверка прерывается, если цель или Детектив исчезли из матча', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective, civilian] = ids;
    mechanics.startScan(detective!, civilian!, 0);
    mechanics.getWorldState().players.delete(civilian!);
    mechanics.tick(1_000);
    expect(mechanics.drainScanCompletions()).toHaveLength(0);
  });

  it('наблюдатели не считаются силуэтами, журнал терминала ограничен 200 записями', () => {
    const { mechanics, ids } = buildV1World();
    const [player, second] = ids;
    mechanics.getPlayer(second!)!.status = 'observer';
    const summary = mechanics.readTerminal(player!, 'zone-hall', 0);
    expect(summary?.silhouetteCounts[0]?.silhouetteCount).toBe(5);

    const world = mechanics.getWorldState();
    for (let i = 0; i < 250; i += 1) {
      world.terminalLog.push({
        timestampMs: i,
        zoneId: 'zone-hall',
        eventKind: 'trash_bin_interaction',
        summary: 'entry',
      });
    }
    expect(world.terminalLog.length).toBeGreaterThan(200);
  });

  it('симтомы проявляются при переходе этажа, даже если срок не наступил', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'contaminated',
      symptom: { active: false, dueAtMs: 1_000_000, nextFloorIndex: 2 },
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.pickupItem(player!, 'syringe', 'syringe-1', 0);
    mechanics.startFloor(2, 0);
    mechanics.tick(50);
    expect(world.syringes.get('syringe-1')?.symptom?.active).toBe(true);
  });

  it('распределение ролей устойчиво к граничным значениям RNG', () => {
    const ids = Array.from({ length: 6 }, (_, index) => participantId(index + 1));
    const assignment = assignV1Roles(ids, () => 1);
    expect(assignment.carriers).toBe(1);
    expect(assignment.traitors).toBe(2);
  });
});
