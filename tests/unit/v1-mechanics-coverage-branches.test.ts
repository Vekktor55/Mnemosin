import { describe, expect, it } from 'vitest';

import { MatchId } from '@mnemosin/contracts';
import {
  advanceTaskProgress,
  assignV1Roles,
  checkTaskAvailability,
  completeTask,
  countSilhouettes,
  findTask,
  loadPurifier,
  pickupItem,
  startTaskHold,
  submitKeypadSequence,
  V1MatchLifecycle,
  V1Mechanics,
} from '@mnemosin/core';

import {
  buildV1World,
  GREYBOX_MANIFEST,
  participantId,
  TEST_MATCH_CONFIG,
  TEST_MECHANICS_CONFIG,
} from './v1-mechanics-fixtures.js';

/**
 * Добор покрытия ветвей механик v1 (Шаг A3): проверки, которые нельзя
 * получить через обычный игровой сценарий — отказы валидации, исчезновение
 * участников, отсутствие манифеста этажа и прямые вызовы доменных функций.
 */
describe('механики v1: добор покрытия ветвей', () => {
  it('механики без манифестов используют запасные якоря приборов', () => {
    const lifecycle = new V1MatchLifecycle({
      matchId: MatchId.parse('00000000-0000-4000-8000-00000000cafe'),
      config: TEST_MATCH_CONFIG,
      participants: [{ participantId: participantId(1), role: 'carrier', status: 'active' }],
      floors: [
        { floorIndex: 1, floorId: 'floor-1' },
        { floorIndex: 2, floorId: 'floor-2' },
        { floorIndex: 3, floorId: 'floor-3' },
      ],
      minPlayers: 1,
    });
    const mechanics = new V1Mechanics({
      lifecycle,
      floors: [],
      players: [],
      config: TEST_MECHANICS_CONFIG,
      idGenerator: () => '00000000-0000-4000-8000-0000000000d1',
    });
    expect(mechanics.getWorldState().generator.anchorId).toBe('generator');
    expect(mechanics.getWorldState().purifier.anchorId).toBe('purifier');
    expect(mechanics.getCurrentManifest()).toBeNull();
  });

  it('удержание не теряется, если манифест исчез, а участник вышел из матча', () => {
    const { mechanics, ids } = buildV1World();
    const [player, , traitor] = ids;

    // Задача в удержании: манифест исчезает до завершения.
    expect(mechanics.startHold(player!, 'anchor-task-hold', 'generic_task', 0)).toEqual({
      accepted: true,
    });
    mechanics.getWorldState().currentFloorIndex = 99;
    mechanics.tick(6_000);

    // Участник исчезает до завершения удержания.
    mechanics.getWorldState().currentFloorIndex = 1;
    expect(mechanics.startHold(traitor!, 'anchor-task-hold', 'fake_task', 0).accepted).toBe(true);
    mechanics.getWorldState().players.delete(traitor!);
    mechanics.tick(12_000);
    expect(mechanics.getWorldState().holds.size).toBe(0);
  });

  it('удержание саботажа без шприца в руках завершается без заражения', () => {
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
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 0).accepted).toBe(true);

    // Шприц исчезает из рук до завершения удержания.
    world.players.get(traitor!)!.inventory.activeSlot = { kind: 'empty' };
    world.syringes.delete('syringe-1');
    mechanics.tick(TEST_MECHANICS_CONFIG.contaminateHoldMs);
    expect(world.contaminationsThisFloor).toBe(0);
  });

  it('валидация удержания отвергает занятый генератор, саботаж в кулдауне и неверные якоря', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor, , detective] = ids;
    const world = mechanics.getWorldState();

    // Генератор исправен — ремонт не нужен.
    expect(mechanics.startHold(detective!, 'anchor-generator', 'repair_generator', 0).reason).toBe(
      'generator_is_online',
    );
    // Саботаж не по генератору.
    expect(mechanics.startHold(traitor!, 'anchor-task-hold', 'sabotage_generator', 0).reason).toBe(
      'not_a_generator_anchor',
    );
    // Уже саботирован.
    world.generator.status = 'sabotaged';
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'sabotage_generator', 0).reason).toBe('already_sabotaged');
    // Кулдаун после починки.
    world.generator.status = 'online';
    world.generator.sabotageCooldownRemainingMs = 1_000;
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'sabotage_generator', 0).reason).toBe('sabotage_cooldown');
    // Очистка без предмета в руках.
    expect(mechanics.startHold(detective!, 'anchor-purifier', 'purify_syringe', 0).reason).toBe('item_not_accepted');
  });

  it('общая задача без требуемого предмета отклоняется на старте удержания', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    expect(mechanics.startHold(detective!, 'anchor-task-pickup', 'generic_task', 0).reason).toBe(
      'required_item_missing',
    );
  });

  it('заражение возможно по шприцу, загруженному в установку очистки', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor] = ids;
    const world = mechanics.getWorldState();
    mechanics.startFloor(2, 0);
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'clean',
      symptom: null,
      holderParticipantId: null,
      purifierSlotId: null,
    });
    world.purifier.loadedSyringeId = 'syringe-1';
    world.purifier.status = 'paused_no_power';
    expect(mechanics.startHold(traitor!, 'anchor-generator', 'contaminate_syringe', 0).accepted).toBe(true);
  });

  it('подбор и передача отклоняются для участника-наблюдателя', () => {
    const { mechanics, ids } = buildV1World();
    const [player, other] = ids;
    const world = mechanics.getWorldState();
    world.players.get(player!)!.status = 'observer';
    expect(mechanics.pickupItem(player!, 'task_item', 'item-x', 0).reason).toBe('participant_not_active');
    expect(mechanics.requestTransfer(player!, other!, 'item-x', 0).reason).toBe('participant_not_active');
  });

  it('передача отклоняется, если предмет исчез или участник вышел', () => {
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

    // Предмет исчез из активного слота.
    world.players.get(from!)!.inventory.activeSlot = { kind: 'empty' };
    expect(mechanics.acceptTransfer(transferId, 0).reason).toBe('item_not_held');

    // Получатель исчез из матча — отдельная передача.
    world.players.get(from!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-1' };
    mechanics.requestTransfer(from!, to!, 'syringe-1', 0);
    const secondTransferId = [...world.transfers.keys()].at(-1)!;
    world.players.delete(to!);
    expect(mechanics.acceptTransfer(secondTransferId, 0).reason).toBe('unknown_participant');
  });

  it('проверка Детектива невозможна для наблюдателя и для отсутствующей цели', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective, civilian] = ids;
    mechanics.getPlayer(civilian!)!.status = 'observer';
    expect(mechanics.startScan(detective!, civilian!, 0).reason).toBe('participant_not_active');
    expect(mechanics.startScan(detective!, participantId(99), 0).reason).toBe('unknown_participant');
    mechanics.getPlayer(detective!)!.status = 'observer';
    expect(mechanics.startScan(detective!, civilian!, 0).reason).toBe('participant_not_active');
  });

  it('распределение ролей устойчиво к нечисловому значению RNG', () => {
    const ids = Array.from({ length: 6 }, (_, index) => participantId(index + 1));
    const assignment = assignV1Roles(ids, () => Number.NaN);
    expect(assignment.carriers).toBe(1);
  });

  it('доступность задачи: наблюдатель и предмет в другом слоте', () => {
    const { mechanics, ids } = buildV1World();
    const [player, , , detective] = ids;
    const world = mechanics.getWorldState();
    const base = {
      primitive: 'hold' as const,
      taskId: 'task-probe',
      title: 'Проверка',
      anchorId: 'anchor-task-hold',
      durationMs: 1_000,
    };

    world.players.get(player!)!.status = 'observer';
    expect(
      checkTaskAvailability(world, player!, { ...base, availability: { requiredItemId: 'item-x' } }, true).reason,
    ).toBe('participant_not_active');
    world.players.get(player!)!.status = 'active';

    // Предмет в активном слоте — условие выполнено.
    world.players.get(detective!)!.inventory.activeSlot = { kind: 'syringe', syringeId: 'item-x' };
    expect(
      checkTaskAvailability(world, detective!, { ...base, availability: { requiredItemId: 'item-x' } }, true).ok,
    ).toBe(true);
    world.players.get(detective!)!.inventory.activeSlot = { kind: 'neutralizer', neutralizerId: 'item-x' };
    expect(
      checkTaskAvailability(world, detective!, { ...base, availability: { requiredItemId: 'item-x' } }, true).ok,
    ).toBe(true);
  });

  it('движок задач: прогресс не накапливается после завершения, клавиатура проверяет длину', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective] = ids;
    const world = mechanics.getWorldState();
    const manifest = mechanics.getCurrentManifest()!;
    const task = findTask(manifest, 'task-hold-generator')!;

    startTaskHold(world, detective!, task);
    startTaskHold(world, detective!, task);
    advanceTaskProgress(world, task, 1_000);
    expect(world.taskRuntime.get('task-hold-generator')?.progressMs).toBe(1_000);
    completeTask(world, task, 0);
    advanceTaskProgress(world, task, 1_000);
    expect(world.taskRuntime.get('task-hold-generator')?.progressMs).toBe(1_000);

    const keypad = findTask(manifest, 'task-keypad-access')!;
    expect(submitKeypadSequence(world, detective!, keypad, ['4'], 0).reason).toBe('sequence_mismatch');
    expect(submitKeypadSequence(world, detective!, task, ['4'], 0).reason).toBe('not_a_keypad_task');
  });

  it('установка очистки отклоняет предмет, уже загруженный другим игроком', () => {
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
  });

  it('подбор шприца запускает отложенные симптомы, если срок уже наступил', () => {
    const { mechanics, ids } = buildV1World();
    const [player] = ids;
    const world = mechanics.getWorldState();
    world.syringes.set('syringe-1', {
      syringeId: 'syringe-1',
      contamination: 'contaminated',
      symptom: { active: false, dueAtMs: 0, nextFloorIndex: null },
      holderParticipantId: null,
      purifierSlotId: null,
    });
    pickupItem(world, player!, 'syringe', 'syringe-1', 1_000);
    expect(world.syringes.get('syringe-1')!.symptom?.active).toBe(true);
    expect(world.players.get(player!)!.symptomsActive).toBe(true);
  });

  it('сводка терминала считает только активных игроков, наблюдатели не видны', () => {
    const { mechanics, ids } = buildV1World();
    const [, second] = ids;
    mechanics.getPlayer(second!)!.status = 'observer';
    const manifest = mechanics.getCurrentManifest()!;
    expect(countSilhouettes(mechanics.getWorldState(), manifest)[0]?.silhouetteCount).toBe(5);
    expect(GREYBOX_MANIFEST.zones).toHaveLength(3);
  });
});
