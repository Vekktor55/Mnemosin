import { describe, expect, it } from 'vitest';

import { buildObserverView, buildPlayerView, buildPublicView } from '@mnemosin/core';

import { buildPerceptionWorld } from '../unit/v1-perception-fixtures.js';

/**
 * Сквозные сценарии Шага A4: искажения Носителя и приватность проекций.
 *
 * Проверка идёт на **реальном JSON** (`JSON.stringify`): утечка любого
 * приватного поля видна в строке сериализации, а не только в типах.
 */

/** Роли, которые не должны встречаться в публичном JSON. */
const ROLE_WORDS = /carrier|traitor|detective|civilian/;

describe('A4: искажения Носителя и проекции', () => {
  it('этаж 1: Носитель видит сдвинутые данные терминала, остальные — точные', () => {
    const world = buildPerceptionWorld();
    const [carrier, traitor, , detective, civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);

    const carrierTerminal = world.mechanics.readTerminal(carrier!, 'zone-hall', 1_000);
    const traitorTerminal = world.mechanics.readTerminal(traitor!, 'zone-hall', 1_000);
    const detectiveTerminal = world.mechanics.readTerminal(detective!, 'zone-hall', 1_000);
    const civilianTerminal = world.mechanics.readTerminal(civilian!, 'zone-hall', 1_000);

    expect(carrierTerminal).not.toBeNull();
    expect(carrierTerminal?.silhouetteCounts).not.toEqual(civilianTerminal?.silhouetteCounts);
    expect(civilianTerminal?.silhouetteCounts).toEqual(detectiveTerminal?.silhouetteCounts);
    expect(civilianTerminal?.silhouetteCounts).toEqual(traitorTerminal?.silhouetteCounts);

    // Искажённая сводка остаётся безличной.
    expect(JSON.stringify(carrierTerminal)).not.toMatch(/playerId|playerName|role/);

    // Флаг искажения — только у Носителя.
    const carrierFlags = world.perception.getFlags(carrier!);
    expect(carrierFlags).toHaveLength(1);
    expect(carrierFlags[0]?.kind).toBe('terminal_data_shift');
    expect(world.perception.getFlags(civilian!)).toHaveLength(0);
    expect(world.perception.getFlags(detective!)).toHaveLength(0);
    expect(world.perception.getFlags(traitor!)).toHaveLength(0);
  });

  it('этаж 1: приватная проекция Носителя не раскрывает внутренние флаги искажений клиенту', () => {
    const world = buildPerceptionWorld();
    const [carrier, , , , civilian] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(1, 1_000);
    world.mechanics.readTerminal(carrier!, 'zone-hall', 1_000);

    const carrierView = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), carrier!, {
      anchorLabels: world.perception.getAnchorLabels(carrier!),
    });
    const civilianView = buildPlayerView(world.mechanics.getWorldState(), world.lifecycle.getState(), civilian!, {
      anchorLabels: world.perception.getAnchorLabels(civilian!),
    });
    expect('distortions' in carrierView).toBe(false);
    expect('distortions' in civilianView).toBe(false);
    expect(JSON.stringify(carrierView)).not.toMatch(/terminal_data_shift|action_label_substitution|actualAction/);
    expect(JSON.stringify(civilianView)).not.toMatch(/terminal_data_shift|action_label_substitution|actualAction/);
  });

  it('этаж 2: Носитель видит подменённую подпись, сервер реально отключает питание', () => {
    const world = buildPerceptionWorld();
    const [carrier, traitor] = world.ids;
    world.lifecycle.start(1_000);
    world.mechanics.startFloor(2, 1_000);

    const label = world.mechanics.getHoldLabel(carrier!, 'repair_generator', 'anchor-generator');
    expect(label).toBe('Сброс перегрузки генератора');
    expect(world.mechanics.getHoldLabel(traitor!, 'repair_generator', 'anchor-generator')).toBeNull();

    const started = world.mechanics.startHold(carrier!, 'anchor-generator', 'repair_generator', 2_000);
    expect(started.accepted).toBe(true);

    // Публичное удержание не различает ремонт и саботаж.
    const publicDuringHold = buildPublicView(world.mechanics.getWorldState(), world.lifecycle.getState());
    expect(publicDuringHold.holds).toHaveLength(1);
    expect(JSON.stringify(publicDuringHold.holds)).not.toMatch(/holdKind|sabotage|repair/i);

    // По завершении удержания сервер действительно отключает питание.
    world.mechanics.tick(2_000 + 5_000);
    expect(world.mechanics.getWorldState().generator.status).toBe('sabotaged');
    expect(world.perception.getFlags(carrier!).some((flag) => flag.kind === 'action_label_substitution')).toBe(true);
  });

  it('шлюз: после изгнания все видят, кто стал наблюдателем, но роль не утекает', () => {
    const world = buildPerceptionWorld();
    const [carrier, traitor, second, detective, civilian, other] = world.ids;
    world.lifecycle.start(1_000);
    world.lifecycle.completeFloor(2_000);
    for (const id of world.ids) world.lifecycle.markReachedAirlock(id, 2_500);
    expect(world.lifecycle.getState().phase).toBe('airlock');

    // Порог изгнания — большинство присутствующих (4 из 6).
    for (const voter of [carrier!, traitor!, second!, detective!]) {
      world.lifecycle.submitAirlockVote(voter, { action: 'eject', targetParticipantId: civilian! }, 3_000);
    }

    const matchState = world.lifecycle.getState();
    expect(matchState.participants.find((participant) => participant.participantId === civilian!)?.status).toBe(
      'observer',
    );

    const publicView = buildPublicView(world.mechanics.getWorldState(), matchState);
    expect(publicView.participants.find((participant) => participant.participantId === civilian!)?.status).toBe(
      'observer',
    );
    const json = JSON.stringify(publicView);
    expect(json).not.toMatch(ROLE_WORDS);
    expect(json).not.toMatch(/evidence_capsule|infected|distortion/);

    // Наблюдатель видит публичный слой; собственную роль Мирный не знает
    // (асимметричная амнезия), чужие роли не утекают тем более.
    const observerView = buildObserverView(world.mechanics.getWorldState(), matchState, civilian!);
    expect(observerView.role).toBeNull();
    expect(observerView.roleKnown).toBe(false);
    expect(JSON.stringify(observerView)).not.toMatch(/carrier|traitor|detective/);
    expect(other).toBeDefined();
  });
});
