import { describe, expect, it } from 'vitest';

import {
  advanceRoleAwareness,
  appendTerminalEvent,
  appendTerminalLog,
  buildTerminalSummary,
  contaminateSyringe,
  countSilhouettes,
  generatorStateFor,
  generatorPowered,
  interactWithTrashBin,
  isInZone,
  issueCleanSyringes,
  loadPurifier,
  pickupItem,
  repairGenerator,
  resetScanCountersForFloor,
  sabotageGenerator,
  spawnNeutralizers,
  tickGeneratorCooldown,
  tickPurifier,
  tickSyringeSymptoms,
} from '@mnemosin/core';

import { buildV1World, participantId, TEST_MECHANICS_CONFIG } from './v1-mechanics-fixtures.js';

/**
 * Дополнительное покрытие граничных ветвей механик v1 (Шаг A3).
 *
 * Здесь вызываются чистые доменные функции напрямую — чтобы проверить все
 * причины отказов, которые иначе недостижимы через фасад.
 */
describe('механики v1: чистые функции и причины отказов', () => {
  it('генератор: все причины отказа саботажа и ремонта', () => {
    const { mechanics, ids } = buildV1World();
    const [player, traitor] = ids;
    const world = mechanics.getWorldState();

    expect(sabotageGenerator(world, participantId(99), 0).reason).toBe('unknown_participant');
    expect(sabotageGenerator(world, player!, 0).reason).toBe('not_a_traitor');
    // На исправном генераторе ремонт не нужен.
    expect(repairGenerator(world, player!, 0, 100).reason).toBe('generator_is_online');
    world.players.get(traitor!)!.status = 'observer';
    expect(sabotageGenerator(world, traitor!, 0).reason).toBe('participant_not_active');
    world.players.get(traitor!)!.status = 'active';

    expect(sabotageGenerator(world, traitor!, 0).ok).toBe(true);
    expect(sabotageGenerator(world, traitor!, 0).reason).toBe('already_sabotaged');

    expect(repairGenerator(world, participantId(99), 0, 100).reason).toBe('unknown_participant');
    world.players.get(player!)!.status = 'observer';
    expect(repairGenerator(world, player!, 0, 100).reason).toBe('participant_not_active');
    world.players.get(player!)!.status = 'active';

    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    pickupItem(world, player!, 'syringe', 'syringe-1', 0);
    expect(repairGenerator(world, player!, 0, 100).reason).toBe('active_slot_occupied');

    // Кулдаун тикает только при включённом генераторе.
    tickGeneratorCooldown(world, 10_000);
    expect(world.generator.sabotageCooldownRemainingMs).toBe(0);
    world.generator.status = 'online';
    world.generator.sabotageCooldownRemainingMs = 5_000;
    tickGeneratorCooldown(world, 1_000);
    expect(world.generator.sabotageCooldownRemainingMs).toBe(4_000);
  });

  it('генератор: фабрика состояния даёт запасные якоря при пустом манифесте', () => {
    const state = generatorStateFor('anchor-x', TEST_MECHANICS_CONFIG);
    expect(state.anchorId).toBe('anchor-x');
    expect(state.status).toBe('online');
    expect(state.sabotageHoldMs).toBe(TEST_MECHANICS_CONFIG.generatorSabotageHoldMs);
  });

  it('заражение: все причины отказа', () => {
    const { mechanics, ids } = buildV1World();
    const [player, traitor] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });

    expect(contaminateSyringe(world, participantId(99), 'syringe-1', 0, TEST_MECHANICS_CONFIG).reason).toBe(
      'unknown_participant',
    );
    expect(contaminateSyringe(world, player!, 'syringe-1', 0, TEST_MECHANICS_CONFIG).reason).toBe('not_a_traitor');
    world.players.get(traitor!)!.status = 'observer';
    expect(contaminateSyringe(world, traitor!, 'syringe-1', 0, TEST_MECHANICS_CONFIG).reason).toBe(
      'participant_not_active',
    );
    world.players.get(traitor!)!.status = 'active';
    world.currentFloorIndex = 1;
    expect(contaminateSyringe(world, traitor!, 'syringe-1', 0, TEST_MECHANICS_CONFIG).reason).toBe('floor_too_early');
    world.currentFloorIndex = 2;
    expect(contaminateSyringe(world, traitor!, 'missing', 0, TEST_MECHANICS_CONFIG).reason).toBe('unknown_item');
    expect(contaminateSyringe(world, traitor!, 'syringe-1', 0, TEST_MECHANICS_CONFIG).reason).toBe(
      'syringe_not_available',
    );

    world.players.get(traitor!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };
    expect(contaminateSyringe(world, traitor!, 'syringe-1', 0, TEST_MECHANICS_CONFIG).ok).toBe(true);
    world.contaminationsThisFloor = 0;
    expect(contaminateSyringe(world, traitor!, 'syringe-1', 0, TEST_MECHANICS_CONFIG).reason).toBe(
      'already_contaminated',
    );
  });

  it('установка очистки: неизвестный предмет и занятый другим игроком шприц', () => {
    const { mechanics, ids } = buildV1World();
    const [player, other] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: other!,
      purifierSlotId: null,
    });
    world.players.get(player!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };
    expect(loadPurifier(world, player!, 'anchor-purifier', 'syringe-1', true).reason).toBe('item_already_held');

    world.players.get(player!)!.inventory.activeSlot = { kind: 'task_item', itemId: 'item-x' };
    expect(loadPurifier(world, player!, 'anchor-purifier', 'item-x', true).reason).toBe('item_not_accepted');
  });

  it('установка очистки: пауза, возобновление и завершение без питания', () => {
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
    spawnNeutralizers(world, 1, () => '00000000-0000-4000-8000-0000000000a1');
    const [neutralizer] = [...world.neutralizers.values()];

    pickupItem(world, player!, 'syringe', 'syringe-1', 0);
    loadPurifier(world, player!, 'anchor-purifier', 'syringe-1', true);
    pickupItem(world, player!, 'neutralizer', neutralizer!.neutralizerId, 0);
    loadPurifier(world, player!, 'anchor-purifier', neutralizer!.neutralizerId, true);
    expect(world.purifier.status).toBe('purifying');

    // Без питания — пауза с сохранением прогресса.
    tickPurifier(world, 100, false);
    expect(world.purifier.status).toBe('paused_no_power');
    const paused = world.purifier.progressMs;

    // С питанием — продолжение и завершение.
    tickPurifier(world, 100, true);
    expect(world.purifier.status).toBe('purifying');
    for (let i = 0; i < 200; i += 1) tickPurifier(world, 100, true);
    expect(world.purifier.status).toBe('completed');
    expect(world.purifier.progressMs).toBeGreaterThan(paused);
    expect(world.syringes.get('syringe-1')!.contamination).toBe('clean');

    // Повторный тик завершённой установки ничего не делает.
    expect(tickPurifier(world, 100, true).completed).toBe(false);
  });

  it('выдача шприцов и флаконов создаёт сущности и увеличивает счётчик', () => {
    const { mechanics } = buildV1World();
    const world = mechanics.getWorldState();
    const syringes = issueCleanSyringes(world, 2, () => '00000000-0000-4000-8000-0000000000b1');
    expect(syringes).toHaveLength(2);
    expect(world.issuedSyringeCount).toBe(2);
    const neutralizers = spawnNeutralizers(world, 1, () => '00000000-0000-4000-8000-0000000000c1');
    expect(neutralizers).toHaveLength(1);
  });

  it('симптомы не проявляются, пока не наступил срок или не сменился этаж', () => {
    const { mechanics } = buildV1World();
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'contaminated',
      symptom: { active: false, dueAtMs: 10_000, nextFloorIndex: 3 },
      holderParticipantId: null,
      purifierSlotId: null,
    });
    tickSyringeSymptoms(world, 1_000);
    expect(world.syringes.get('syringe-1')!.symptom?.active).toBe(false);
    tickSyringeSymptoms(world, 20_000);
    expect(world.syringes.get('syringe-1')!.symptom?.active).toBe(true);
  });

  it('урна и терминал: журнал ограничен, зоны считаются по прямоугольнику', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    const world = mechanics.getWorldState();

    for (let i = 0; i < 205; i += 1) {
      appendTerminalLog(world, {
        timestampMs: i,
        zoneId: 'zone-hall',
        eventKind: 'trash_bin_interaction',
        summary: 'entry',
      });
    }
    expect(world.terminalLog.length).toBe(200);

    appendTerminalEvent(world, 'power_restored', 'zone-hall', 'Питание восстановлено', 1);
    expect(world.terminalLog.at(-1)?.eventKind).toBe('power_restored');

    const manifest = mechanics.getCurrentManifest()!;
    const zone = manifest.zones[0]!;
    expect(isInZone({ x: 1.5, y: 1.5 }, zone)).toBe(true);
    expect(isInZone({ x: 40, y: 40 }, zone)).toBe(false);
    expect(countSilhouettes(world, manifest)[0]?.silhouetteCount).toBe(6);

    expect(generatorPowered(world)).toBe(true);
    const summary = buildTerminalSummary(world, manifest, 'zone-hall', 0);
    expect(summary?.powered).toBe(true);
    world.generator.status = 'sabotaged';
    expect(buildTerminalSummary(world, manifest, 'zone-hall', 0)).toBeNull();

    const discarded = interactWithTrashBin(world, player!, 'zone-hall', 0);
    expect(discarded.discardedEvidence).toBe(false);
  });

  it('осознание роли повторно не меняется', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor] = ids;
    const player = mechanics.getPlayer(traitor!)!;
    expect(advanceRoleAwareness(player, 1)).toBe(false);
    expect(advanceRoleAwareness(player, 3)).toBe(false);
  });

  it('счётчики проверок сбрасываются при смене этажа', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective, civilian] = ids;
    mechanics.startScan(detective!, civilian!, 0);
    const world = mechanics.getWorldState();
    resetScanCountersForFloor(world);
    expect(world.scanStateByDetective.get(detective!)?.scansUsedThisFloor).toBe(0);
  });
});
