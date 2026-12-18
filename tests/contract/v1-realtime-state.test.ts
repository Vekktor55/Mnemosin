import { describe, expect, it } from 'vitest';

import {
  MatchId,
  ParticipantId,
  V1_CLIENT_MESSAGE_TYPES,
  V1_SERVER_MESSAGE_TYPES,
  V1ClientEnvelopeSchema,
  V1FloorGeometryEventSchema,
  V1MatchStateEventSchema,
  V1PublicViewSchema,
  V1ServerEnvelopeSchema,
} from '@mnemosin/contracts';

/**
 * Трек A / Шаг A5: контракты персонального realtime-канала v1.
 *
 * ГЛАВНЫЙ ИНВАРИАНТ: публичная схема состояния **строгая** — лишнее поле
 * (например, чужая роль) должно отклоняться валидацией, а не проскакивать
 * в сериализованный пакет. Персональный слой — ровно один, для адресата.
 */

const MATCH_ID = MatchId.parse('44444444-4444-4444-8444-444444444444');
const PARTICIPANT_A = ParticipantId.parse('55555555-5555-4555-8555-555555555555');
const PARTICIPANT_B = ParticipantId.parse('66666666-6666-4666-8666-666666666666');

const PUBLIC_VIEW = {
  phase: 'floor_active',
  currentFloorIndex: 1,
  totalFloors: 3,
  participants: [
    { participantId: PARTICIPANT_A, status: 'active' },
    { participantId: PARTICIPANT_B, status: 'active' },
  ],
  holds: [],
  devices: {
    generator: { anchorId: 'anchor-generator', status: 'online' },
    purifier: { anchorId: 'anchor-purifier', status: 'idle', progressMs: 0 },
  },
  terminal: null,
  result: null,
  timeline: [],
} as const;

const PLAYER_VIEW = {
  participantId: PARTICIPANT_A,
  phase: 'floor_active',
  role: null,
  roleKnown: false,
  activeSlot: { kind: 'empty' },
  hiddenSlot: { kind: 'empty' },
  symptomsActive: false,
  anchorLabels: {},
  scanResults: [],
  hold: null,
  scan: null,
  incomingTransfer: null,
} as const;

const MATCH_STATE = {
  matchId: MATCH_ID,
  serverNowMs: 1_700_000_000_000,
  publicView: PUBLIC_VIEW,
  playerView: PLAYER_VIEW,
  observerView: null,
  airlock: null,
} as const;

describe('A5 · контракты персонального realtime-канала v1', () => {
  it('публичная схема отклоняет роль, инвентарь и искажения', () => {
    expect(V1PublicViewSchema.safeParse(PUBLIC_VIEW).success).toBe(true);
    expect(V1PublicViewSchema.safeParse({ ...PUBLIC_VIEW, role: 'traitor' }).success).toBe(false);
    expect(V1PublicViewSchema.safeParse({ ...PUBLIC_VIEW, hiddenSlot: { kind: 'empty' } }).success).toBe(false);
    expect(V1PublicViewSchema.safeParse({ ...PUBLIC_VIEW, distortions: [] }).success).toBe(false);
    expect(V1PublicViewSchema.safeParse({ ...PUBLIC_VIEW, symptomsActive: true }).success).toBe(false);
  });

  it('состояние матча принимает один персональный слой и отклоняет лишние поля', () => {
    expect(V1MatchStateEventSchema.safeParse(MATCH_STATE).success).toBe(true);
    expect(V1MatchStateEventSchema.safeParse({ ...MATCH_STATE, extra: true }).success).toBe(false);
    expect(
      V1MatchStateEventSchema.safeParse({
        ...MATCH_STATE,
        playerView: { ...PLAYER_VIEW, participantId: PARTICIPANT_B },
        observerView: {
          participantId: PARTICIPANT_A,
          phase: 'floor_active',
          role: null,
          roleKnown: false,
          public: PUBLIC_VIEW,
        },
      }).success,
    ).toBe(true);
  });

  it('v1-конверты команд строги: лишние поля и неизвестные типы отклоняются', () => {
    const envelope = {
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: '77777777-7777-4777-8777-777777777777',
      type: 'scene:hold:start',
      payload: { anchorId: 'anchor-task-read', holdKind: 'generic_task', clientSentAtMs: 1 },
    };
    expect(V1ClientEnvelopeSchema.safeParse(envelope).success).toBe(true);
    expect(
      V1ClientEnvelopeSchema.safeParse({
        ...envelope,
        payload: { ...envelope.payload, extra: 1 },
      }).success,
    ).toBe(false);
    expect(V1ClientEnvelopeSchema.safeParse({ ...envelope, type: 'scene:unknown' }).success).toBe(false);
    expect(V1ClientEnvelopeSchema.safeParse({ ...envelope, schemaVersion: 2 }).success).toBe(false);
  });

  it('каталоги v1 содержат команды и события A5', () => {
    expect(V1_CLIENT_MESSAGE_TYPES).toContain('scene:item:transfer:respond');
    expect(V1_CLIENT_MESSAGE_TYPES).toContain('scene:syringe:inject');
    expect(V1_SERVER_MESSAGE_TYPES).toContain('match:v1:state');
    expect(V1_SERVER_MESSAGE_TYPES).toContain('match:v1:floor');
    expect(V1_SERVER_MESSAGE_TYPES).toContain('match:v1:error');
    expect(V1_SERVER_MESSAGE_TYPES).toContain('scene:protocol:card');
    expect(V1_SERVER_MESSAGE_TYPES).toContain('scene:syringe:result');
  });

  it('серверный конверт валидирует персональный снапшот и структурированную ошибку', () => {
    expect(
      V1ServerEnvelopeSchema.safeParse({
        protocolVersion: 'v1',
        schemaVersion: 1,
        messageId: '88888888-8888-4888-8888-888888888888',
        type: 'match:v1:state',
        payload: MATCH_STATE,
      }).success,
    ).toBe(true);
    expect(
      V1ServerEnvelopeSchema.safeParse({
        protocolVersion: 'v1',
        schemaVersion: 1,
        messageId: '88888888-8888-4888-8888-888888888888',
        type: 'match:v1:floor',
        payload: {
          matchId: MATCH_ID,
          floorIndex: 1,
          anchors: [{ anchorId: 'anchor-info-terminal', cell: { gx: 1, gy: 2 }, kind: 'info_terminal' }],
          zones: [{ zoneId: 'zone-lab', label: 'Лаборатория', cells: [{ gx: 1, gy: 2 }] }],
        },
      }).success,
    ).toBe(true);
    expect(
      V1FloorGeometryEventSchema.safeParse({
        matchId: MATCH_ID,
        floorIndex: 1,
        anchors: [{ anchorId: 'anchor-info-terminal', cell: { gx: 1, gy: 2 }, kind: 'info_terminal' }],
        zones: [{ zoneId: 'zone-lab', label: 'Лаборатория', cells: [{ gx: 1, gy: 2 }] }],
      }).success,
    ).toBe(true);
    expect(
      V1ServerEnvelopeSchema.safeParse({
        protocolVersion: 'v1',
        schemaVersion: 1,
        messageId: '88888888-8888-4888-8888-888888888888',
        type: 'match:v1:error',
        payload: { code: 'INPUT_INVALID', messageKey: 'v1.command_rejected', retryable: false },
      }).success,
    ).toBe(true);
  });
});
