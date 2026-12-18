import { describe, expect, it } from 'vitest';

import { computePerceptionShift, shiftTerminalSummary } from '@mnemosin/core';

import type { V1PerceptionConfig, V1TerminalSummary } from '@mnemosin/contracts';

import { buildPerceptionWorld, TEST_PERCEPTION_CONFIG } from './v1-perception-fixtures.js';

/**
 * Искажения восприятия Носителя («Неофрон») — Шаг A4.
 *
 * Ключевые инварианты:
 *  - искажения получает **только** Носитель;
 *  - 1-й этаж — сдвиг данных терминала, 2+ этаж — подмена смысла действия;
 *  - серверная авторитетность не ломается: UI может показывать ложь, но
 *    авторитетное действие определяет сервер;
 *  - без генератора на этаже искажения оборудования не активируются.
 */

/** Конфигурация с фиксированным RNG: сдвиг всегда +2 силуэта и +5000 мс. */
const FIXED_CONFIG: V1PerceptionConfig = {
  ...TEST_PERCEPTION_CONFIG,
  rng: () => 0.9,
};

const SUMMARY: V1TerminalSummary = {
  zoneId: 'zone-hall',
  silhouetteCounts: [{ zoneId: 'zone-hall', silhouetteCount: 3 }],
  entries: [
    { timestampMs: 1_000, zoneId: 'zone-hall', eventKind: 'trash_bin_interaction', summary: 'Взаимодействие с урной' },
    { timestampMs: 2_000, zoneId: 'zone-hall', eventKind: 'power_restored', summary: 'Питание восстановлено' },
  ],
  powered: true,
};

describe('искажения v1: сдвиг данных терминала (1-й этаж)', () => {
  it('сдвигает счётчики и таймкоды, не ломая безличность', () => {
    const shifted = shiftTerminalSummary(
      SUMMARY,
      { zoneCountOffset: 2, timestampShiftMs: 5_000, omitEntries: false },
      false,
    );
    expect(shifted.silhouetteCounts[0]?.silhouetteCount).toBe(5);
    expect(shifted.entries[0]?.timestampMs).toBe(6_000);
    expect(JSON.stringify(shifted)).not.toMatch(/playerId|playerName|role/);
  });

  it('не даёт отрицательных счётчиков и таймкодов', () => {
    const shifted = shiftTerminalSummary(
      SUMMARY,
      { zoneCountOffset: -8, timestampShiftMs: -60_000, omitEntries: false },
      false,
    );
    expect(shifted.silhouetteCounts[0]?.silhouetteCount).toBe(0);
    expect(shifted.entries[0]?.timestampMs).toBe(0);
  });

  it('пропускает строку журнала по флагу', () => {
    const shifted = shiftTerminalSummary(SUMMARY, { zoneCountOffset: 0, timestampShiftMs: 0, omitEntries: true }, true);
    expect(shifted.entries).toHaveLength(1);
  });

  it('детерминированно считает сдвиг по инжектируемому RNG', () => {
    const first = computePerceptionShift(FIXED_CONFIG);
    const second = computePerceptionShift(FIXED_CONFIG);
    expect(first).toEqual(second);
    expect(first.zoneCountOffset).toBe(2);
    expect(first.timestampShiftMs).toBe(4_000);
  });

  it('Носитель получает сдвинутую сводку, остальные — точную', () => {
    const world = buildPerceptionWorld({ perceptionConfig: FIXED_CONFIG });
    const [carrier, traitor, , detective, civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const carrierSummary = world.mechanics.readTerminal(carrier!, 'zone-hall', 1_000);
    const civilianSummary = world.mechanics.readTerminal(civilian!, 'zone-hall', 1_000);
    const traitorSummary = world.mechanics.readTerminal(traitor!, 'zone-hall', 1_000);
    const detectiveSummary = world.mechanics.readTerminal(detective!, 'zone-hall', 1_000);

    expect(carrierSummary?.silhouetteCounts[0]?.silhouetteCount).toBe(
      (civilianSummary?.silhouetteCounts[0]?.silhouetteCount ?? 0) + 2,
    );
    expect(civilianSummary?.silhouetteCounts[0]?.silhouetteCount).toBe(
      traitorSummary?.silhouetteCounts[0]?.silhouetteCount,
    );
    expect(civilianSummary?.silhouetteCounts[0]?.silhouetteCount).toBe(
      detectiveSummary?.silhouetteCounts[0]?.silhouetteCount,
    );
  });

  it('флаг terminal_data_shift получает только Носитель', () => {
    const world = buildPerceptionWorld({ perceptionConfig: FIXED_CONFIG });
    const [carrier, traitor, , detective, civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);
    world.mechanics.readTerminal(carrier!, 'zone-hall', 1_000);
    world.mechanics.readTerminal(civilian!, 'zone-hall', 1_000);

    const carrierFlags = world.perception.getFlags(carrier!);
    expect(carrierFlags).toHaveLength(1);
    expect(carrierFlags[0]?.kind).toBe('terminal_data_shift');
    expect(carrierFlags[0]?.targetParticipantId).toBe(carrier);
    expect(world.perception.getFlags(civilian!)).toHaveLength(0);
    expect(world.perception.getFlags(traitor!)).toHaveLength(0);
    expect(world.perception.getFlags(detective!)).toHaveLength(0);
  });

  it('на 2-м этаже сдвиг данных терминала не применяется', () => {
    const world = buildPerceptionWorld({ perceptionConfig: FIXED_CONFIG });
    const [carrier, , , , civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const carrierSummary = world.mechanics.readTerminal(carrier!, 'zone-hall', 1_000);
    const civilianSummary = world.mechanics.readTerminal(civilian!, 'zone-hall', 1_000);
    expect(carrierSummary?.silhouetteCounts[0]?.silhouetteCount).toBe(
      civilianSummary?.silhouetteCounts[0]?.silhouetteCount,
    );
    expect(world.perception.getFlags(carrier!)).toHaveLength(0);
  });
});

describe('искажения v1: подмена смысла действия (2-й этаж и выше)', () => {
  it('подменяет подпись только Носителю и только у генератора', () => {
    const world = buildPerceptionWorld();
    const [carrier, traitor, , , civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    expect(world.mechanics.getHoldLabel(carrier!, 'repair_generator', 'anchor-generator')).toBe(
      'Сброс перегрузки генератора',
    );
    expect(world.mechanics.getHoldLabel(civilian!, 'repair_generator', 'anchor-generator')).toBeNull();
    expect(world.mechanics.getHoldLabel(traitor!, 'repair_generator', 'anchor-generator')).toBeNull();
    expect(world.mechanics.getHoldLabel(carrier!, 'repair_generator', 'anchor-trash-bin')).toBeNull();
  });

  it('getHoldLabel чист (без побочных эффектов), а startHold фиксирует приватный флаг action_label_substitution только Носителю', () => {
    const world = buildPerceptionWorld();
    const [carrier, , , , civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    // Чтение подписи не мутирует флаги искажений.
    expect(world.mechanics.getHoldLabel(carrier!, 'repair_generator', 'anchor-generator')).toBe(
      'Сброс перегрузки генератора',
    );
    expect(world.perception.getFlags(carrier!)).toHaveLength(0);

    // Реальный старт удержания фиксирует флаг только Носителю.
    world.mechanics.startHold(carrier!, 'anchor-generator', 'repair_generator', 2_000);
    const flags = world.perception.getFlags(carrier!);
    expect(flags).toHaveLength(1);
    expect(flags[0]?.kind).toBe('action_label_substitution');
    expect(world.perception.getFlags(civilian!)).toHaveLength(0);
    expect(JSON.stringify(flags)).not.toMatch(/playerName|displayName/);
  });

  it('не дублирует флаг при повторных удержаниях на том же этаже', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);
    world.mechanics.startHold(carrier!, 'anchor-generator', 'repair_generator', 2_000);
    world.mechanics.cancelHold(carrier!);
    world.mechanics.startHold(carrier!, 'anchor-generator', 'repair_generator', 3_000);
    expect(world.perception.getFlags(carrier!)).toHaveLength(1);
  });

  it('сервер реально отключает питание, а публичное удержание не различает вид действия', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const started = world.mechanics.startHold(carrier!, 'anchor-generator', 'repair_generator', 2_000);
    expect(started.accepted).toBe(true);
    expect(world.mechanics.getWorldState().generator.status).toBe('online');

    // Пока удержание идёт, публичная проекция не различает вид действия.
    const publicHold = world.mechanics.getPublicHoldState(carrier!);
    expect(publicHold).not.toBeNull();
    expect(JSON.stringify(publicHold)).not.toMatch(/holdKind|sabotage|repair/i);

    world.mechanics.tick(10_000);
    expect(world.mechanics.getWorldState().generator.status).toBe('sabotaged');
  });

  it('на этаже без генератора искажения оборудования не активируются', () => {
    const world = buildPerceptionWorld({ withoutGenerator: true });
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    expect(world.mechanics.currentFloorHasGenerator()).toBe(false);
    expect(world.mechanics.getHoldLabel(carrier!, 'repair_generator', 'anchor-generator')).toBeNull();
    expect(world.perception.getFlags(carrier!)).toHaveLength(0);
    const started = world.mechanics.startHold(carrier!, 'anchor-generator', 'repair_generator', 2_000);
    expect(started.accepted).toBe(false);
  });

  it('установка очистки не встаёт на паузу на этаже без генератора', () => {
    const world = buildPerceptionWorld({ withoutGenerator: true });
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);
    world.mechanics.getWorldState().generator.status = 'sabotaged';
    world.mechanics.tick(5_000);
    expect(world.mechanics.getWorldState().purifier.status).not.toBe('paused_no_power');
  });

  it('сбрасывает флаги при смене этажа', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);
    world.mechanics.readTerminal(carrier!, 'zone-hall', 1_000);
    expect(world.perception.getFlags(carrier!)).toHaveLength(1);

    world.perception.onFloorChanged();
    expect(world.perception.getFlags(carrier!)).toHaveLength(0);
  });
});
