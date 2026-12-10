import { describe, expect, it } from 'vitest';

import { assignV1Roles } from '@mnemosin/core';

import { buildV1World, participantId, TEST_MECHANICS_CONFIG } from './v1-mechanics-fixtures.js';

/**
 * Роли, асимметричная амнезия и контактная проверка Детектива (Шаг A3).
 *
 * Ключевой инвариант: результат проверки **одинаков** для остаточной улики
 * Предателя и для Носителя — по «остаточному химическому фону» вычислить,
 * кто перед Детективом, невозможно.
 */
describe('механики v1: роли и Детектив', () => {
  it('детерминированно назначает 1 Носителя, 2 Предателя и 1 Детектива на 6 игроков', () => {
    const ids = Array.from({ length: 6 }, (_, index) => participantId(index + 1));
    let seed = 42;
    const rng = (): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return seed / 2147483648;
    };
    const assignment = assignV1Roles(ids, rng);

    expect(assignment.carriers).toBe(1);
    expect(assignment.traitors).toBe(2);
    expect(assignment.detectives).toBe(1);
    expect(assignment.civilians).toBe(2);
    expect([...assignment.roles.values()].filter((role) => role === 'carrier')).toHaveLength(1);
  });

  it('одинаковый RNG даёт одинаковую расстановку ролей', () => {
    const ids = Array.from({ length: 6 }, (_, index) => participantId(index + 1));
    const makeRng = (): (() => number) => {
      let seed = 7;
      return () => {
        seed = (seed * 1103515245 + 12345) % 2147483648;
        return seed / 2147483648;
      };
    };
    const first = assignV1Roles(ids, makeRng());
    const second = assignV1Roles(ids, makeRng());
    expect([...first.roles.entries()]).toEqual([...second.roles.entries()]);
  });

  it('на малом составе назначает 1 Предателя и 1 Детектива', () => {
    const ids = Array.from({ length: 4 }, (_, index) => participantId(index + 1));
    const assignment = assignV1Roles(ids, () => 0.5);
    expect(assignment.traitors).toBe(1);
    expect(assignment.detectives).toBe(1);
    expect(assignment.civilians).toBe(1);
  });

  it('отказывается назначать роли составу меньше двух игроков', () => {
    expect(() => assignV1Roles([participantId(1)], () => 0.5)).toThrow(/минимум 2 участника/);
  });

  it('Предатель знает роль со старта, Детектив — на 1-м этаже, Носитель — на 2-м', () => {
    const { mechanics, ids } = buildV1World();
    const [carrier, traitor, , detective, civilian] = ids;

    expect(mechanics.getPlayer(traitor!)?.roleKnown).toBe(true);
    expect(mechanics.getPlayer(detective!)?.roleKnown).toBe(false);
    expect(mechanics.getPlayer(carrier!)?.roleKnown).toBe(false);
    expect(mechanics.getPlayer(civilian!)?.roleKnown).toBe(false);

    mechanics.startFloor(1, 0);
    expect(mechanics.getPlayer(detective!)?.roleKnown).toBe(true);
    expect(mechanics.getPlayer(detective!)?.roleRevealedAtFloorIndex).toBe(1);
    expect(mechanics.getPlayer(carrier!)?.roleKnown).toBe(false);

    mechanics.startFloor(2, 1_000);
    expect(mechanics.getPlayer(carrier!)?.roleKnown).toBe(true);
    expect(mechanics.getPlayer(carrier!)?.roleRevealedAtFloorIndex).toBe(2);
    expect(mechanics.getPlayer(civilian!)?.roleKnown).toBe(false);
  });

  it('проверка мирного без улики даёт отсутствие следа', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective, civilian] = ids;
    expect(mechanics.startScan(detective!, civilian!, 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.detectiveScanHoldMs);
    const [completion] = mechanics.drainScanCompletions();
    expect(completion?.result.residue).toBe('no_residue');
  });

  it('проверка Предателя с остаточной уликой даёт тот же след, что и у Носителя', () => {
    const { mechanics, ids } = buildV1World();
    const [carrier, traitor, , detective] = ids;
    const world = mechanics.getWorldState();
    world.players.get(traitor!)!.inventory.hiddenSlot = {
      kind: 'evidence_capsule',
      evidenceId: 'evidence-1',
      acquiredAtMs: 0,
    };

    expect(mechanics.startScan(detective!, traitor!, 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.detectiveScanHoldMs);
    const [traitorResult] = mechanics.drainScanCompletions();
    expect(traitorResult?.result.residue).toBe('residue_detected');

    // Кулдаун истекает только по тикам: прокручиваем его до нуля.
    const afterCooldown = TEST_MECHANICS_CONFIG.detectiveScanHoldMs + TEST_MECHANICS_CONFIG.detectiveScanCooldownMs;
    mechanics.tick(afterCooldown);
    expect(mechanics.startScan(detective!, carrier!, afterCooldown).accepted).toBe(true);
    mechanics.tick(afterCooldown + TEST_MECHANICS_CONFIG.detectiveScanHoldMs);
    const [carrierResult] = mechanics.drainScanCompletions();
    expect(carrierResult?.result.residue).toBe('residue_detected');
  });

  it('Предатель после сброса улики в урну больше не оставляет следа', () => {
    const { mechanics, ids } = buildV1World();
    const [, traitor, , detective] = ids;
    const world = mechanics.getWorldState();
    world.players.get(traitor!)!.inventory.hiddenSlot = {
      kind: 'evidence_capsule',
      evidenceId: 'evidence-1',
      acquiredAtMs: 0,
    };
    world.players.get(traitor!)!.inventory.hiddenSlot = { kind: 'empty' };

    expect(mechanics.startScan(detective!, traitor!, 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.detectiveScanHoldMs);
    const [completion] = mechanics.drainScanCompletions();
    expect(completion?.result.residue).toBe('no_residue');
  });

  it('цель, отошедшая от Детектива, прерывает проверку', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective, civilian] = ids;
    expect(mechanics.startScan(detective!, civilian!, 0).accepted).toBe(true);
    mechanics.getPlayer(civilian!)!.position = { x: 40, y: 40 };
    mechanics.tick(1_000);
    expect(mechanics.drainScanCompletions()).toHaveLength(0);
  });

  it('проверка ограничена двумя использованиями за этаж и кулдауном', () => {
    const { mechanics, ids } = buildV1World();
    const [, , , detective, civilian] = ids;
    expect(mechanics.startScan(detective!, civilian!, 0).accepted).toBe(true);
    mechanics.tick(TEST_MECHANICS_CONFIG.detectiveScanHoldMs);
    expect(mechanics.drainScanCompletions()).toHaveLength(1);

    // Кулдаун: проверка сразу после завершения отклоняется.
    expect(mechanics.startScan(detective!, civilian!, 10_000).reason).toBe('scan_cooldown');

    // После истечения кулдауна доступна вторая проверка этажа.
    const afterCooldown = TEST_MECHANICS_CONFIG.detectiveScanHoldMs + TEST_MECHANICS_CONFIG.detectiveScanCooldownMs;
    mechanics.tick(afterCooldown);
    expect(mechanics.startScan(detective!, civilian!, afterCooldown).accepted).toBe(true);
    mechanics.tick(afterCooldown + TEST_MECHANICS_CONFIG.detectiveScanHoldMs);
    expect(mechanics.drainScanCompletions()).toHaveLength(1);

    // Третья проверка за этаж отклоняется лимитом.
    const third =
      afterCooldown + TEST_MECHANICS_CONFIG.detectiveScanHoldMs + TEST_MECHANICS_CONFIG.detectiveScanCooldownMs;
    mechanics.tick(third);
    expect(mechanics.startScan(detective!, civilian!, third).reason).toBe('scan_limit_reached');
  });

  it('не-Детектив не может начать проверку, и вне радиуса — тоже', () => {
    const { mechanics, ids } = buildV1World();
    const [carrier, , , detective, civilian] = ids;
    expect(mechanics.startScan(civilian!, carrier!, 0).reason).toBe('not_a_detective');
    mechanics.getPlayer(carrier!)!.position = { x: 50, y: 50 };
    expect(mechanics.startScan(detective!, carrier!, 0).reason).toBe('out_of_contact_range');
  });
});
