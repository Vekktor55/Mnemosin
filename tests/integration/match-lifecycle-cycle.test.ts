import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import { describe, expect, it } from 'vitest';

import { FloorId, MatchId, ParticipantId, type FloorManifest, type V1Role } from '@mnemosin/contracts';
import { HotColdRevisionBoundary, V1MatchLifecycle, parseFloorManifest, type V1MatchFloor } from '@mnemosin/core';

/**
 * Шаг A2 — интеграция цикла матча v1 с реальной картой этажа.
 *
 * Прогон идёт поверх greybox-фикстуры `tests/fixtures/floor-manifest.v1.greybox.json`
 * (Шаг A1.1): манифест этажа связывается с циклом, а порождённые COLD-команды
 * доставляются в HOT-границу `HotColdRevisionBoundary` и применяются на границе
 * тика. Проверяется инкремент `worldEpoch` при смене этажа.
 */

const ROOT = resolve(import.meta.dirname, '..', '..');
const FIXTURE = resolve(ROOT, 'tests', 'fixtures', 'floor-manifest.v1.greybox.json');

const MATCH_ID = MatchId.parse('00000000-0000-4000-8000-0000000000a2');
const PLAYERS = [
  ParticipantId.parse('11111111-1111-4111-8111-111111111111'),
  ParticipantId.parse('22222222-2222-4222-8222-222222222222'),
  ParticipantId.parse('33333333-3333-4333-8333-333333333333'),
  ParticipantId.parse('44444444-4444-4444-8444-444444444444'),
  ParticipantId.parse('55555555-5555-4555-8555-555555555555'),
  ParticipantId.parse('66666666-6666-4666-8666-666666666666'),
] as const;

const ROLES: readonly V1Role[] = ['civilian', 'detective', 'carrier', 'traitor', 'civilian', 'civilian'];

function loadGreybox(): FloorManifest {
  return parseFloorManifest(readFileSync(FIXTURE, 'utf8'));
}

/** Три этажа на основе одной greybox-карты: меняются только номер и id. */
function greyboxFloors(totalFloors: number): readonly V1MatchFloor[] {
  const base = loadGreybox();
  return Array.from({ length: totalFloors }, (_unused, index) => ({
    floorIndex: index + 1,
    floorId: FloorId.parse(FloorId.parse(base.floorId).replace(/.$/, String(index + 1))).toString(),
  }));
}

function deterministicIds(): () => string {
  let counter = 0;
  return () => {
    counter += 1;
    return `00000000-0000-4000-8000-${String(counter).padStart(12, '0')}`;
  };
}

function createLifecycle(totalFloors: number): V1MatchLifecycle {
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
    participants: PLAYERS.map((participantId, index) => ({
      participantId,
      role: ROLES[index] ?? 'civilian',
      status: 'active',
    })),
    floors: greyboxFloors(totalFloors),
    idGenerator: deterministicIds(),
  });
}

describe('MatchLifecycle v1 поверх greybox-карты', () => {
  it('связывает этажи с манифестами и инкрементит worldEpoch при переходе', () => {
    const lifecycle = createLifecycle(3);
    const greybox = loadGreybox();

    lifecycle.start(0);

    // Этаж 1 использует манифест greybox-фикстуры.
    expect(lifecycle.getCurrentFloor()?.floorIndex).toBe(1);
    expect(lifecycle.getCurrentFloor()?.floorId).toBe(greybox.floorId);
    expect(lifecycle.getState().worldEpoch).toBe(1);

    // Эвакуация и шлюз 1-го этажа.
    lifecycle.completeFloor(1_000);
    for (const participantId of PLAYERS) {
      if (lifecycle.getState().phase !== 'evacuation') break;
      lifecycle.markReachedAirlock(participantId, 1_001);
    }
    expect(lifecycle.getState().phase).toBe('airlock');

    // Все нажали готовность — переход на этаж 2 с новым worldEpoch.
    for (const participantId of PLAYERS) lifecycle.setAirlockReady(participantId, 2_000);

    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
    expect(lifecycle.getState().worldEpoch).toBe(2);
    expect(lifecycle.getCurrentFloor()?.floorIndex).toBe(2);
    expect(lifecycle.getCurrentFloor()?.floorId).not.toBe(greybox.floorId);
  });

  it('доставляет COLD-команды в HOT-границу и применяет их на границе тика', () => {
    const lifecycle = createLifecycle(3);
    lifecycle.start(0);

    const boundary = new HotColdRevisionBoundary({
      matchId: MATCH_ID,
      worldEpoch: lifecycle.getState().worldEpoch,
    });

    const startCommands = lifecycle.drainColdCommands();
    expect(startCommands.length).toBeGreaterThan(0);
    for (const command of startCommands) {
      expect(boundary.receive(command).accepted).toBe(true);
    }

    const applied = boundary.drainForTick();
    expect(applied.appliedRevision).toBe(startCommands.length);
    expect(applied.awaitingRevision).toBeNull();

    // Переход на этаж 2: команды несут новый worldEpoch, поэтому граница
    // пересоздаётся под новое поколение мира (новый HotRuntime на этаж).
    lifecycle.completeFloor(1_000);
    for (const participantId of PLAYERS) {
      if (lifecycle.getState().phase !== 'evacuation') break;
      lifecycle.markReachedAirlock(participantId, 1_001);
    }
    for (const participantId of PLAYERS) lifecycle.setAirlockReady(participantId, 2_000);
    lifecycle.drainColdCommands(); // команды эвакуации/шлюза 1-го этажа

    lifecycle.completeFloor(3_000);
    const floorTwoCommands = lifecycle.drainColdCommands();
    expect(floorTwoCommands.every((command) => command.worldEpoch === 2)).toBe(true);

    const boundaryFloorTwo = new HotColdRevisionBoundary({
      matchId: MATCH_ID,
      worldEpoch: lifecycle.getState().worldEpoch,
      coldRevision: floorTwoCommands[0]?.revision !== undefined ? floorTwoCommands[0].revision - 1 : 0,
    });
    for (const command of floorTwoCommands) {
      expect(boundaryFloorTwo.receive(command).accepted).toBe(true);
    }
    const appliedFloorTwo = boundaryFloorTwo.drainForTick();
    expect(appliedFloorTwo.awaitingRevision).toBeNull();
    expect(appliedFloorTwo.appliedRevision).toBe(floorTwoCommands[floorTwoCommands.length - 1]?.revision ?? 0);
  });
});
