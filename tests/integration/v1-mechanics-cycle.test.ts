import { describe, expect, it } from 'vitest';

import { buildV1World, TEST_MECHANICS_CONFIG } from '../unit/v1-mechanics-fixtures.js';

/**
 * Сквозной сценарий механик v1 поверх greybox-карты P03 (Шаг A3).
 *
 * Сценарий: 6 игроков → 1-й этаж → выход из 1-го шлюза и выдача 2 чистых
 * шприцов → саботаж и починка генератора → заражение шприца Предателем →
 * сброс улики в урну (датчик дезактивации гаснет) → очистка шприца на
 * установке → финальная инъекция Носителю.
 */
describe('механики v1: сквозной цикл на greybox-карте', () => {
  it('проходит цикл от 1-го этажа до победы мирных', () => {
    const { lifecycle, mechanics, ids } = buildV1World({ totalFloors: 3 });
    const [carrier, traitor, , detective] = ids;
    const world = mechanics.getWorldState();

    // Старт партии и 1-й этаж.
    lifecycle.start(0);
    mechanics.startFloor(1, 0);
    expect(world.currentFloorIndex).toBe(1);
    expect(world.syringes.size).toBe(0);

    // Завершение 1-го этажа → эвакуация → шлюз.
    lifecycle.completeFloor(1_000);
    expect(lifecycle.getState().phase).toBe('evacuation');
    for (const id of ids) lifecycle.markReachedAirlock(id, 1_100);
    lifecycle.tick(16_000);
    expect(lifecycle.getState().phase).toBe('airlock');

    // Выход из 1-го шлюза: досрочная готовность всех живых игроков.
    for (const id of ids) lifecycle.setAirlockReady(id, 16_100);
    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
    expect(lifecycle.getState().worldEpoch).toBe(2);

    // 2 чистых шприца выданы на выходе из 1-го шлюза: синхронизация — на тике.
    expect(lifecycle.getState().cleanSyringesIssued).toBe(2);
    mechanics.tick(16_150);
    expect(world.syringes.size).toBe(2);

    // 2-й этаж: Предатель заражает шприц из рук.
    mechanics.startFloor(2, 16_200);
    const [syringeId] = [...world.syringes.keys()];
    mechanics.pickupItem(traitor!, 'syringe', syringeId!, 16_200);
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 16_200).accepted).toBe(true);
    mechanics.tick(16_200 + TEST_MECHANICS_CONFIG.contaminateHoldMs);
    expect(world.syringes.get(syringeId!)?.contamination).toBe('contaminated');
    expect(world.players.get(traitor!)!.inventory.hiddenSlot.kind).toBe('evidence_capsule');

    // Саботаж генератора гасит терминал и ставит очистку на паузу.
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'sabotage_generator', 20_000).accepted).toBe(true);
    mechanics.tick(20_000 + TEST_MECHANICS_CONFIG.generatorSabotageHoldMs);
    expect(world.generator.status).toBe('sabotaged');
    expect(mechanics.readTerminal(detective!, 'zone-hall', 24_000)).toBeNull();

    // Починка генератора возвращает питание.
    expect(mechanics.startHold(detective!, 'anchor-generator', 'repair_generator', 25_000).accepted).toBe(true);
    mechanics.tick(25_000 + TEST_MECHANICS_CONFIG.generatorRepairHoldMs);
    expect(world.generator.status).toBe('online');

    // Сброс улики в урну: датчик дезактивации гаснет.
    expect(mechanics.startHold(traitor!, 'anchor-trash-bin', 'discard_evidence', 31_000).accepted).toBe(true);
    mechanics.tick(31_000 + TEST_MECHANICS_CONFIG.trashBinHoldMs);
    expect(world.players.get(traitor!)!.inventory.hiddenSlot.kind).toBe('empty');

    // Очистка заражённого шприца на установке: нужен нейтрализатор и питание.
    const [neutralizer] = [...world.neutralizers.values()];
    expect(neutralizer).toBeDefined();
    const contaminated = [...world.syringes.values()].find((syringe) => syringe.contamination === 'contaminated');
    expect(contaminated).toBeDefined();

    // Освобождаем активный слот Предателя и передаём шприц Носителю.
    mechanics.requestTransfer(traitor!, carrier!, contaminated!.syringeId, 35_000);
    const transferId = [...world.transfers.keys()].at(-1)!;
    mechanics.acceptTransfer(transferId, 35_100);

    // Активный слот один: сначала шприц уходит в установку, затем нейтрализатор.
    expect(mechanics.loadIntoPurifier(carrier!, contaminated!.syringeId, 35_400).outcome).toBe('inserted');
    mechanics.pickupItem(carrier!, 'neutralizer', neutralizer!.neutralizerId, 35_500);
    expect(mechanics.loadIntoPurifier(carrier!, neutralizer!.neutralizerId, 35_600).outcome).toBe('inserted');
    expect(world.purifier.status).toBe('purifying');

    for (let i = 0; i < 400; i += 1) {
      mechanics.tick(35_600 + (i + 1) * 50);
      if (world.purifier.status === 'completed') break;
    }
    expect(world.purifier.status).toBe('completed');
    expect(world.syringes.get(contaminated!.syringeId)?.contamination).toBe('clean');

    // Финальный этаж: доставка 2 чистых шприцов и инъекция Носителю.
    lifecycle.completeFloor(40_000);
    for (const id of ids) lifecycle.markReachedAirlock(id, 40_100);
    lifecycle.tick(56_000);
    expect(lifecycle.getState().phase).toBe('airlock');
    for (const id of ids) lifecycle.setAirlockReady(id, 56_100);
    expect(lifecycle.getState().currentFloorIndex).toBe(3);

    mechanics.startFloor(3, 56_200);
    const cleanSyringes = [...world.syringes.values()].filter((syringe) => syringe.contamination === 'clean');
    expect(cleanSyringes.length).toBeGreaterThanOrEqual(2);

    // Два чистых шприца доставлены на финальный этаж.
    expect(mechanics.deliverCleanSyringe(cleanSyringes[0]!.syringeId, 56_500).outcome).toBe('delivered');
    expect(mechanics.deliverCleanSyringe(cleanSyringes[1]!.syringeId, 56_600).outcome).toBe('delivered');
    expect(lifecycle.getState().cleanSyringesDelivered).toBe(2);

    // Инъекция Носителю — победа мирных.
    expect(mechanics.injectSyringe(carrier!, cleanSyringes[0]!.syringeId, 57_000).outcome).toBe('injected');
    expect(lifecycle.getState().result?.outcome).toBe('civilians_win');
    expect(lifecycle.getState().result?.reason).toBe('two_clean_syringes_delivered');
  });

  it('заражение шприца и инъекция заражённого обрывают цикл', () => {
    const { lifecycle, mechanics, ids } = buildV1World({ totalFloors: 3 });
    const [carrier, traitor] = ids;
    const world = mechanics.getWorldState();

    lifecycle.start(0);
    mechanics.startFloor(1, 0);
    lifecycle.completeFloor(1_000);
    for (const id of ids) lifecycle.markReachedAirlock(id, 1_100);
    lifecycle.tick(16_000);
    for (const id of ids) lifecycle.setAirlockReady(id, 16_100);
    mechanics.startFloor(2, 16_200);

    const [syringeId] = [...world.syringes.keys()];
    mechanics.pickupItem(traitor!, 'syringe', syringeId!, 16_200);
    mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 16_200);
    mechanics.tick(16_200 + TEST_MECHANICS_CONFIG.contaminateHoldMs);
    expect(world.syringes.get(syringeId!)?.contamination).toBe('contaminated');

    lifecycle.completeFloor(20_000);
    for (const id of ids) lifecycle.markReachedAirlock(id, 20_100);
    lifecycle.tick(36_000);
    for (const id of ids) lifecycle.setAirlockReady(id, 36_100);
    mechanics.startFloor(3, 36_200);

    expect(mechanics.injectSyringe(carrier!, syringeId!, 37_000).outcome).toBe('injected');
    expect(lifecycle.getState().result?.outcome).toBe('civilians_lose');
    expect(lifecycle.getState().result?.reason).toBe('contaminated_syringe_injected');
  });
});
