import { describe, expect, it } from 'vitest';

import { AppError, MatchId, ParticipantId, type V1MatchConfig, type V1Role } from '@mnemosin/contracts';
import { V1MatchLifecycle, type V1MatchFloor } from '@mnemosin/core';

/**
 * Шаг A2 — серверная машина состояний цикла матча v1.
 *
 * Проверяется ровно то, что гарантирует `docs/MATCH_LIFECYCLE.md`:
 * граф фаз, разгонный 1-й этаж и выдача шприцов на выходе из 1-го шлюза,
 * окно эвакуации, шлюз (таймер, досрочная готовность, голосование, датчик
 * дезактивации), все условия окончания и двухшаговый финал без таймера.
 *
 * Время передаётся явно: автомат не читает часы (D296/D297).
 */

const MATCH_ID = MatchId.parse('00000000-0000-4000-8000-0000000000a1');
const P1 = ParticipantId.parse('11111111-1111-4111-8111-111111111111');
const P2 = ParticipantId.parse('22222222-2222-4222-8222-222222222222');
const P3 = ParticipantId.parse('33333333-3333-4333-8333-333333333333');
const P4 = ParticipantId.parse('44444444-4444-4444-8444-444444444444');
const P5 = ParticipantId.parse('55555555-5555-4555-8555-555555555555');
const P6 = ParticipantId.parse('66666666-6666-4666-8666-666666666666');

const ALL_PLAYERS = [P1, P2, P3, P4, P5, P6] as const;

/** Роли v1: 1 Носитель, 1 Детектив, 1 Предатель, остальные — Мирные. */
const ROLES: Record<string, V1Role> = {
  [P1]: 'civilian',
  [P2]: 'detective',
  [P3]: 'carrier',
  [P4]: 'traitor',
  [P5]: 'civilian',
  [P6]: 'civilian',
};

function config(totalFloors: number): V1MatchConfig {
  return {
    totalFloors,
    introFloorDurationMs: 60_000,
    standardFloorDurationMs: 120_000,
    sterilizationDurationMs: 15_000,
    evacuationWindowMs: 15_000,
    airlockDurationMs: 100_000,
  };
}

function floors(totalFloors: number): readonly V1MatchFloor[] {
  return Array.from({ length: totalFloors }, (_unused, index) => ({
    floorIndex: index + 1,
    floorId: `floor-${index + 1}`,
  }));
}

/** Детерминированный источник UUID для COLD-команд. */
function deterministicIds(): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  };
}

function createLifecycle(totalFloors: number, players: readonly ParticipantId[] = ALL_PLAYERS): V1MatchLifecycle {
  return new V1MatchLifecycle({
    matchId: MATCH_ID,
    config: config(totalFloors),
    participants: players.map((participantId) => ({
      participantId,
      role: ROLES[participantId] ?? 'civilian',
      status: 'active',
    })),
    floors: floors(totalFloors),
    idGenerator: deterministicIds(),
  });
}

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

/** Проводит этаж до шлюза: завершение этажа + все дошли до зоны шлюза. */
function reachAirlock(lifecycle: V1MatchLifecycle, players: readonly ParticipantId[], nowMs: number): void {
  lifecycle.completeFloor(nowMs);
  for (const participantId of players) {
    if (lifecycle.getState().phase !== 'evacuation') break;
    lifecycle.markReachedAirlock(participantId, nowMs + 1);
  }
}

/** Нажимает «досрочная готовность» всеми активными игроками. */
function readyAll(lifecycle: V1MatchLifecycle, nowMs: number): void {
  for (const participantId of lifecycle.getState().activeParticipantIds) {
    lifecycle.setAirlockReady(participantId, nowMs);
  }
}

describe('V1MatchLifecycle — граф фаз и этажи', () => {
  it('проходит полный цикл на 3 этажах и побеждает мирных инъекцией Носителю', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);

    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(1);
    expect(lifecycle.getState().worldEpoch).toBe(1);

    // Этаж 1 → шлюз → этаж 2.
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    expect(lifecycle.getState().phase).toBe('airlock');
    readyAll(lifecycle, 2_000);
    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
    expect(lifecycle.getState().worldEpoch).toBe(2);

    // Этаж 2 → шлюз → этаж 3 (финальный).
    reachAirlock(lifecycle, ALL_PLAYERS, 3_000);
    readyAll(lifecycle, 4_000);
    expect(lifecycle.getState().currentFloorIndex).toBe(3);
    expect(lifecycle.getState().worldEpoch).toBe(3);

    // Финальный этаж: два чистых шприца и инъекция Носителю.
    reachAirlock(lifecycle, ALL_PLAYERS, 5_000);
    lifecycle.reportCleanSyringeDelivered(6_000);
    lifecycle.reportCleanSyringeDelivered(6_100);
    lifecycle.reportInjection({ targetParticipantId: P3, syringeState: 'clean', nowMs: 6_200 });

    expect(lifecycle.getState().result).toEqual({
      outcome: 'civilians_win',
      reason: 'two_clean_syringes_delivered',
      cleanSyringesDelivered: 2,
    });
    expect(lifecycle.getState().phase).toBe('postgame_guess');
  });

  it('проходит полный цикл на 5 этажах и завершается поражением при исчерпании этажей', () => {
    const lifecycle = createLifecycle(5);
    lifecycle.start(0);
    let now = 1_000;
    for (let floor = 1; floor <= 5; floor += 1) {
      reachAirlock(lifecycle, ALL_PLAYERS, now);
      now += 1_000;
      readyAll(lifecycle, now);
      now += 1_000;
    }
    expect(lifecycle.getState().result).toEqual({
      outcome: 'civilians_lose',
      reason: 'floors_exhausted',
      cleanSyringesDelivered: 0,
    });
    expect(lifecycle.getState().phase).toBe('postgame_guess');
  });

  it('выдаёт 2 чистых шприца строго на выходе из 1-го шлюза', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    expect(lifecycle.getState().cleanSyringesIssued).toBe(0);
    expect(lifecycle.getPublicProjection().cleanSyringesAvailable).toBe(0);

    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    expect(lifecycle.getState().cleanSyringesIssued).toBe(0);
    readyAll(lifecycle, 2_000);

    expect(lifecycle.getState().currentFloorIndex).toBe(2);
    expect(lifecycle.getState().cleanSyringesIssued).toBe(2);
    expect(lifecycle.getPublicProjection().cleanSyringesAvailable).toBe(2);
  });

  it('запрещает недопустимые переходы фаз (fail-closed)', () => {
    const lifecycle = createLifecycle(3);
    expectAppError(() => lifecycle.completeFloor(0), 'CONFLICT');
    expectAppError(() => lifecycle.markReachedAirlock(P1, 0), 'CONFLICT');
    expectAppError(() => lifecycle.setAirlockReady(P1, 0), 'CONFLICT');
    expectAppError(() => lifecycle.submitAirlockVote(P1, { action: 'skip' }, 0), 'CONFLICT');

    lifecycle.start(0);
    expectAppError(() => lifecycle.start(1), 'CONFLICT');
    expectAppError(() => lifecycle.markReachedAirlock(P1, 1), 'CONFLICT');
    expectAppError(() => lifecycle.reportCleanSyringeDelivered(1), 'CONFLICT');
  });

  it('требует ровно одного Носителя при создании матча', () => {
    expectAppError(
      () =>
        new V1MatchLifecycle({
          matchId: MATCH_ID,
          config: config(3),
          participants: [
            { participantId: P1, role: 'civilian', status: 'active' },
            { participantId: P2, role: 'detective', status: 'active' },
          ],
          floors: floors(3),
          idGenerator: deterministicIds(),
        }),
      'VALIDATION',
    );
  });

  it('отклоняет несогласованные зависимости при создании', () => {
    expectAppError(
      () =>
        new V1MatchLifecycle({
          matchId: MATCH_ID,
          config: config(3),
          participants: [{ participantId: P1, role: 'carrier', status: 'active' }],
          floors: floors(2),
          idGenerator: deterministicIds(),
        }),
      'VALIDATION',
    );
    expectAppError(
      () =>
        new V1MatchLifecycle({
          matchId: MATCH_ID,
          config: config(3),
          participants: [
            { participantId: P1, role: 'carrier', status: 'active' },
            { participantId: P1, role: 'civilian', status: 'active' },
          ],
          floors: floors(3),
          idGenerator: deterministicIds(),
        }),
      'VALIDATION',
    );
  });
});

describe('V1MatchLifecycle — эвакуация', () => {
  it('переводит опоздавших в наблюдатели и продолжает партию', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    lifecycle.completeFloor(1_000);
    for (const participantId of [P1, P2, P3, P4]) lifecycle.markReachedAirlock(participantId, 1_100);

    const result = lifecycle.tick(20_000);

    expect(result.observersAdded).toEqual([P5, P6]);
    expect(lifecycle.getState().observerParticipantIds).toEqual([P5, P6]);
    expect(lifecycle.getState().phase).toBe('airlock');
    expect(lifecycle.getState().activeParticipantIds).toEqual([P1, P2, P3, P4]);
  });

  it('обрывает цикл немедленно, если Носитель не успел к шлюзу', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    lifecycle.completeFloor(1_000);
    for (const participantId of [P1, P2, P4, P5, P6]) lifecycle.markReachedAirlock(participantId, 1_100);

    lifecycle.tick(20_000);

    expect(lifecycle.getState().result).toEqual({
      outcome: 'civilians_lose',
      reason: 'carrier_ejected',
      cleanSyringesDelivered: 0,
    });
    expect(lifecycle.getState().phase).toBe('postgame_guess');
  });

  it('переводит этаж в эвакуацию по истечении лимита этажа', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    lifecycle.tick(60_000);
    expect(lifecycle.getState().phase).toBe('evacuation');
  });
});

describe('V1MatchLifecycle — шлюз', () => {
  it('переходит к следующему этажу по истечении таймера шлюза', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    expect(lifecycle.getState().phase).toBe('airlock');

    lifecycle.tick(102_000);

    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
  });

  it('переходит досрочно, когда все живые игроки нажали готовность', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    readyAll(lifecycle, 2_000);

    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
  });

  it('пропускает голосование по большинству и уходит на следующий этаж', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    let result = lifecycle.submitAirlockVote(P1, { action: 'skip' }, 2_000);
    expect(result.voteResult).toBeNull();
    lifecycle.submitAirlockVote(P2, { action: 'skip' }, 2_100);
    lifecycle.submitAirlockVote(P3, { action: 'skip' }, 2_200);
    result = lifecycle.submitAirlockVote(P4, { action: 'skip' }, 2_300);

    expect(result.voteResult).toEqual({ outcome: 'skipped', ejectedCount: 0 });
    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
  });

  it('изгоняет игрока по голосованию, не раскрывая роль в публичных данных', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    lifecycle.submitAirlockVote(P1, { action: 'eject', targetParticipantId: P5 }, 2_000);
    lifecycle.submitAirlockVote(P2, { action: 'eject', targetParticipantId: P5 }, 2_100);
    lifecycle.submitAirlockVote(P3, { action: 'eject', targetParticipantId: P5 }, 2_200);
    const result = lifecycle.submitAirlockVote(P4, { action: 'eject', targetParticipantId: P5 }, 2_300);

    expect(result.voteResult).toEqual({ outcome: 'ejected', ejectedCount: 1 });
    expect(result.ejectedParticipantId).toBe(P5);
    expect(lifecycle.getState().observerParticipantIds).toEqual([P5]);

    const publicJson = JSON.stringify(lifecycle.getPublicProjection());
    expect(publicJson).not.toContain('playerId');
    expect(publicJson).not.toContain(P5);
    expect(publicJson).not.toContain('traitor');
  });

  it('при равенстве голосов голосование пропускается', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    lifecycle.submitAirlockVote(P1, { action: 'skip' }, 2_000);
    lifecycle.submitAirlockVote(P2, { action: 'eject', targetParticipantId: P5 }, 2_100);
    lifecycle.submitAirlockVote(P3, { action: 'skip' }, 2_200);
    lifecycle.submitAirlockVote(P4, { action: 'eject', targetParticipantId: P5 }, 2_300);
    expect(lifecycle.getState().vote.status).toBe('open');

    const result = lifecycle.tick(102_000);

    // Голосование без большинства пропускается: изгнания нет, партия идёт дальше.
    expect(result.voteResult).toEqual({ outcome: 'skipped', ejectedCount: 0 });
    expect(lifecycle.getState().observerParticipantIds).toEqual([]);
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
  });

  it('отклоняет некорректные голоса', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    expectAppError(() => lifecycle.submitAirlockVote(P1, { action: 'eject' }, 2_000), 'VALIDATION');
    expectAppError(
      () => lifecycle.submitAirlockVote(P1, { action: 'eject', targetParticipantId: P1 }, 2_000),
      'VALIDATION',
    );
    lifecycle.submitAirlockVote(P1, { action: 'skip' }, 2_100);
    expectAppError(() => lifecycle.submitAirlockVote(P1, { action: 'skip' }, 2_200), 'CONFLICT');
  });

  it('выдаёт безличное предупреждение датчика дезактивации', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    lifecycle.setHiddenEvidence(P4, true, 500);
    expect(lifecycle.getState().deactivationSensor.evidenceDetected).toBe(false);

    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    const projection = lifecycle.getPublicProjection();
    expect(projection.airlock?.deactivationSensor).toEqual({ evidenceDetected: true });
    const publicJson = JSON.stringify(projection);
    expect(publicJson).not.toContain('playerId');
    expect(publicJson).not.toContain(P4);
  });

  it('не выдаёт предупреждение датчика, если улики нет', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    expect(lifecycle.getPublicProjection().airlock?.deactivationSensor).toEqual({ evidenceDetected: false });
  });
});

describe('V1MatchLifecycle — условия окончания', () => {
  it('обрывает цикл при изгнании Носителя', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    lifecycle.submitAirlockVote(P1, { action: 'eject', targetParticipantId: P3 }, 2_000);
    lifecycle.submitAirlockVote(P2, { action: 'eject', targetParticipantId: P3 }, 2_100);
    lifecycle.submitAirlockVote(P4, { action: 'eject', targetParticipantId: P3 }, 2_200);
    lifecycle.submitAirlockVote(P5, { action: 'eject', targetParticipantId: P3 }, 2_300);

    expect(lifecycle.getState().result).toEqual({
      outcome: 'civilians_lose',
      reason: 'carrier_ejected',
      cleanSyringesDelivered: 0,
    });
    expect(lifecycle.getState().phase).toBe('postgame_guess');
  });

  it('обрывает цикл при введении заражённого шприца', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    lifecycle.reportInjection({ targetParticipantId: P3, syringeState: 'contaminated', nowMs: 1_000 });

    expect(lifecycle.getState().result).toEqual({
      outcome: 'civilians_lose',
      reason: 'contaminated_syringe_injected',
      cleanSyringesDelivered: 0,
    });
  });

  it('обрывает цикл при ошибке цели', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    lifecycle.reportGoalUnreachable(1_000);
    expect(lifecycle.getState().result?.reason).toBe('goal_unreachable');
  });

  it('побеждает мирных при двух чистых шприцах и инъекции Носителю', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    readyAll(lifecycle, 2_000);
    reachAirlock(lifecycle, ALL_PLAYERS, 3_000);
    readyAll(lifecycle, 4_000);
    reachAirlock(lifecycle, ALL_PLAYERS, 5_000);

    lifecycle.reportCleanSyringeDelivered(6_000);
    lifecycle.reportCleanSyringeDelivered(6_100);
    lifecycle.reportInjection({ targetParticipantId: P3, syringeState: 'clean', nowMs: 6_200 });

    expect(lifecycle.getState().result?.outcome).toBe('civilians_win');
    expect(lifecycle.getState().result?.reason).toBe('two_clean_syringes_delivered');
  });

  it('отклоняет инъекцию не в Носителя и без двух доставленных шприцов', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    readyAll(lifecycle, 2_000);
    reachAirlock(lifecycle, ALL_PLAYERS, 3_000);
    readyAll(lifecycle, 4_000);
    reachAirlock(lifecycle, ALL_PLAYERS, 5_000);

    expectAppError(
      () => lifecycle.reportInjection({ targetParticipantId: P1, syringeState: 'clean', nowMs: 4_000 }),
      'CONFLICT',
    );
    expectAppError(
      () => lifecycle.reportInjection({ targetParticipantId: P3, syringeState: 'clean', nowMs: 4_000 }),
      'CONFLICT',
    );
  });

  it('побеждает мирных при изгнании всех предателей при наличии чистых шприцов', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);

    // Предатель изгнан в шлюзе 1-го этажа: шприцы ещё не выданы, победы нет.
    lifecycle.submitAirlockVote(P1, { action: 'eject', targetParticipantId: P4 }, 2_000);
    lifecycle.submitAirlockVote(P2, { action: 'eject', targetParticipantId: P4 }, 2_100);
    lifecycle.submitAirlockVote(P3, { action: 'eject', targetParticipantId: P4 }, 2_200);
    lifecycle.submitAirlockVote(P5, { action: 'eject', targetParticipantId: P4 }, 2_300);
    expect(lifecycle.getState().result).toBeNull();

    // На 2-м этаже шприцы уже выданы — условие победы выполняется.
    reachAirlock(lifecycle, [P1, P2, P3, P5, P6], 3_000);
    readyAll(lifecycle, 4_000);
    expect(lifecycle.getState().result).toEqual({
      outcome: 'civilians_win',
      reason: 'all_traitors_ejected',
      cleanSyringesDelivered: 0,
    });
  });
});

describe('V1MatchLifecycle — двухшаговый финал', () => {
  it('фиксирует догадки при скрытых ролях и раскрывает роли с хронологией', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    lifecycle.reportGoalUnreachable(2_000);

    expect(lifecycle.getState().phase).toBe('postgame_guess');
    expect(lifecycle.getState().phaseDeadlineMs).toBeNull();

    const submitted = lifecycle.submitGuess(P1, { carrierParticipantId: P3 }, 3_000);
    expect(submitted.submitted).toBe(1);
    lifecycle.submitGuess(P2, { carrierParticipantId: P3, traitorParticipantIds: [P4] }, 3_100);
    expect(lifecycle.getState().guesses).toHaveLength(2);

    // До раскрытия роли и догадки не видны в публичной проекции.
    const publicJson = JSON.stringify(lifecycle.getPublicProjection());
    expect(publicJson).not.toContain('carrier');
    expect(publicJson).not.toContain(P3);

    const reveal = lifecycle.reveal(4_000);
    expect(reveal.roles).toHaveLength(6);
    expect(reveal.roles.find((entry) => entry.participantId === P3)?.role).toBe('carrier');
    expect(reveal.timeline.length).toBeGreaterThanOrEqual(4);
    expect(reveal.timeline.length).toBeLessThanOrEqual(6);
    expect(lifecycle.getState().phase).toBe('postgame_reveal');
  });

  it('не позволяет раскрыть финал дважды и требует результата матча', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    lifecycle.reportGoalUnreachable(2_000);
    lifecycle.reveal(3_000);
    expectAppError(() => lifecycle.reveal(4_000), 'CONFLICT');
  });

  it('публикует короткую хронологию (< 4 событий) при раннем завершении матча без выброса исключения', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);
    lifecycle.reportGoalUnreachable(1_000);
    lifecycle.reveal(2_000);
    const state = lifecycle.getState();
    expect(state.phase).toBe('postgame_reveal');
    expect(state.timeline.length).toBeGreaterThan(0);
    expect(state.timeline.length).toBeLessThan(4);
  });
});

describe('V1MatchLifecycle — COLD/HOT стыковка', () => {
  it('порождает COLD-команды с монотонной ревизией и новым worldEpoch при смене этажа', () => {
    const lifecycle = createLifecycle(3);
    const start = lifecycle.start(0);

    expect(start.commands.length).toBe(12); // 6 игроков × (фаза + номер этажа)
    expect(start.commands.map((command) => command.revision)).toEqual([...Array(12).keys()].map((i) => i + 1));
    expect(start.commands.every((command) => command.worldEpoch === 1)).toBe(true);
    expect(start.commands[0]?.payload).toEqual({ key: 'prototype.match.phase', value: 'floor_active' });
    expect(start.commands[6]?.payload).toEqual({ key: 'prototype.match.floorIndex', value: 1 });

    lifecycle.drainColdCommands();
    expect(lifecycle.drainColdCommands()).toHaveLength(0);

    reachAirlock(lifecycle, ALL_PLAYERS, 1_000);
    expect(lifecycle.getState().phase).toBe('airlock');
    lifecycle.drainColdCommands();

    readyAll(lifecycle, 2_000);
    const commands = lifecycle.drainColdCommands();
    expect(commands.length).toBe(12); // фаза + номер этажа для 6 игроков
    expect(commands.every((command) => command.worldEpoch === 2)).toBe(true);
    expect(commands.map((command) => command.revision)).toEqual([...commands].map((_unused, index) => index + 25));
  });
});
