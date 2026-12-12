import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { FloorId, MatchId, ParticipantId } from '@mnemosin/contracts';
import { parseFloorManifest, V1MatchLifecycle, V1Mechanics } from '@mnemosin/core';

import type { FloorManifest, V1MatchConfig, V1MechanicsConfig, V1Role } from '@mnemosin/contracts';

/**
 * Общие фикстуры для тестов механик v1 (Шаг A3).
 *
 * Загрузка greybox-карты — из реального файла фикстуры, поэтому тесты
 * работают с теми же якорями, зонами и задачами, что и сервер.
 */
export const GREYBOX_FIXTURE_PATH = join(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json');

/** Greybox-манифест этажа 1. */
export const GREYBOX_MANIFEST: FloorManifest = parseFloorManifest(readFileSync(GREYBOX_FIXTURE_PATH, 'utf8'));

/**
 * Конфигурация механик v1 для тестов.
 *
 * Значения — PROTOTYPE-ONLY диапазоны из `GAME_DESIGN_V1.md`.
 */
export const TEST_MECHANICS_CONFIG: V1MechanicsConfig = Object.freeze({
  detectiveMaxScansPerFloor: 2,
  detectiveScanHoldMs: 3_000,
  detectiveScanCooldownMs: 10_000,
  detectiveScanRadiusCells: 1.5,
  contaminateHoldMs: 4_000,
  contaminateClickAtMs: 3_000,
  symptomDelayMs: 45_000,
  purifierDurationMs: 15_000,
  generatorSabotageHoldMs: 3_500,
  generatorRepairHoldMs: 5_000,
  generatorSabotageCooldownMs: 50_000,
  trashBinHoldMs: 2_500,
  maxContaminationsPerFloor: 1,
  neutralizerCount: 1,
  clickRadiusCells: 2,
});

/** Конфигурация партии для тестов. */
export const TEST_MATCH_CONFIG: V1MatchConfig = Object.freeze({
  totalFloors: 3,
  introFloorDurationMs: 60_000,
  standardFloorDurationMs: 120_000,
  sterilizationDurationMs: 15_000,
  evacuationWindowMs: 15_000,
  airlockDurationMs: 90_000,
});

/** Детерминированные идентификаторы участников. */
export function participantId(index: number): ParticipantId {
  const hex = index.toString(16).padStart(12, '0');
  return ParticipantId.parse(`00000000-0000-4000-8000-${hex}`);
}

/** Состав партии: 1 Носитель, 2 Предателя, 1 Детектив, 2 Мирных. */
export const TEST_ROLES: readonly V1Role[] = Object.freeze([
  'carrier',
  'traitor',
  'traitor',
  'detective',
  'civilian',
  'civilian',
]);

/** Сборка пары «автомат A2 + механики A3» над greybox-картой. */
export function buildV1World(options?: {
  readonly totalFloors?: number;
  readonly roles?: readonly V1Role[];
  readonly minPlayers?: number;
}): {
  readonly lifecycle: V1MatchLifecycle;
  readonly mechanics: V1Mechanics;
  readonly ids: readonly ParticipantId[];
  readonly manifest: FloorManifest;
} {
  const totalFloors = options?.totalFloors ?? 3;
  const roles = options?.roles ?? TEST_ROLES;
  const ids = roles.map((_, index) => participantId(index + 1));
  const manifest = GREYBOX_MANIFEST;

  // Манифест на каждый этаж: сервер загружает карту этажа по его номеру.
  const manifests = Array.from({ length: totalFloors }, (_, index) => ({
    ...manifest,
    floorIndex: index + 1,
    floorId: FloorId.parse(`00000000-0000-4000-8000-0000000000${String(index + 1).padStart(2, '0')}`),
  }));

  const floors = manifests.map((entry) => ({
    floorIndex: entry.floorIndex,
    floorId: entry.floorId,
  }));

  let commandCounter = 0;
  const lifecycle = new V1MatchLifecycle({
    matchId: MatchId.parse('00000000-0000-4000-8000-00000000cafe'),
    config: { ...TEST_MATCH_CONFIG, totalFloors },
    participants: ids.map((id, index) => ({
      participantId: id,
      role: roles[index] ?? 'civilian',
      status: 'active' as const,
    })),
    floors,
    minPlayers: options?.minPlayers ?? 1,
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

  return { lifecycle, mechanics, ids, manifest };
}
