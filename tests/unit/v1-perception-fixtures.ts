import { MatchId } from '@mnemosin/contracts';
import { V1MatchLifecycle, V1Mechanics, V1Perception } from '@mnemosin/core';

import type { FloorManifest, V1PerceptionConfig } from '@mnemosin/contracts';

import {
  GREYBOX_MANIFEST,
  TEST_MATCH_CONFIG,
  TEST_MECHANICS_CONFIG,
  TEST_ROLES,
  participantId,
} from './v1-mechanics-fixtures.js';

/**
 * Фикстуры для тестов искажений восприятия и проекций (Шаг A4).
 *
 * Мир собирается поверх тех же greybox-фикстур, что и механики A3, поэтому
 * тесты работают с реальными якорями генератора, терминала и зонами.
 */

/** Детерминированный генератор случайных чисел (не `Math.random`). */
export function seededRng(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1103515245 + 12345) % 2147483648;
    return state / 2147483648;
  };
}

/** Конфигурация искажений для тестов (PROTOTYPE-ONLY). */
export const TEST_PERCEPTION_CONFIG: V1PerceptionConfig = Object.freeze({
  rng: seededRng(20261210),
  terminalCountShiftMax: 2,
  terminalTimestampShiftMaxMs: 5_000,
  terminalOmitEntryChance: 0.25,
  generatorResetLabel: 'Сброс перегрузки генератора',
});

export interface V1PerceptionWorld {
  readonly lifecycle: V1MatchLifecycle;
  readonly mechanics: V1Mechanics;
  readonly perception: V1Perception;
  readonly ids: readonly ParticipantId[];
  readonly manifests: readonly FloorManifest[];
}

/**
 * Собрать мир «автомат A2 + механики A3 + искажения A4».
 *
 * `withoutGenerator` убирает якоря генератора со всех этажей — так моделируется
 * этаж без системы питания (как 1-й этаж Floor 1): искажения оборудования не
 * активируются, а установка очистки не встаёт на паузу.
 */
export function buildPerceptionWorld(options?: {
  readonly totalFloors?: number;
  readonly roles?: readonly ('civilian' | 'detective' | 'carrier' | 'traitor')[];
  readonly withoutGenerator?: boolean;
  readonly perceptionConfig?: V1PerceptionConfig;
}): V1PerceptionWorld {
  const totalFloors = options?.totalFloors ?? 3;
  const roles = options?.roles ?? TEST_ROLES;
  const ids = roles.map((_, index) => participantId(index + 1));

  const manifests: FloorManifest[] = Array.from({ length: totalFloors }, (_, index) => {
    const base = {
      ...GREYBOX_MANIFEST,
      floorIndex: index + 1,
      floorId: `00000000-0000-4000-8000-0000000000${String(index + 1).padStart(2, '0')}`,
    };
    if (options?.withoutGenerator !== true) return base;
    return {
      ...base,
      anchors: base.anchors.filter((anchor) => anchor.kind !== 'generator'),
    };
  });

  let commandCounter = 0;
  const lifecycle = new V1MatchLifecycle({
    matchId: MatchId.parse('00000000-0000-4000-8000-00000000cafe'),
    config: { ...TEST_MATCH_CONFIG, totalFloors },
    participants: ids.map((id, index) => ({
      participantId: id,
      role: roles[index] ?? 'civilian',
      status: 'active' as const,
    })),
    floors: manifests.map((entry) => ({ floorIndex: entry.floorIndex, floorId: entry.floorId })),
    minPlayers: 1,
    idGenerator: () => {
      commandCounter += 1;
      return `00000000-0000-4000-8000-${commandCounter.toString().padStart(12, '0')}`;
    },
  });

  let idCounter = 0;
  const mechanics = new V1Mechanics({
    lifecycle,
    floors: manifests,
    players: ids.map((id, index) => ({
      participantId: id,
      role: roles[index] ?? 'civilian',
      position: { x: 1.5 + (index % 3) * 0.5, y: 1.5 + Math.floor(index / 3) * 0.5 },
    })),
    config: TEST_MECHANICS_CONFIG,
    idGenerator: () => {
      idCounter += 1;
      return `00000000-0000-4000-8000-${idCounter.toString().padStart(12, '0')}`;
    },
  });

  const perception = new V1Perception({
    mechanics,
    config: options?.perceptionConfig ?? TEST_PERCEPTION_CONFIG,
    idGenerator: () => {
      idCounter += 1;
      return `00000000-0000-4000-8000-${idCounter.toString().padStart(12, '0')}`;
    },
  });
  perception.install();

  return { lifecycle, mechanics, perception, ids, manifests };
}
