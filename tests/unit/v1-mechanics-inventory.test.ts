import { describe, expect, it } from 'vitest';

import { buildV1World, TEST_MECHANICS_CONFIG } from './v1-mechanics-fixtures.js';

/**
 * Инвентарь, передача предметов, заражение шприца и очистка (Шаг A3).
 */
describe('механики v1: инвентарь, заражение и очистка', () => {
  it('занятый шприцем активный слот блокирует подбор предмета задачи', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });

    expect(mechanics.pickupItem(player!, 'syringe', 'syringe-1', 0).outcome).toBe('picked_up');
    const blocked = mechanics.pickupItem(player!, 'task_item', 'item-syringe', 0);
    expect(blocked.outcome).toBe('rejected');
    expect(blocked.reason).toBe('active_slot_occupied');
  });

  it('передача предмета двусторонняя: без подтверждения предмет не переходит', () => {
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
    expect(world.players.get(to!)!.inventory.activeSlot.kind).toBe('empty');

    const transferId = [...world.transfers.keys()][0]!;
    expect(mechanics.acceptTransfer(transferId, 100).outcome).toBe('transferred');
    expect(world.players.get(from!)!.inventory.activeSlot.kind).toBe('empty');
    expect(world.players.get(to!)!.inventory.activeSlot).toEqual({
      kind: 'syringe',
      syringeId: 'syringe-1',
    });
    expect(world.syringes.get('syringe-1')!.holderParticipantId).toBe(to);
  });

  it('получатель может отказаться от передачи', () => {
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
    expect(mechanics.rejectTransfer(transferId).outcome).toBe('rejected');
    expect(world.transfers.get(transferId)?.status).toBe('rejected');
    expect(world.players.get(from!)!.inventory.activeSlot.kind).toBe('syringe');
  });

  it('заражение запрещено на 1-м этаже, Носителю и мирному', () => {
    const { mechanics, ids } = buildV1World();
    const [carrier, traitor, , detective] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });

    // 1-й этаж: заражение недоступно даже Предателю.
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 0).reason).toBe('floor_too_early');

    mechanics.startFloor(2, 1_000);
    world.players.get(traitor!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };

    expect(mechanics.startHold(carrier!, 'anchor-generator', 'contaminate_syringe', 1_000).reason).toBe(
      'not_a_traitor',
    );
    expect(mechanics.startHold(detective!, 'anchor-generator', 'contaminate_syringe', 1_000).reason).toBe(
      'not_a_traitor',
    );
  });

  it('заражение Предателем переводит шприц в contaminated, даёт улику и отложенные симптомы', () => {
    const { mechanics, lifecycle, ids } = buildV1World();
    const [, traitor] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.startFloor(2, 0);
    world.players.get(traitor!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };

    expect(mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.contaminateHoldMs);

    const syringe = world.syringes.get('syringe-1')!;
    expect(syringe.contamination).toBe('contaminated');
    // Заражение завершается в момент окончания удержания (4 с) — отсчёт симптомов идёт от него.
    expect(syringe.symptom?.dueAtMs).toBe(
      TEST_MECHANICS_CONFIG.contaminateHoldMs + TEST_MECHANICS_CONFIG.symptomDelayMs,
    );
    expect(syringe.symptom?.nextFloorIndex).toBe(3);
    expect(world.players.get(traitor!)!.inventory.hiddenSlot.kind).toBe('evidence_capsule');
    // Датчик дезактивации работает только в фазе шлюза (A2), вне шлюза он не горит.
    expect(lifecycle.getState().deactivationSensor.evidenceDetected).toBe(false);
  });

  it('тихий щелчок звучит на третьей секунде и не содержит playerId или роли', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.startFloor(2, 0);
    world.players.get(traitor!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };
    mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 0);

    mechanics.tick(TEST_MECHANICS_CONFIG.contaminateClickAtMs);
    const events = mechanics.drainLocalAudioEvents();
    expect(events).toHaveLength(1);
    expect(events[0]?.kind).toBe('soft_click');
    expect(JSON.stringify(events[0])).not.toContain('playerId');
    expect(JSON.stringify(events[0])).not.toContain('traitor');
  });

  it('лимит заражений — одно на этаж на всю команду предателей', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitorA, traitorB] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    world.syringes.set('syringe-2', {
      syringeId: 'syringe-2',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.startFloor(2, 0);
    world.players.get(traitorA!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };

    expect(mechanics.startHold(traitorA!, 'anchor-generator', 'contaminate_syringe', 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.contaminateHoldMs);

    world.players.get(traitorB!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-2' };
    expect(mechanics.startHold(traitorB!, 'anchor-generator', 'contaminate_syringe', 10_000).reason).toBe(
      'contamination_limit_reached',
    );
  });

  it('очистка требует питания генератора: без него установка на паузе, после починки — завершение', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'contaminated',
      symptom: { active: false, dueAtMs: 100_000, nextFloorIndex: 3 },
      holderParticipantId: null,
      purifierSlotId: null,
    });
    mechanics.startFloor(2, 0);
    const [neutralizer] = [...world.neutralizers.values()];
    expect(neutralizer).toBeDefined();

    // Загружаем шприц и нейтрализатор в установку.
    mechanics.pickupItem(player!, 'syringe', 'syringe-1', 0);
    expect(mechanics.loadIntoPurifier(player!, 'syringe-1', 0).outcome).toBe('inserted');
    mechanics.pickupItem(player!, 'neutralizer', neutralizer!.neutralizerId, 0);
    expect(mechanics.loadIntoPurifier(player!, neutralizer!.neutralizerId, 0).outcome).toBe('inserted');
    expect(world.purifier.status).toBe('purifying');

    // Саботаж генератора: установка встаёт на паузу с сохранением прогресса.
    world.generator.status = 'sabotaged';
    mechanics.tick(50);
    expect(world.purifier.status).toBe('paused_no_power');
    const pausedProgress = world.purifier.progressMs;

    // Починка: работа продолжается и завершается.
    world.generator.status = 'online';
    mechanics.tick(50);
    expect(world.purifier.status).toBe('purifying');
    for (let i = 0; i < 400; i += 1) mechanics.tick(50 + (i + 1) * 50);
    expect(world.purifier.status).toBe('completed');
    expect(world.purifier.progressMs).toBeGreaterThan(pausedProgress);
    expect(world.syringes.get('syringe-1')!.contamination).toBe('clean');
    expect(world.syringes.get('syringe-1')!.symptom?.dueAtMs).toBeNull();
    expect(world.neutralizers.get(neutralizer!.neutralizerId)?.consumed).toBe(true);
  });
});
