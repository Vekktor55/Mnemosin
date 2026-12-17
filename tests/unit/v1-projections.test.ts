import { describe, expect, it } from 'vitest';

import { buildObserverView, buildPlayerView, buildPublicView } from '@mnemosin/core';

import { buildPerceptionWorld } from './v1-perception-fixtures.js';

/**
 * Проекции для получателей — Шаг A4.
 *
 * Проверяется главный инвариант приватности v1: ни одна проекция не
 * раскрывает чужие роли, чужие скрытые слоты, чужие флаги искажений и чужие
 * статусы заражения. Проверка идёт на **реальном JSON** (`JSON.stringify`),
 * а не на структуре TypeScript-типов.
 */

describe('проекции v1: публичный слой', () => {
  it('показывает состав участников и статус участия без ролей', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const view = buildPublicView(world.mechanics.getWorldState(), world.lifecycle.getState());
    expect(view.participants).toHaveLength(6);
    expect(view.participants.every((participant) => participant.status === 'active')).toBe(true);
    expect(JSON.stringify(view)).not.toMatch(/carrier|traitor|detective|civilian/);
  });

  it('публичное удержание не содержит вида действия', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);
    world.mechanics.startHold(carrier!, 'anchor-generator', 'repair_generator', 2_000);

    const view = buildPublicView(world.mechanics.getWorldState(), world.lifecycle.getState());
    expect(view.holds).toHaveLength(1);
    expect(JSON.stringify(view.holds)).not.toMatch(/holdKind|sabotage|repair/i);
  });

  it('публичное состояние приборов не содержит ролей и идентификаторов', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const view = buildPublicView(world.mechanics.getWorldState(), world.lifecycle.getState());
    expect(view.devices.generator?.status).toBe('online');
    expect(view.devices.purifier.status).toBe('idle');
    expect(JSON.stringify(view.devices)).not.toMatch(/playerId|role/);
  });

  it('на этаже без генератора публикация не показывает генератор', () => {
    const world = buildPerceptionWorld({ withoutGenerator: true });
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const view = buildPublicView(world.mechanics.getWorldState(), world.lifecycle.getState(), {
      hasGenerator: false,
    });
    expect(view.devices.generator).toBeNull();
  });

  it('публикует безличную сводку терминала и валидирует её по контракту', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);
    const terminal = world.mechanics.readTerminal(world.ids[0]!, 'zone-hall', 1_000);

    const view = buildPublicView(world.mechanics.getWorldState(), world.lifecycle.getState(), {
      terminal,
    });
    expect(view.terminal?.powered).toBe(true);
    expect(JSON.stringify(view.terminal)).not.toMatch(/playerId|playerName|role/);
  });

  it('хронология публикуется только в postgame_reveal', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);
    expect(buildPublicView(world.mechanics.getWorldState(), world.lifecycle.getState()).timeline).toHaveLength(0);
  });
});

describe('проекции v1: приватный слой игрока', () => {
  it('не выдаёт роль Носителю до осознания (амнезия)', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const view = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), carrier!);
    expect(view.role).toBeNull();
    expect(view.roleKnown).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/carrier/);
  });

  it('выдаёт роль после осознания и в postgame_reveal', () => {
    const world = buildPerceptionWorld();
    const [carrier] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const view = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), carrier!);
    expect(view.role).toBe('carrier');
    expect(view.roleKnown).toBe(true);
  });

  it('показывает только свои слоты инвентаря и свои симптомы', () => {
    const world = buildPerceptionWorld();
    const [carrier, traitor] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);
    world.mechanics.pickupItem(traitor!, 'task_item', 'item-1', 1_000);

    const view = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), carrier!);
    expect(view.activeSlot.kind).toBe('empty');
    expect(view.hiddenSlot.kind).toBe('empty');
    expect(view.symptomsActive).toBe(false);
    expect(JSON.stringify(view)).not.toMatch(/item-1/);
  });

  it('скрывает сырые флаги искажений и передаёт готовые anchorLabels без утечки роли', () => {
    const world = buildPerceptionWorld();
    const [carrier, , , , civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const carrierView = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), carrier!, {
      anchorLabels: world.perception.getAnchorLabels(carrier!),
    });
    const civilianView = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), civilian!, {
      anchorLabels: { 'anchor-generator': 'Ремонт генератора' },
    });
    expect('distortions' in carrierView).toBe(false);
    expect(carrierView.anchorLabels['anchor-generator']).toBe('Сброс перегрузки генератора');
    expect(civilianView.anchorLabels['anchor-generator']).toBe('Ремонт генератора');
  });

  it('показывает только свои результаты проверок Детектива', () => {
    const world = buildPerceptionWorld();
    const [, , , detective, civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const completion = {
      scanId: 'scan-1',
      detectiveParticipantId: detective!,
      targetParticipantId: civilian!,
      result: {
        scanId: 'scan-1',
        targetParticipantId: civilian!,
        residue: 'no_residue' as const,
        cooldownRemainingMs: 10_000,
        checkedAtMs: 2_000,
      },
    };
    const detectiveView = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), detective!, {
      scanResults: [completion],
    });
    const civilianView = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), civilian!, {
      scanResults: [completion],
    });
    expect(detectiveView.scanResults).toHaveLength(1);
    expect(civilianView.scanResults).toHaveLength(0);
  });

  it('отказывается строить проекцию неизвестного участника', () => {
    const world = buildPerceptionWorld();
    world.lifecycle.start(1_000);
    expect(() =>
      buildPlayerView(
        world.mechanics.getWorldState(),
        world.lifecycle.getState(),
        '00000000-0000-4000-8000-00000000dead' as never,
      ),
    ).toThrow(/неизвестный участник/);
  });
});

describe('проекции v1: наблюдатель', () => {
  it('строит проекцию наблюдателя и не раскрывает чужие роли', () => {
    const world = buildPerceptionWorld();
    const [, traitor] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const matchState = {
      ...world.lifecycle.getState(),
      participants: world.lifecycle
        .getState()
        .participants.map((participant) =>
          participant.participantId === traitor ? { ...participant, status: 'observer' as const } : participant,
        ),
    };

    const view = buildObserverView(world.mechanics.getWorldState(), matchState, traitor!);
    expect(view.role).toBe('traitor');
    expect(view.public.participants.length).toBe(6);
    expect(JSON.stringify(view)).not.toMatch(/carrier/);
  });

  it('не строит проекцию наблюдателя для активного игрока', () => {
    const world = buildPerceptionWorld();
    const [, traitor] = world.ids;
    world.lifecycle.start(1_000);
    expect(() => buildObserverView(world.mechanics.getWorldState(), world.lifecycle.getState(), traitor!)).toThrow(
      /не является наблюдателем/,
    );
  });
});
