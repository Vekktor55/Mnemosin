import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import {
  CONTRACTS_VERSION,
  FloorManifestSchema,
  ObjectId,
  ParticipantId,
  PerceptionDistortionFlagSchema,
  SpatialWorldPackSchema,
  V1ActiveSlotSchema,
  V1AirlockStateSchema,
  V1AirlockVoteResultSchema,
  V1ClientEnvelopeSchema,
  V1DeactivationSensorSchema,
  V1DetectiveScanResultSchema,
  V1HiddenSlotSchema,
  V1InventorySchema,
  V1ItemTransferStateSchema,
  V1MatchConfigSchema,
  V1MatchPhaseSchema,
  V1MatchResultSchema,
  V1NeutralizerStateSchema,
  V1PostgameGuessSchema,
  V1PostgameRevealSchema,
  V1ProtocolCardSchema,
  V1PurifierStateSchema,
  V1RoleSchema,
  V1RoleStateSchema,
  V1RoleTableSchema,
  V1ServerEnvelopeSchema,
  V1SyringeStateSchema,
  V1TerminalLogEntrySchema,
  V1TerminalSummarySchema,
  V1TrashBinEventSchema,
  V1GeneratorStateSchema,
  WS_CLIENT_MESSAGE_TYPES,
  WS_SERVER_MESSAGE_TYPES,
} from '@mnemosin/contracts';

/**
 * Трек A / Шаг A1.2: доменные контракты прототипа v1
 * (`docs/GAME_DESIGN_V1.md`, `docs/MATCH_LIFECYCLE.md`, §21 `WORLD_SIMULATION.md`,
 * §27 `NETWORK_PROTOCOL.md`).
 *
 * ГЛАВНЫЙ ИНВАРИАНТ v1: публичные схемы (сводка и журнал информационного
 * терминала, датчик дезактивации, результат голосования в шлюзе) не содержат
 * ни имён игроков, ни `playerId`, ни ролей. Это проверяется явно — лишнее
 * поле должно **отклоняться валидацией**, а не проскакивать.
 */

const PARTICIPANT_A = ParticipantId.parse('11111111-1111-4111-8111-111111111111');
const PARTICIPANT_B = ParticipantId.parse('22222222-2222-4222-8222-222222222222');
const OBJECT_A = ObjectId.parse('33333333-3333-4333-8333-333333333333');

function clone(value: unknown): Record<string, unknown> {
  return JSON.parse(JSON.stringify(value)) as Record<string, unknown>;
}

describe('A1.2 · роли и приватные проверки', () => {
  it('V1RoleSchema допускает ровно 4 роли v1', () => {
    expect(V1RoleSchema.options).toEqual(['civilian', 'detective', 'carrier', 'traitor']);
    expect(V1RoleSchema.safeParse('civilian').success).toBe(true);
    expect(V1RoleSchema.safeParse('gm').success).toBe(false);
    expect(V1RoleSchema.safeParse('saboteur').success).toBe(false);
  });

  it('ролевой состав: один Носитель, 1–2 Предателя', () => {
    expect(V1RoleTableSchema.safeParse({ civilians: 3, detectives: 1, carriers: 1, traitors: 2 }).success).toBe(true);
    expect(V1RoleTableSchema.safeParse({ civilians: 3, detectives: 1, carriers: 0, traitors: 1 }).success).toBe(false);
    expect(V1RoleTableSchema.safeParse({ civilians: 3, detectives: 1, carriers: 1, traitors: 3 }).success).toBe(false);
  });

  it('приватное состояние роли хранит асимметричную амнезию', () => {
    const state = {
      participantId: PARTICIPANT_A,
      role: 'detective',
      roleKnown: false,
      roleRevealedAtFloorIndex: null,
      revealedCardIds: [],
    };
    expect(V1RoleStateSchema.safeParse(state).success).toBe(true);
    expect(V1RoleStateSchema.safeParse({ ...state, roleKnown: 'yes' }).success).toBe(false);
    expect(V1RoleStateSchema.safeParse({ ...state, extra: 1 }).success).toBe(false);
  });

  it('результат проверки Детектива не содержит роли цели', () => {
    const result = {
      scanId: 'scan-1',
      targetParticipantId: PARTICIPANT_B,
      residue: 'residue_detected',
      cooldownRemainingMs: 30_000,
      checkedAtMs: 1_000,
    };
    expect(V1DetectiveScanResultSchema.safeParse(result).success).toBe(true);
    // «Остаточный химический фон» одинаков для улики Предателя и Носителя:
    // роль цели в протоколе отсутствует как класс.
    expect(V1DetectiveScanResultSchema.safeParse({ ...result, role: 'carrier' }).success).toBe(false);
    expect(V1DetectiveScanResultSchema.safeParse({ ...result, roleOfTarget: 'traitor' }).success).toBe(false);
  });
});

describe('A1.2 · инвентарь, шприцы, нейтрализатор', () => {
  it('инвентарь: ровно один активный слот и один скрытый', () => {
    const inventory = {
      activeSlot: { kind: 'syringe', syringeId: 'syringe-1' },
      hiddenSlot: { kind: 'evidence_capsule', evidenceId: 'evidence-1', acquiredAtMs: 10 },
    };
    expect(V1InventorySchema.safeParse(inventory).success).toBe(true);
    expect(V1InventorySchema.safeParse({ activeSlot: inventory.activeSlot }).success).toBe(false);
    expect(V1InventorySchema.safeParse({ ...inventory, extraSlot: {} }).success).toBe(false);
  });

  it('активный слот — discriminated union из 4 вариантов', () => {
    expect(V1ActiveSlotSchema.safeParse({ kind: 'empty' }).success).toBe(true);
    expect(V1ActiveSlotSchema.safeParse({ kind: 'task_item', itemId: 'item-1' }).success).toBe(true);
    expect(V1ActiveSlotSchema.safeParse({ kind: 'neutralizer', neutralizerId: 'n-1' }).success).toBe(true);
    expect(V1ActiveSlotSchema.safeParse({ kind: 'weapon' }).success).toBe(false);
    expect(V1ActiveSlotSchema.safeParse({ kind: 'syringe' }).success).toBe(false);
  });

  it('скрытый слот содержит только улику-капсулу', () => {
    expect(V1HiddenSlotSchema.safeParse({ kind: 'empty' }).success).toBe(true);
    expect(V1HiddenSlotSchema.safeParse({ kind: 'evidence_capsule', evidenceId: 'e-1', acquiredAtMs: 5 }).success).toBe(
      true,
    );
    expect(V1HiddenSlotSchema.safeParse({ kind: 'evidence_capsule', evidenceId: 'e-1' }).success).toBe(false);
    expect(V1HiddenSlotSchema.safeParse({ kind: 'syringe', syringeId: 's-1' }).success).toBe(false);
  });

  it('шприц: чистый/заражённый, отложенные симптомы, привязка к носителю или установке', () => {
    const syringe = {
      syringeId: 'syringe-1',
      contamination: 'contaminated',
      symptom: { active: true, dueAtMs: 60_000, nextFloorIndex: 3 },
      holderParticipantId: PARTICIPANT_A,
      purifierSlotId: null,
    };
    expect(V1SyringeStateSchema.safeParse(syringe).success).toBe(true);
    expect(V1SyringeStateSchema.safeParse({ ...syringe, contamination: 'poisoned' }).success).toBe(false);
    expect(V1SyringeStateSchema.safeParse({ ...syringe, symptom: null }).success).toBe(true);
    expect(V1SyringeStateSchema.safeParse({ ...syringe, holderParticipantId: null }).success).toBe(true);
  });

  it('нейтрализатор одноразовый, передача — двусторонняя', () => {
    expect(
      V1NeutralizerStateSchema.safeParse({ neutralizerId: 'n-1', consumed: false, remainingUses: 1 }).success,
    ).toBe(true);
    expect(
      V1NeutralizerStateSchema.safeParse({ neutralizerId: 'n-1', consumed: false, remainingUses: 2 }).success,
    ).toBe(false);
    const transfer = {
      transferId: 'transfer-1',
      itemId: 'syringe-1',
      fromParticipantId: PARTICIPANT_A,
      toParticipantId: PARTICIPANT_B,
      status: 'pending',
      requestedAtMs: 42,
    };
    expect(V1ItemTransferStateSchema.safeParse(transfer).success).toBe(true);
    expect(V1ItemTransferStateSchema.safeParse({ ...transfer, status: 'maybe' }).success).toBe(false);
  });
});

describe('A1.2 · приборы, карточки и информационный терминал', () => {
  it('генератор: статус, длительности и кулдаун саботажа', () => {
    const generator = {
      anchorId: 'anchor-generator',
      status: 'sabotaged',
      sabotageHoldMs: 3_500,
      repairHoldMs: 5_000,
      sabotageCooldownRemainingMs: 55_000,
      sabotagedAtFloorIndex: 2,
    };
    expect(V1GeneratorStateSchema.safeParse(generator).success).toBe(true);
    expect(V1GeneratorStateSchema.safeParse({ ...generator, status: 'off' }).success).toBe(false);
    expect(V1GeneratorStateSchema.safeParse({ ...generator, sabotageHoldMs: 0 }).success).toBe(false);
  });

  it('установка очистки: питание, загруженные предметы, прогресс', () => {
    const purifier = {
      anchorId: 'anchor-purifier',
      status: 'paused_no_power',
      loadedSyringeId: 'syringe-1',
      loadedNeutralizerId: 'neutralizer-1',
      progressMs: 7_000,
      requiredDurationMs: 17_500,
    };
    expect(V1PurifierStateSchema.safeParse(purifier).success).toBe(true);
    expect(V1PurifierStateSchema.safeParse({ ...purifier, status: 'broken' }).success).toBe(false);
  });

  it('запись урны безличная: только зона и таймкод', () => {
    expect(V1TrashBinEventSchema.safeParse({ zoneId: 'zone-hall', timestampMs: 1_000 }).success).toBe(true);
    expect(
      V1TrashBinEventSchema.safeParse({ zoneId: 'zone-hall', timestampMs: 1_000, playerId: PARTICIPANT_A }).success,
    ).toBe(false);
  });

  it('карточка протокола двухслойная и приватная', () => {
    const card = {
      cardId: 'card-1',
      protocolLines: ['Смена смены завершена', 'Журнал терминала обновлён'],
      highlightedNote: 'В журнале не хватает одной строки',
      visibility: 'private',
    };
    expect(V1ProtocolCardSchema.safeParse(card).success).toBe(true);
    expect(V1ProtocolCardSchema.safeParse({ ...card, protocolLines: [] }).success).toBe(false);
    expect(V1ProtocolCardSchema.safeParse({ ...card, protocolLines: ['1', '2', '3'] }).success).toBe(false);
    expect(V1ProtocolCardSchema.safeParse({ ...card, visibility: 'public' }).success).toBe(false);
  });

  it('сводка терминала: силуэты по зонам и журнал без имён', () => {
    const summary = {
      zoneId: 'zone-reception',
      silhouetteCounts: [
        { zoneId: 'zone-reception', silhouetteCount: 2 },
        { zoneId: 'zone-hall', silhouetteCount: 0 },
      ],
      entries: [
        {
          timestampMs: 12_000,
          zoneId: 'zone-hall',
          eventKind: 'trash_bin_interaction',
          summary: 'Взаимодействие с урной, Сектор X',
        },
      ],
      powered: true,
    };
    expect(V1TerminalSummarySchema.safeParse(summary).success).toBe(true);
    expect(V1TerminalSummarySchema.safeParse({ ...summary, silhouetteCounts: [] }).success).toBe(false);
    expect(V1TerminalLogEntrySchema.safeParse({ ...summary.entries[0], playerName: 'Коля' }).success).toBe(false);
  });
});

describe('A1.2 · искажения восприятия Носителя', () => {
  it('режим 1-го этажа: сдвиг данных терминала', () => {
    const flag = {
      distortionId: 'dist-1',
      kind: 'terminal_data_shift',
      targetParticipantId: PARTICIPANT_A,
      floorIndex: 1,
      payload: { zoneCountOffset: 1, timestampShiftMs: -2_000, omitEntries: true },
      expiresAtTick: null,
    };
    expect(PerceptionDistortionFlagSchema.safeParse(flag).success).toBe(true);
    expect(
      PerceptionDistortionFlagSchema.safeParse({ ...flag, payload: { zoneCountOffset: 1, extra: true } }).success,
    ).toBe(false);
  });

  it('режим 2–5 этажей: подмена смысла действия в UI', () => {
    const flag = {
      distortionId: 'dist-2',
      kind: 'action_label_substitution',
      targetParticipantId: PARTICIPANT_A,
      floorIndex: 3,
      payload: { anchorId: 'anchor-generator', displayedLabel: 'Сброс перегрузки', actualAction: 'power_cut' },
      expiresAtTick: 1_200,
    };
    expect(PerceptionDistortionFlagSchema.safeParse(flag).success).toBe(true);
    expect(PerceptionDistortionFlagSchema.safeParse({ ...flag, kind: 'terminal_data_shift' }).success).toBe(false);
  });

  it('полезная нагрузка типизирована: произвольные данные не принимаются', () => {
    expect(
      PerceptionDistortionFlagSchema.safeParse({
        distortionId: 'dist-3',
        kind: 'action_label_substitution',
        targetParticipantId: PARTICIPANT_A,
        floorIndex: 2,
        payload: { arbitrary: 'anything' },
        expiresAtTick: null,
      }).success,
    ).toBe(false);
  });
});

describe('A1.2 · цикл матча, шлюз и пост-матч', () => {
  it('шесть фаз цикла v1', () => {
    expect(V1MatchPhaseSchema.options).toEqual([
      'lobby',
      'floor_active',
      'evacuation',
      'airlock',
      'postgame_guess',
      'postgame_reveal',
    ]);
  });

  it('конфигурация партии: 3..5 этажей, эвакуация 10–20 с, шлюз 90–120 с', () => {
    const config = {
      totalFloors: 5,
      introFloorDurationMs: 120_000,
      standardFloorDurationMs: 300_000,
      sterilizationDurationMs: 15_000,
      evacuationWindowMs: 15_000,
      airlockDurationMs: 100_000,
    };
    expect(V1MatchConfigSchema.safeParse(config).success).toBe(true);
    expect(V1MatchConfigSchema.safeParse({ ...config, totalFloors: 2 }).success).toBe(false);
    expect(V1MatchConfigSchema.safeParse({ ...config, totalFloors: 6 }).success).toBe(false);
    expect(V1MatchConfigSchema.safeParse({ ...config, evacuationWindowMs: 9_000 }).success).toBe(false);
    expect(V1MatchConfigSchema.safeParse({ ...config, evacuationWindowMs: 21_000 }).success).toBe(false);
    expect(V1MatchConfigSchema.safeParse({ ...config, airlockDurationMs: 89_000 }).success).toBe(false);
    expect(V1MatchConfigSchema.safeParse({ ...config, airlockDurationMs: 121_000 }).success).toBe(false);
  });

  it('датчик дезактивации: только общий факт', () => {
    expect(V1DeactivationSensorSchema.safeParse({ evidenceDetected: true }).success).toBe(true);
    expect(V1DeactivationSensorSchema.safeParse({ evidenceDetected: false, playerId: PARTICIPANT_A }).success).toBe(
      false,
    );
  });

  it('результат голосования не называет изгнанного', () => {
    expect(V1AirlockVoteResultSchema.safeParse({ outcome: 'ejected', ejectedCount: 1 }).success).toBe(true);
    expect(
      V1AirlockVoteResultSchema.safeParse({
        outcome: 'ejected',
        ejectedCount: 1,
        ejectedParticipantId: PARTICIPANT_A,
      }).success,
    ).toBe(false);
    expect(V1AirlockVoteResultSchema.safeParse({ outcome: 'ejected', ejectedCount: 1, role: 'carrier' }).success).toBe(
      false,
    );
  });

  it('состояние шлюза объединяет таймер, голосование и датчик', () => {
    const state = {
      phase: 'airlock',
      remainingMs: 45_000,
      earlyReadyRequested: false,
      vote: { status: 'open', action: 'eject', votesFor: 2, votesAgainst: 1, threshold: 3 },
      deactivationSensor: { evidenceDetected: true },
    };
    expect(V1AirlockStateSchema.safeParse(state).success).toBe(true);
    expect(V1AirlockStateSchema.safeParse({ ...state, phase: 'floor_active' }).success).toBe(false);
  });

  it('условия окончания: победа мирных и мгновенный обрыв', () => {
    expect(
      V1MatchResultSchema.safeParse({
        outcome: 'civilians_win',
        reason: 'two_clean_syringes_delivered',
        cleanSyringesDelivered: 2,
      }).success,
    ).toBe(true);
    expect(
      V1MatchResultSchema.safeParse({
        outcome: 'civilians_lose',
        reason: 'contaminated_syringe_injected',
        cleanSyringesDelivered: 1,
      }).success,
    ).toBe(true);
    expect(
      V1MatchResultSchema.safeParse({ outcome: 'draw', reason: 'floors_exhausted', cleanSyringesDelivered: 0 }).success,
    ).toBe(false);
  });

  it('догадки фиксируются при скрытых ролях', () => {
    expect(
      V1PostgameGuessSchema.safeParse({
        carrierParticipantId: PARTICIPANT_A,
        traitorParticipantIds: [PARTICIPANT_B],
        submittedAtMs: 1_000,
      }).success,
    ).toBe(true);
    expect(V1PostgameGuessSchema.safeParse({ submittedAtMs: 1_000, role: 'carrier' }).success).toBe(false);
  });

  it('раскрытие: роли всех участников и хронология 4–6 событий', () => {
    const timeline = Array.from({ length: 4 }, (_, index) => ({
      timestampMs: 1_000 * (index + 1),
      kind: 'generator_sabotaged',
      summary: `Событие ${index + 1}`,
    }));
    const reveal = {
      result: { outcome: 'civilians_win', reason: 'all_traitors_ejected', cleanSyringesDelivered: 2 },
      roles: [{ participantId: PARTICIPANT_A, role: 'traitor' }],
      timeline,
    };
    expect(V1PostgameRevealSchema.safeParse(reveal).success).toBe(true);
    expect(V1PostgameRevealSchema.safeParse({ ...reveal, timeline: timeline.slice(0, 3) }).success).toBe(false);
    expect(
      V1PostgameRevealSchema.safeParse({ ...reveal, timeline: [...timeline, timeline[0]!, timeline[0]!, timeline[0]!] })
        .success,
    ).toBe(false);
  });
});

describe('A1.2 · планируемые v1-сообщения', () => {
  it('клиентский каталог v1: 10 команд', () => {
    const parsed = V1ClientEnvelopeSchema.parse({
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: '44444444-4444-4444-8444-444444444444',
      type: 'scene:hold:start',
      payload: { anchorId: 'anchor-generator', holdKind: 'repair_generator', clientSentAtMs: 1_000 },
    });
    expect(parsed.type).toBe('scene:hold:start');
    expect(V1ClientEnvelopeSchema.safeParse({ ...parsed, type: 'scene:hold:unknown' }).success).toBe(false);
  });

  it('серверный каталог v1: 12 событий', () => {
    const parsed = V1ServerEnvelopeSchema.parse({
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: '55555555-5555-4555-8555-555555555555',
      type: 'scene:terminal:summary',
      payload: {
        zoneId: 'zone-reception',
        silhouetteCounts: [{ zoneId: 'zone-reception', silhouetteCount: 1 }],
        entries: [],
        powered: true,
      },
    });
    expect(parsed.type).toBe('scene:terminal:summary');
  });

  it('v1-каталог отделён от активного P05-A realtime-каталога', () => {
    expect(WS_CLIENT_MESSAGE_TYPES).not.toContain('scene:hold:start');
    expect(WS_CLIENT_MESSAGE_TYPES).toContain('scene:input');
    expect(WS_SERVER_MESSAGE_TYPES).not.toContain('scene:hold:state');
    expect(WS_SERVER_MESSAGE_TYPES).toContain('scene:keyframe');
    expect(WS_SERVER_MESSAGE_TYPES).toContain('scene:durable-event');
  });

  it('событие удержания несёт прогресс и не содержит роли', () => {
    const event = {
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: '66666666-6666-4666-8666-666666666666',
      type: 'scene:hold:result',
      payload: { anchorId: 'anchor-generator', outcome: 'completed' },
    };
    expect(V1ServerEnvelopeSchema.safeParse(event).success).toBe(true);
    expect(V1ServerEnvelopeSchema.safeParse({ ...event, payload: { ...event.payload, role: 'traitor' } }).success).toBe(
      false,
    );
  });
});

describe('A1.2 · приватность на уровне схем', () => {
  const forbidden = ['playerId', 'playerName', 'role', 'actorId'] as const;

  it('сводка терминала отклоняет идентификаторы и роли', () => {
    const summary = {
      zoneId: 'zone-reception',
      silhouetteCounts: [{ zoneId: 'zone-reception', silhouetteCount: 1 }],
      entries: [],
      powered: true,
    };
    for (const field of forbidden) {
      expect(V1TerminalSummarySchema.safeParse({ ...summary, [field]: PARTICIPANT_A }).success).toBe(false);
    }
  });

  it('журнал терминала отклоняет идентификаторы и роли', () => {
    const entry = {
      timestampMs: 1_000,
      zoneId: 'zone-hall',
      eventKind: 'trash_bin_interaction',
      summary: 'Взаимодействие с урной, Сектор X',
    };
    for (const field of forbidden) {
      expect(V1TerminalLogEntrySchema.safeParse({ ...entry, [field]: PARTICIPANT_A }).success).toBe(false);
    }
  });

  it('датчик дезактивации отклоняет идентификаторы и роли', () => {
    for (const field of forbidden) {
      expect(V1DeactivationSensorSchema.safeParse({ evidenceDetected: true, [field]: PARTICIPANT_A }).success).toBe(
        false,
      );
    }
  });

  it('результат голосования в шлюзе отклоняет идентификаторы и роли', () => {
    for (const field of forbidden) {
      expect(
        V1AirlockVoteResultSchema.safeParse({ outcome: 'skipped', ejectedCount: 0, [field]: PARTICIPANT_A }).success,
      ).toBe(false);
    }
  });
});

describe('A1.2 · отсутствие регрессий по активным контрактам', () => {
  it('CONTRACTS_VERSION поднят до 1.4.0 (A1.2 → A2 → 1-й этаж)', () => {
    expect(CONTRACTS_VERSION).toBe('1.4.0');
  });

  it('SpatialWorldPackSchema по-прежнему принимает фикстуру P03', () => {
    const text = readFileSync(join(process.cwd(), 'tests/fixtures/worldpack.v4.test.json'), 'utf8');
    expect(SpatialWorldPackSchema.safeParse(JSON.parse(text)).success).toBe(true);
  });

  it('FloorManifestSchema по-прежнему принимает greybox-фикстуру', () => {
    const text = readFileSync(join(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json'), 'utf8');
    expect(FloorManifestSchema.safeParse(JSON.parse(text)).success).toBe(true);
  });

  it('v1-модуль не подменяет активные идентификаторы и схемы', () => {
    const base = clone({
      zoneId: 'zone-hall',
      timestampMs: 1_000,
    });
    expect(V1TrashBinEventSchema.safeParse(base).success).toBe(true);
    expect(V1TrashBinEventSchema.safeParse({ ...base, ObjectId: OBJECT_A }).success).toBe(false);
  });
});
