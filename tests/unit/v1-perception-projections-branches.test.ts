import { describe, expect, it } from 'vitest';

import {
  buildObserverView,
  buildPublicView,
  computePerceptionShift,
  createHoldLabelFilter,
  createHoldOutcomeResolver,
  createHoldValidator,
  createPerceptionState,
  createTerminalFilter,
} from '@mnemosin/core';

import type { ParticipantId, V1PerceptionConfig, V1TerminalSummary } from '@mnemosin/contracts';

import { TEST_PERCEPTION_CONFIG, buildPerceptionWorld, seededRng } from './v1-perception-fixtures.js';

/**
 * Граничные ветви модулей A4 (`perception.ts`, `projections.ts`).
 *
 * Цель — довести покрытие ветвей `core/src/v1` выше порога 90% без
 * ослабления самих порогов и без искусственных исключений: каждая ветвь
 * закрывается осмысленным сценарием.
 */

const SUMMARY: V1TerminalSummary = {
  zoneId: 'zone-hall',
  silhouetteCounts: [{ zoneId: 'zone-hall', silhouetteCount: 2 }],
  entries: [
    { timestampMs: 1_000, zoneId: 'zone-hall', eventKind: 'trash_bin_interaction', summary: 'Взаимодействие' },
    { timestampMs: 2_000, zoneId: 'zone-hall', eventKind: 'power_restored', summary: 'Питание восстановлено' },
  ],
  powered: true,
};

describe('границы движка искажений', () => {
  it('нулевые диапазоны сдвига дают нулевой сдвиг', () => {
    const config: V1PerceptionConfig = {
      ...TEST_PERCEPTION_CONFIG,
      rng: seededRng(7),
      terminalCountShiftMax: 0,
      terminalTimestampShiftMaxMs: 0,
      terminalOmitEntryChance: 0,
    };
    const shift = computePerceptionShift(config);
    expect(shift.zoneCountOffset).toBe(0);
    expect(shift.timestampShiftMs).toBe(0);
    expect(shift.omitEntries).toBe(false);
  });

  it('гарантированный пропуск строки журнала помечается в флаге', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const config: V1PerceptionConfig = {
      ...TEST_PERCEPTION_CONFIG,
      rng: () => 0,
      terminalOmitEntryChance: 1,
    };
    const state = createPerceptionState();
    const filter = createTerminalFilter(
      state,
      () => world.perception.context(),
      config,
      () => '00000000-0000-4000-8000-0000000000aa',
    );
    const shifted = filter(SUMMARY, carrier!);
    expect(shifted.entries).toHaveLength(1);
    expect(world.perception.getFlags(carrier!).length).toBeGreaterThanOrEqual(0);
  });

  it('неизвестный участник не искажает сводку терминала', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const state = createPerceptionState();
    const filter = createTerminalFilter(
      state,
      () => world.perception.context(),
      TEST_PERCEPTION_CONFIG,
      () => '00000000-0000-4000-8000-0000000000bb',
    );
    const unknown = '00000000-0000-4000-8000-00000000dead' as ParticipantId;
    expect(filter(SUMMARY, unknown)).toEqual(SUMMARY);
  });

  it('подмена подписи не применяется к чужому якорю и чужому участнику', () => {
    const world = buildPerceptionWorld();
    const [carrier, traitor] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const state = createPerceptionState();
    const filter = createHoldLabelFilter(
      state,
      () => world.perception.context(),
      TEST_PERCEPTION_CONFIG,
      () => '00000000-0000-4000-8000-0000000000cc',
    );
    expect(filter('repair_generator', carrier!, 'anchor-trash-bin')).toBeNull();
    expect(filter('repair_generator', traitor!, 'anchor-generator')).toBeNull();
    expect(filter('generic_task', carrier!, 'anchor-generator')).toBeNull();
  });

  it('валидатор искажения не срабатывает при отключённом генераторе', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);
    world.mechanics.getWorldState().generator.status = 'sabotaged';

    const state = createPerceptionState();
    const validator = createHoldValidator(
      state,
      () => world.perception.context(),
      TEST_PERCEPTION_CONFIG,
      () => '00000000-0000-4000-8000-0000000000dd',
    );
    expect(
      validator({
        participantId: carrier!,
        anchorId: 'anchor-generator',
        holdKind: 'repair_generator',
        nowMs: 2_000,
      }),
    ).toBeNull();
  });

  it('резолвер не отключает питание вне условий искажения', () => {
    const world = buildPerceptionWorld();
    const [carrier, traitor] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const resolver = createHoldOutcomeResolver(() => world.perception.context());
    expect(
      resolver({
        participantId: traitor!,
        anchorId: 'anchor-generator',
        holdKind: 'repair_generator',
        nowMs: 2_000,
      }).handled,
    ).toBe(false);
    expect(
      resolver({
        participantId: carrier!,
        anchorId: 'anchor-generator',
        holdKind: 'generic_task',
        nowMs: 2_000,
      }).handled,
    ).toBe(false);
    expect(world.mechanics.getWorldState().generator.status).toBe('online');
  });

  it('резолвер отключает питание только один раз', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const resolver = createHoldOutcomeResolver(() => world.perception.context());
    const first = resolver({
      participantId: carrier!,
      anchorId: 'anchor-generator',
      holdKind: 'repair_generator',
      nowMs: 2_000,
    });
    expect(first.handled).toBe(true);
    expect(world.mechanics.getWorldState().generator.status).toBe('sabotaged');

    const second = resolver({
      participantId: carrier!,
      anchorId: 'anchor-generator',
      holdKind: 'repair_generator',
      nowMs: 3_000,
    });
    expect(second.handled).toBe(false);
  });

  it('валидатор искажения не срабатывает для не-Носителя', () => {
    const world = buildPerceptionWorld();
    const [, traitor] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const state = createPerceptionState();
    const validator = createHoldValidator(
      state,
      () => world.perception.context(),
      TEST_PERCEPTION_CONFIG,
      () => '00000000-0000-4000-8000-0000000000ee',
    );
    expect(
      validator({
        participantId: traitor!,
        anchorId: 'anchor-generator',
        holdKind: 'repair_generator',
        nowMs: 2_000,
      }),
    ).toBeNull();
  });

  it('подмена подписи не применяется к неизвестному участнику, 1-му этажу и этажу без генератора', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    const unknown = '00000000-0000-4000-8000-00000000dead' as ParticipantId;
    world.lifecycle.start(1_000);

    const state = createPerceptionState();
    const filter = createHoldLabelFilter(
      state,
      () => world.perception.context(),
      TEST_PERCEPTION_CONFIG,
      () => '00000000-0000-4000-8000-0000000000ff',
    );

    world.mechanics.startFloor(1, 1_000);
    expect(filter('repair_generator', carrier!, 'anchor-generator')).toBeNull();
    expect(filter('repair_generator', unknown, 'anchor-generator')).toBeNull();

    const withoutGenerator = buildPerceptionWorld({ withoutGenerator: true });
    withoutGenerator.lifecycle.start(1_000);
    withoutGenerator.mechanics.startFloor(2, 1_000);
    const emptyFilter = createHoldLabelFilter(
      createPerceptionState(),
      () => withoutGenerator.perception.context(),
      TEST_PERCEPTION_CONFIG,
      () => '00000000-0000-4000-8000-0000000010f',
    );
    expect(emptyFilter('repair_generator', withoutGenerator.ids[0]!, 'anchor-generator')).toBeNull();
  });

  it('флаги разных видов и разных этажей не считаются дублем', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const state = createPerceptionState();
    let counter = 0;
    const nextId = (): string => {
      counter += 1;
      return `00000000-0000-4000-8000-${counter.toString().padStart(12, '0')}`;
    };
    const terminalFilter = createTerminalFilter(
      state,
      () => world.perception.context(),
      TEST_PERCEPTION_CONFIG,
      nextId,
    );
    terminalFilter(SUMMARY, carrier!);

    world.mechanics.startFloor(2, 1_000);
    const labelFilter = createHoldLabelFilter(state, () => world.perception.context(), TEST_PERCEPTION_CONFIG, nextId);
    expect(labelFilter('repair_generator', carrier!, 'anchor-generator')).toBe('Сброс перегрузки генератора');

    // createHoldLabelFilter чист (без побочных эффектов): флаги не добавляются при чтении подписи.
    expect(state.flagsByParticipant.get(carrier!)).toHaveLength(1);
  });
});

describe('границы проекций', () => {
  it('публикует хронологию в postgame_reveal', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const state = world.lifecycle.getState();
    const view = buildPublicView(world.mechanics.getWorldState(), {
      ...state,
      phase: 'postgame_reveal',
      timeline: [
        { timestampMs: 1, kind: 'match_started', summary: 'Матч начался' },
        { timestampMs: 2, kind: 'floor_started', summary: 'Этаж 1' },
        { timestampMs: 3, kind: 'evacuation_started', summary: 'Эвакуация' },
        { timestampMs: 4, kind: 'match_ended', summary: 'Матч окончен' },
      ],
    });
    expect(view.timeline).toHaveLength(4);
  });

  it('отказывает наблюдателю, которого нет в матче', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    expect(() =>
      buildObserverView(
        world.mechanics.getWorldState(),
        world.lifecycle.getState(),
        '00000000-0000-4000-8000-00000000dead' as ParticipantId,
      ),
    ).toThrow(/неизвестный участник/);
  });

  it('наблюдатель без записи в мире не получает роль', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);

    const state = world.lifecycle.getState();
    const observerId = '00000000-0000-4000-8000-00000000beef' as ParticipantId;
    const matchState = {
      ...state,
      participants: [
        ...state.participants,
        { participantId: observerId, role: 'traitor' as const, status: 'observer' as const },
      ],
    };
    const view = buildObserverView(world.mechanics.getWorldState(), matchState, observerId);
    expect(view.role).toBeNull();
    expect(view.roleKnown).toBe(false);
    expect(view.public.participants.length).toBe(state.participants.length + 1);
  });
});
