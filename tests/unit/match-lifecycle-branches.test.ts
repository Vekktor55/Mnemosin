import { describe, expect, it } from 'vitest';

import { AppError, MatchId, ParticipantId, type V1Role } from '@mnemosin/contracts';
import { V1MatchLifecycle, type V1MatchFloor } from '@mnemosin/core';

/**
 * Шаг A2 — граничные ветви автомата цикла матча v1.
 *
 * Здесь закрываются пути, которые не покрывает основной сценарий:
 * значения по умолчанию, предельный ролевой состав, ошибки после окончания
 * матча, неактивные и неизвестные участники, отсутствующий манифест этажа и
 * безличные таймеры в публичной проекции.
 */

const MATCH_ID = MatchId.parse('00000000-0000-4000-8000-0000000000a3');
const P1 = ParticipantId.parse('11111111-1111-4111-8111-111111111111');
const P2 = ParticipantId.parse('22222222-2222-4222-8222-222222222222');
const P3 = ParticipantId.parse('33333333-3333-4333-8333-333333333333');
const P4 = ParticipantId.parse('44444444-4444-4444-8444-444444444444');
const P5 = ParticipantId.parse('55555555-5555-4555-8555-555555555555');
const P6 = ParticipantId.parse('66666666-6666-4666-8666-666666666666');
const UNKNOWN = ParticipantId.parse('99999999-9999-4999-8999-999999999999');

function expectAppError(run: () => unknown, code: string): void {
  let caught: unknown = null;
  try {
    run();
  } catch (error) {
    caught = error;
  }
  expect(caught).toBeInstanceOf(AppError);
  expect((caught as AppError).code).toBe(code);
}

function floors(totalFloors: number, offset = 0): readonly V1MatchFloor[] {
  return Array.from({ length: totalFloors }, (_unused, index) => ({
    floorIndex: index + 1 + offset,
    floorId: `floor-${index + 1 + offset}`,
  }));
}

function lifecycleWith(
  options: {
    readonly totalFloors?: number;
    readonly minPlayers?: number;
    readonly withIdGenerator?: boolean;
    readonly observers?: readonly ParticipantId[];
    readonly roles?: readonly V1Role[];
    readonly floorOffset?: number;
  } = {},
): V1MatchLifecycle {
  const totalFloors = options.totalFloors ?? 3;
  const participants = [P1, P2, P3, P4, P5, P6];
  const roles: readonly V1Role[] = options.roles ?? [
    'civilian',
    'detective',
    'carrier',
    'traitor',
    'civilian',
    'civilian',
  ];
  const observers = new Set(options.observers ?? []);
  let counter = 0;
  const idGenerator = (): string => {
    counter += 1;
    return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  };
  return new V1MatchLifecycle({
    matchId: MATCH_ID,
    config: {
      totalFloors,
      introFloorDurationMs: 60_000,
      standardFloorDurationMs: 120_000,
      sterilizationDurationMs: 15_000,
      evacuationWindowMs: 15_000,
      airlockDurationMs: 100_000,
    },
    participants: participants.map((participantId, index) => ({
      participantId,
      role: roles[index] ?? 'civilian',
      status: observers.has(participantId) ? 'observer' : 'active',
    })),
    floors: floors(totalFloors, options.floorOffset ?? 0),
    ...(options.minPlayers === undefined ? {} : { minPlayers: options.minPlayers }),
    ...(options.withIdGenerator === false ? {} : { idGenerator }),
  });
}

describe('A2 · граничные ветви V1MatchLifecycle', () => {
  it('работает без явных minPlayers и idGenerator', () => {
    const lifecycle = lifecycleWith({ withIdGenerator: false });
    const result = lifecycle.start(0);
    expect(result.phase).toBe('floor_active');
    expect(lifecycle.drainColdCommands().length).toBe(12);
    for (const command of lifecycle.drainColdCommands()) {
      expect(command.commandId).toMatch(/^[0-9a-f-]{36}$/);
    }
  });

  it('требует минимального состава игроков для старта', () => {
    const lifecycle = lifecycleWith({ minPlayers: 7 });
    expectAppError(() => lifecycle.start(0), 'VALIDATION');
  });

  it('отклоняет ролевой состав сверх прототипных пределов', () => {
    expectAppError(
      () =>
        lifecycleWith({
          roles: ['detective', 'detective', 'detective', 'carrier', 'civilian', 'civilian'],
        }),
      'VALIDATION',
    );
  });

  it('отклоняет матч без Носителя уже при создании', () => {
    expectAppError(
      () => lifecycleWith({ roles: ['civilian', 'detective', 'civilian', 'traitor', 'civilian', 'civilian'] }),
      'VALIDATION',
    );
  });

  it('не допускает третьего доставленного шприца', () => {
    const lifecycle = lifecycleWith();
    lifecycle.start(0);
    lifecycle.completeFloor(1_000);
    for (const participantId of [P1, P2, P3, P4, P5, P6]) {
      if (lifecycle.getState().phase !== 'evacuation') break;
      lifecycle.markReachedAirlock(participantId, 1_001);
    }
    for (const participantId of [P1, P2, P3, P4, P5, P6]) lifecycle.setAirlockReady(participantId, 2_000);
    lifecycle.completeFloor(3_000);
    for (const participantId of [P1, P2, P3, P4, P5, P6]) {
      if (lifecycle.getState().phase !== 'evacuation') break;
      lifecycle.markReachedAirlock(participantId, 3_001);
    }
    for (const participantId of [P1, P2, P3, P4, P5, P6]) lifecycle.setAirlockReady(participantId, 4_000);
    lifecycle.completeFloor(5_000);

    lifecycle.reportCleanSyringeDelivered(6_000);
    lifecycle.reportCleanSyringeDelivered(6_100);
    expectAppError(() => lifecycle.reportCleanSyringeDelivered(6_200), 'CONFLICT');
  });

  it('запрещает события хронологии и игровые операции после окончания матча', () => {
    const lifecycle = lifecycleWith();
    lifecycle.start(0);
    lifecycle.reportGoalUnreachable(1_000);

    expectAppError(() => lifecycle.reportTimelineEvent('generator_sabotaged', 'Саботаж', 2_000), 'CONFLICT');
    expectAppError(() => lifecycle.reportGoalUnreachable(2_000), 'CONFLICT');
  });

  it('запрещает игровые операции вне игровой фазы', () => {
    const lifecycle = lifecycleWith();
    expectAppError(() => lifecycle.reportCleanSyringeDelivered(0), 'CONFLICT');
    expectAppError(() => lifecycle.reportGoalUnreachable(0), 'CONFLICT');
    expectAppError(
      () => lifecycle.reportInjection({ targetParticipantId: P3, syringeState: 'clean', nowMs: 0 }),
      'CONFLICT',
    );
  });

  it('снимает и восстанавливает факт остаточной улики', () => {
    const lifecycle = lifecycleWith();
    lifecycle.start(0);
    lifecycle.setHiddenEvidence(P4, true, 100);
    expect(lifecycle.getState().deactivationSensor.evidenceDetected).toBe(false);
    lifecycle.setHiddenEvidence(P4, false, 200);
    expect(lifecycle.getState().deactivationSensor.evidenceDetected).toBe(false);
  });

  it('принимает догадку только по предателям', () => {
    const lifecycle = lifecycleWith();
    lifecycle.start(0);
    lifecycle.reportGoalUnreachable(1_000);
    const submitted = lifecycle.submitGuess(P1, { traitorParticipantIds: [P4] }, 2_000);
    expect(submitted.submitted).toBe(1);
    expect(lifecycle.getState().guesses[0]?.traitorParticipantIds).toEqual([P4]);
  });

  it('публикует остаток окна эвакуации и таймера стерилизации', () => {
    const lifecycle = lifecycleWith();
    lifecycle.start(0);
    lifecycle.completeFloor(1_000);
    const projection = lifecycle.getPublicProjection();
    expect(projection.evacuationRemainingMs).toBe(15_000);
    expect(projection.sterilizationRemainingMs).toBe(15_000);
    expect(projection.airlock).toBeNull();
  });

  it('возвращает null, если манифест текущего этажа отсутствует', () => {
    const lifecycle = lifecycleWith({ floorOffset: 1 });
    lifecycle.start(0);
    expect(lifecycle.getCurrentFloor()).toBeNull();
  });

  it('отклоняет неизвестного и неактивного участника', () => {
    const lifecycle = lifecycleWith({ observers: [P6] });
    lifecycle.start(0);
    expectAppError(() => lifecycle.setHiddenEvidence(UNKNOWN, true, 100), 'VALIDATION');

    lifecycle.completeFloor(1_000);
    expectAppError(() => lifecycle.markReachedAirlock(P6, 1_100), 'CONFLICT');
  });

  it('не создаёт победных условий без предателей в составе', () => {
    const lifecycle = lifecycleWith({
      roles: ['civilian', 'detective', 'carrier', 'civilian', 'civilian', 'civilian'],
    });
    lifecycle.start(0);
    lifecycle.completeFloor(1_000);
    for (const participantId of [P1, P2, P3, P4, P5, P6]) {
      if (lifecycle.getState().phase !== 'evacuation') break;
      lifecycle.markReachedAirlock(participantId, 1_001);
    }
    for (const participantId of [P1, P2, P3, P4, P5, P6]) lifecycle.setAirlockReady(participantId, 2_000);
    expect(lifecycle.getState().result).toBeNull();
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
  });
});
