import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FloorManifestSchema,
  MatchId,
  MessageId,
  ParticipantId,
  V1PlayerViewSchema,
  V1ServerEnvelopeSchema,
  type FloorManifest,
  type V1ClientEnvelope,
  type V1MatchConfig,
  type V1ServerEnvelope,
  type WsServerMessageType,
} from '@mnemosin/contracts';
import {
  buildPlayerView,
  V1MatchLifecycle,
  V1Mechanics,
  V1Perception,
  type V1MatchFloor,
  type V1MechanicsConfig,
  type V1PerceptionConfig,
} from '@mnemosin/core';
import { loadV1RuntimeConfig, V1Session } from '@mnemosin/server';
import {
  GameWorld,
  getCollisionWorld,
  setCollisionWorld,
  updatePortalState,
  type GameWorldCanvasHost,
  type GameWorldConnectionInfo,
  type GameWorldFrameScheduler,
  type GameWorldInputPort,
  type GameWorldRendererPort,
  type GameWorldWsPort,
  type WsServerMessage,
} from '@mnemosin/client';
import { describe, expect, it } from 'vitest';

const MATCH_ID = MatchId.parse('00000000-0000-4000-8000-000000000901');
const P1 = ParticipantId.parse('00000000-0000-4000-8000-000000000911');
const P2 = ParticipantId.parse('00000000-0000-4000-8000-000000000912');
const P3 = ParticipantId.parse('00000000-0000-4000-8000-000000000913');
const P4 = ParticipantId.parse('00000000-0000-4000-8000-000000000914');
const P5 = ParticipantId.parse('00000000-0000-4000-8000-000000000915');
const P6 = ParticipantId.parse('00000000-0000-4000-8000-000000000916');
const SIX_PLAYERS = [P1, P2, P3, P4, P5, P6] as const;

const GREYBOX_MANIFEST: FloorManifest = FloorManifestSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json'), 'utf8')),
);
const FLOOR_2_MANIFEST: FloorManifest = { ...GREYBOX_MANIFEST, floorId: 'floor-2', floorIndex: 2 };
const FLOOR_3_MANIFEST: FloorManifest = { ...GREYBOX_MANIFEST, floorId: 'floor-3', floorIndex: 3 };
const RUNTIME_CONFIG = loadV1RuntimeConfig(process.cwd());

const MATCH_CONFIG: V1MatchConfig = {
  totalFloors: 3,
  introFloorDurationMs: 60_000,
  standardFloorDurationMs: 120_000,
  sterilizationDurationMs: 15_000,
  evacuationWindowMs: 15_000,
  airlockDurationMs: 100_000,
};

const THREE_FLOORS: readonly V1MatchFloor[] = [
  { floorIndex: 1, floorId: 'floor-1' },
  { floorIndex: 2, floorId: 'floor-2' },
  { floorIndex: 3, floorId: 'floor-3' },
];

const MECHANICS_CONFIG: V1MechanicsConfig = RUNTIME_CONFIG.mechanics;

const PERCEPTION_CONFIG: V1PerceptionConfig = {
  rng: () => 0.5,
  terminalCountShiftMax: 1,
  terminalTimestampShiftMaxMs: 5_000,
  terminalOmitEntryChance: 0,
  generatorResetLabel: 'Сброс перегрузки генератора',
};

function createSixPlayerLifecycle(): V1MatchLifecycle {
  let seq = 0;
  return new V1MatchLifecycle({
    matchId: MATCH_ID,
    config: MATCH_CONFIG,
    floors: THREE_FLOORS,
    participants: [
      { participantId: P1, role: 'carrier', status: 'active' },
      { participantId: P2, role: 'traitor', status: 'active' },
      { participantId: P3, role: 'detective', status: 'active' },
      { participantId: P4, role: 'civilian', status: 'active' },
      { participantId: P5, role: 'civilian', status: 'active' },
      { participantId: P6, role: 'civilian', status: 'active' },
    ],
    idGenerator: () => {
      seq += 1;
      return `00000000-0000-4000-8000-${seq.toString().padStart(12, '0')}`;
    },
  });
}

function enterAirlock(lifecycle: V1MatchLifecycle, nowMs: number): void {
  lifecycle.completeFloor(nowMs);
  for (const id of SIX_PLAYERS) {
    if (lifecycle.getState().phase !== 'evacuation') break;
    lifecycle.markReachedAirlock(id, nowMs + 100);
  }
}

// ---------------------------------------------------------------------------
// Блок 1: V1MatchLifecycle
// ---------------------------------------------------------------------------

describe('Echelon 1 · Блок 1: V1MatchLifecycle', () => {
  it('1.1 голоса за разных кандидатов не суммируются и завершаются пропуском без изгнания', () => {
    const lifecycle = createSixPlayerLifecycle();
    lifecycle.start(0);
    enterAirlock(lifecycle, 1_000);

    // 4 игрока голосуют за 4 разных цели (порог 4, но у каждого кандидата по 1 голосу).
    lifecycle.submitAirlockVote(P1, { action: 'eject', targetParticipantId: P2 }, 50_000);
    lifecycle.submitAirlockVote(P2, { action: 'eject', targetParticipantId: P3 }, 50_100);
    lifecycle.submitAirlockVote(P3, { action: 'eject', targetParticipantId: P4 }, 50_200);
    const res = lifecycle.submitAirlockVote(P4, { action: 'eject', targetParticipantId: P5 }, 50_300);

    expect(res.voteResult).toEqual({ outcome: 'skipped', ejectedCount: 0 });
    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
    expect(lifecycle.getState().participants.every((p) => p.status === 'active')).toBe(true);
  });

  it('1.2 ничья 3-против-3 переводит голосование в skipped и разблокирует setAirlockReady', () => {
    const lifecycle = createSixPlayerLifecycle();
    lifecycle.start(0);
    enterAirlock(lifecycle, 1_000);

    lifecycle.submitAirlockVote(P1, { action: 'eject', targetParticipantId: P4 }, 50_000);
    lifecycle.submitAirlockVote(P2, { action: 'eject', targetParticipantId: P4 }, 50_100);
    lifecycle.submitAirlockVote(P3, { action: 'eject', targetParticipantId: P4 }, 50_200);
    lifecycle.submitAirlockVote(P4, { action: 'eject', targetParticipantId: P2 }, 50_300);
    lifecycle.submitAirlockVote(P5, { action: 'eject', targetParticipantId: P2 }, 50_400);
    const res = lifecycle.submitAirlockVote(P6, { action: 'eject', targetParticipantId: P2 }, 50_500);

    expect(res.voteResult).toEqual({ outcome: 'skipped', ejectedCount: 0 });
    expect(lifecycle.getState().phase).toBe('floor_active');
    expect(lifecycle.getState().currentFloorIndex).toBe(2);
  });

  it('1.3 reportSyringeContaminated уменьшает cleanSyringesAvailable в публичной проекции', () => {
    const lifecycle = createSixPlayerLifecycle();
    lifecycle.start(0);
    enterAirlock(lifecycle, 1_000);
    for (const id of SIX_PLAYERS) {
      if (lifecycle.getState().phase !== 'airlock') break;
      lifecycle.submitAirlockVote(id, { action: 'skip' }, 50_000);
    }
    expect(lifecycle.getPublicProjection().cleanSyringesAvailable).toBe(2);

    lifecycle.reportSyringeContaminated(51_000);
    expect(lifecycle.getPublicProjection().cleanSyringesAvailable).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Блок 2: V1Mechanics
// ---------------------------------------------------------------------------

describe('Echelon 1 · Блок 2: V1Mechanics', () => {
  it('2.1–2.5 синхронизация observer, сброс якорей на startFloor, реальная зона терминала, автозавершение этажа и заражение шприца', () => {
    const floor1Alt: FloorManifest = {
      ...GREYBOX_MANIFEST,
      anchors: GREYBOX_MANIFEST.anchors.map((a) =>
        a.anchorId === 'anchor-generator' ? { ...a, cell: { gx: 5, gy: 2 } } : a,
      ),
    };
    const floor2Alt: FloorManifest = {
      ...FLOOR_2_MANIFEST,
      anchors: FLOOR_2_MANIFEST.anchors.map((a) =>
        a.anchorId === 'anchor-generator'
          ? { ...a, anchorId: 'anchor-generator-f2' }
          : a.anchorId === 'anchor-purifier'
            ? { ...a, anchorId: 'anchor-purifier-f2' }
            : a,
      ),
    };

    const lifecycle = createSixPlayerLifecycle();
    let mechSeq = 100;
    const mechanics = new V1Mechanics({
      lifecycle,
      idGenerator: () => {
        mechSeq += 1;
        return `00000000-0000-4000-8000-${mechSeq.toString().padStart(12, '0')}`;
      },
      floors: [floor1Alt, floor2Alt, FLOOR_3_MANIFEST],
      config: MECHANICS_CONFIG,
      players: [
        { participantId: P1, role: 'carrier', position: { x: 2.5, y: 4.5 } },
        { participantId: P2, role: 'traitor', position: { x: 5.5, y: 3.5 } },
        { participantId: P3, role: 'detective', position: { x: 2.7, y: 4.5 } },
        { participantId: P4, role: 'civilian', position: { x: 2.8, y: 4.5 } },
        { participantId: P5, role: 'civilian', position: { x: 2.9, y: 4.5 } },
        { participantId: P6, role: 'civilian', position: { x: 3.0, y: 4.5 } },
      ],
    });

    lifecycle.start(0);
    mechanics.startFloor(1, 0);

    // 2.3: запись в терминал берёт реальную зону якоря (anchor-generator -> zone-lab), а не hardcoded zone-hall
    mechanics.startHold(P2, 'anchor-generator', 'sabotage_generator', 100);
    mechanics.tick(100 + MECHANICS_CONFIG.generatorSabotageHoldMs + 50);
    expect(mechanics.getWorldState().terminalLog.some((entry) => entry.zoneId === 'zone-lab')).toBe(true);

    // Восстанавливаем питание генератора после саботажа, чтобы все задачи этажа были доступны
    let now = 100 + MECHANICS_CONFIG.generatorSabotageHoldMs + 100;
    mechanics.startHold(P4, 'anchor-generator', 'repair_generator', now);
    now += MECHANICS_CONFIG.generatorRepairHoldMs + 100;
    mechanics.tick(now);

    // 2.4: выполнение всех обязательных задач этажа вызывает lifecycle.completeFloor() -> evacuation
    for (const task of floor1Alt.tasks) {
      if (task.primitive === 'read') {
        mechanics.readAnchor(P4, task.targetAnchorId ?? task.anchorId, now);
        now += 50;
      } else if (task.primitive === 'hold') {
        mechanics.startHold(P4, task.anchorId, 'generic_task', now);
        now += (task.durationMs ?? 5_000) + 50;
      } else if (task.primitive === 'keypad') {
        mechanics.submitKeypad(P4, task.taskId, task.sequence ?? [], now);
        now += 50;
      } else {
        const itemId = task.availability?.requiredItemId ?? `task-item-${task.taskId}`;
        mechanics.pickupItem(P4, 'task_item', itemId, now);
        mechanics.insertTaskItem(P4, task.targetAnchorId ?? task.anchorId, itemId, now + 10);
        now += 50;
      }
      mechanics.tick(now);
    }
    expect([...mechanics.getWorldState().completedTaskIds].sort()).toEqual(floor1Alt.tasks.map((t) => t.taskId).sort());
    expect(lifecycle.getState().phase).toBe('evacuation');

    // 2.1: опоздавший игрок (P6) становится observer в lifecycle, и mechanics.tick() синхронизирует его статус
    for (const id of [P1, P2, P3, P4, P5]) {
      lifecycle.markReachedAirlock(id, now + 100);
    }
    now += MATCH_CONFIG.evacuationWindowMs + 200;
    lifecycle.tick(now);
    mechanics.tick(now);
    expect(mechanics.getWorldState().players.get(P6)?.status).toBe('observer');

    // 2.2: startFloor(2) обновляет generator.anchorId и purifier.anchorId из манифеста 2-го этажа и чистит holds/tasks
    mechanics.startFloor(2, now + 100);
    expect(mechanics.getWorldState().generator.anchorId).toBe('anchor-generator-f2');
    expect(mechanics.getWorldState().purifier.anchorId).toBe('anchor-purifier-f2');
    expect(mechanics.getWorldState().holds.size).toBe(0);
    expect(mechanics.getWorldState().completedTaskIds.size).toBe(0);

    // 2.5: contaminate_syringe вызывает lifecycle.reportSyringeContaminated()
    for (const id of [P1, P2, P3, P4, P5]) {
      if (lifecycle.getState().phase !== 'airlock') break;
      lifecycle.submitAirlockVote(id, { action: 'skip' }, now + 200);
    }
    mechanics.tick(now + 350);
    expect(lifecycle.getPublicProjection().cleanSyringesAvailable).toBe(2);
    const issuedSyringeId = [...mechanics.getWorldState().syringes.keys()][0];
    expect(issuedSyringeId).toBeDefined();
    mechanics.pickupItem(P2, 'syringe', issuedSyringeId!, now + 400);
    mechanics.startHold(P2, 'anchor-generator-f2', 'contaminate_syringe', now + 500);
    mechanics.tick(now + 500 + MECHANICS_CONFIG.contaminateHoldMs + 50);
    expect(lifecycle.getPublicProjection().cleanSyringesAvailable).toBe(1);
  });
});

// ---------------------------------------------------------------------------
// Блок 3: V1Perception & V1PlayerViewSchema
// ---------------------------------------------------------------------------

describe('Echelon 1 · Блок 3: V1Perception и сокрытие distortions', () => {
  it('3.1–3.2 V1PlayerViewSchema отклоняет distortions, а getAnchorLabels скрывает роль Носителя', () => {
    const validView = {
      participantId: P1,
      phase: 'floor_active',
      role: null,
      roleKnown: false,
      activeSlot: { kind: 'empty' },
      hiddenSlot: { kind: 'empty' },
      symptomsActive: false,
      anchorLabels: { 'anchor-generator': 'Сброс перегрузки генератора' },
      scanResults: [],
    };
    expect(V1PlayerViewSchema.safeParse(validView).success).toBe(true);
    expect(V1PlayerViewSchema.safeParse({ ...validView, distortions: [] }).success).toBe(false);

    const lifecycle = createSixPlayerLifecycle();
    let mechSeq = 200;
    const mechanics = new V1Mechanics({
      lifecycle,
      idGenerator: () => {
        mechSeq += 1;
        return `00000000-0000-4000-8000-${mechSeq.toString().padStart(12, '0')}`;
      },
      floors: [GREYBOX_MANIFEST, FLOOR_2_MANIFEST, FLOOR_3_MANIFEST],
      config: MECHANICS_CONFIG,
      players: [
        { participantId: P1, role: 'carrier', position: { x: 2.5, y: 4.5 } },
        { participantId: P2, role: 'traitor', position: { x: 2.5, y: 4.5 } },
        { participantId: P3, role: 'detective', position: { x: 2.5, y: 4.5 } },
        { participantId: P4, role: 'civilian', position: { x: 2.5, y: 4.5 } },
        { participantId: P5, role: 'civilian', position: { x: 2.5, y: 4.5 } },
        { participantId: P6, role: 'civilian', position: { x: 2.5, y: 4.5 } },
      ],
    });
    let flagSeq = 0;
    const perception = new V1Perception({
      mechanics,
      config: PERCEPTION_CONFIG,
      idGenerator: () => {
        flagSeq += 1;
        return `00000000-0000-4000-8000-${flagSeq.toString().padStart(12, '0')}`;
      },
    });

    lifecycle.start(0);
    mechanics.startFloor(2, 0);

    // getHoldLabel и getAnchorLabels не имеют побочных эффектов
    const carrierLabels = perception.getAnchorLabels(P1);
    const civilianLabels = perception.getAnchorLabels(P4);
    expect(carrierLabels['anchor-generator']).toBe(PERCEPTION_CONFIG.generatorResetLabel);
    expect(civilianLabels['anchor-generator']).toBeUndefined();
    expect(perception.getFlags(P1)).toHaveLength(0);

    const view = buildPlayerView(mechanics.getWorldState(), lifecycle.getState(), P1, {
      anchorLabels: carrierLabels,
    });
    expect('distortions' in view).toBe(false);
    expect(view.anchorLabels['anchor-generator']).toBe(PERCEPTION_CONFIG.generatorResetLabel);
  });
});

// ---------------------------------------------------------------------------
// Блок 4: V1Session
// ---------------------------------------------------------------------------

describe('Echelon 1 · Блок 4: V1Session', () => {
  const S_CIV = ParticipantId.parse('00000000-0000-4000-8000-000000000801');
  const S_CAR = ParticipantId.parse('00000000-0000-4000-8000-000000000802');
  const S_TRA = ParticipantId.parse('00000000-0000-4000-8000-000000000803');
  const SESSION_PLAYERS = [S_CIV, S_CAR, S_TRA] as const;

  function makeEnvelope<T extends V1ClientEnvelope['type']>(
    type: T,
    payload: Extract<V1ClientEnvelope, { type: T }>['payload'],
  ): V1ClientEnvelope {
    return {
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: MessageId.parse('00000000-0000-4000-8000-000000000899'),
      type,
      payload,
    } as V1ClientEnvelope;
  }

  function decodeFrames(frames: readonly string[]): V1ServerEnvelope[] {
    return frames.map((raw) => V1ServerEnvelopeSchema.parse(JSON.parse(raw)));
  }

  it('4.1 отклонённая команда не вызывает publishAll другим игрокам', () => {
    const session = new V1Session({
      matchId: MATCH_ID,
      manifests: [GREYBOX_MANIFEST],
      players: [
        { participantId: S_CIV, position: { x: 2.5, y: 4.5 } },
        { participantId: S_CAR, position: { x: 6.5, y: 3.5 } },
        { participantId: S_TRA, position: { x: 5.5, y: 3.5 } },
      ],
      config: RUNTIME_CONFIG,
      roles: ['civilian', 'carrier', 'traitor'],
    });
    const framesCiv: string[] = [];
    const framesCar: string[] = [];
    session.attach(
      { participantId: S_CIV, matchId: MATCH_ID, connectionId: 'c1', send: (f) => framesCiv.push(f) },
      1_000,
    );
    session.attach(
      { participantId: S_CAR, matchId: MATCH_ID, connectionId: 'c2', send: (f) => framesCar.push(f) },
      1_000,
    );
    framesCiv.length = 0;
    framesCar.length = 0;

    // Некорректная команда (голосование вне фазы airlock) -> ошибка отправителю, другим ничего не шлётся.
    session.receive(S_CIV, makeEnvelope('match:airlock:vote', { matchId: MATCH_ID, action: 'skip' }), 1_100);

    const civMessages = decodeFrames(framesCiv);
    expect(civMessages.some((m) => m.type === 'match:v1:error')).toBe(true);
    expect(framesCar).toHaveLength(0);
  });

  it('4.4–4.5 deliverCleanSyringe через scene:item:insert на evacuation_zone и авто-reveal после всех догадок', () => {
    const evacAnchor = GREYBOX_MANIFEST.anchors.find((a) => a.kind === 'evacuation_zone');
    expect(evacAnchor).toBeDefined();

    const evacPos = { x: evacAnchor!.cell.gx + 0.5, y: evacAnchor!.cell.gy + 0.5 };
    const session = new V1Session({
      matchId: MATCH_ID,
      manifests: [GREYBOX_MANIFEST],
      players: SESSION_PLAYERS.map((participantId) => ({ participantId, position: { ...evacPos } })),
      config: {
        ...RUNTIME_CONFIG,
        match: { ...RUNTIME_CONFIG.match, totalFloors: 3 },
      },
      roles: ['civilian', 'carrier', 'traitor'],
    });
    const framesCiv: string[] = [];
    const framesCar: string[] = [];
    const framesTra: string[] = [];
    session.attach(
      { participantId: S_CIV, matchId: MATCH_ID, connectionId: 'c1', send: (f) => framesCiv.push(f) },
      1_000,
    );
    session.attach(
      { participantId: S_CAR, matchId: MATCH_ID, connectionId: 'c2', send: (f) => framesCar.push(f) },
      1_000,
    );
    session.attach(
      { participantId: S_TRA, matchId: MATCH_ID, connectionId: 'c3', send: (f) => framesTra.push(f) },
      1_000,
    );

    // Продвигаем lifecycle на финальный 3-й этаж (1 -> 2 -> 3) и синхронизируем mechanics через tick().
    const lc = session.lifecycle;
    let t = 2_000;
    for (let floor = 1; floor <= 2; floor += 1) {
      lc.completeFloor(t);
      t += 100;
      for (const id of SESSION_PLAYERS) {
        if (lc.getState().phase !== 'evacuation') break;
        lc.markReachedAirlock(id, t);
      }
      t += 100;
      for (const id of SESSION_PLAYERS) {
        if (lc.getState().phase !== 'airlock') break;
        lc.submitAirlockVote(id, { action: 'skip' }, t);
      }
      t += 100;
      session.mechanics.tick(t);
    }
    expect(lc.getState().currentFloorIndex).toBe(3);

    // 4.4: Доставка чистого шприца на финальном этаже через scene:item:insert на evacuation_zone
    const issuedSyringeId = [...session.mechanics.getWorldState().syringes.keys()][0];
    expect(issuedSyringeId).toBeDefined();
    session.mechanics.pickupItem(S_CIV, 'syringe', issuedSyringeId!, t);
    session.receive(
      S_CIV,
      makeEnvelope('scene:item:insert', { anchorId: evacAnchor!.anchorId, itemId: issuedSyringeId! }),
      t + 100,
    );
    expect(lc.getPublicProjection().cleanSyringesDelivered).toBe(1);

    // 4.5: Автоматический reveal() и рассылка match:postgame:reveal после догадок от всех участников
    lc.reportGoalUnreachable(t + 200);
    framesCiv.length = 0;
    for (const id of SESSION_PLAYERS) {
      session.receive(
        id,
        makeEnvelope('match:postgame:guess', {
          guess: {
            suspectedCarrierId: S_CAR,
            suspectedTraitorId: S_TRA,
          },
        }),
        t + 300,
      );
    }
    expect(lc.getState().phase).toBe('postgame_reveal');
    const civMessages = decodeFrames(framesCiv);
    expect(civMessages.some((m) => m.type === 'match:postgame:reveal')).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// Блок 5: Клиент (collision.ts & GameWorld.ts)
// ---------------------------------------------------------------------------

describe('Echelon 1 · Блок 5: клиентская коллизия и GameWorld', () => {
  it('5.4 updatePortalState сопоставляет и portalId, и stateObjectId', () => {
    setCollisionWorld({
      bounds: { minGx: 0, minGy: 0, maxGx: 2, maxGy: 1 },
      cells: [
        { gx: 0, gy: 0, walkable: true },
        { gx: 1, gy: 0, walkable: true },
      ],
      edges: [
        {
          from: { gx: 0, gy: 0 },
          to: { gx: 1, gy: 0 },
          blocksMovement: false,
          portalId: 'portal-door-1',
        },
      ],
      portals: [
        {
          portalId: 'portal-door-1',
          kind: 'door',
          cells: [
            { gx: 0, gy: 0 },
            { gx: 1, gy: 0 },
          ],
          stateObjectId: 'obj-door-uuid-1',
          initialState: 'closed',
        },
      ],
    });
    updatePortalState('obj-door-uuid-1', 'open');
    expect(getCollisionWorld()?.portals[0]?.state).toBe('open');
    updatePortalState('portal-door-1', 'closed');
    expect(getCollisionWorld()?.portals[0]?.state).toBe('closed');
  });

  it('5.5 GameWorld.start() прерывается после destroy() во время асинхронной инициализации', async () => {
    let resolveInit!: () => void;
    const initPromise = new Promise<void>((r) => {
      resolveInit = r;
    });
    let destroyed = false;
    let clientReadyCalls = 0;

    const fakeWs: GameWorldWsPort = {
      on<T extends WsServerMessageType>(_type: T, _handler: (m: WsServerMessage<T>) => void) {
        return () => {};
      },
      send() {},
      sendClientReady() {
        clientReadyCalls += 1;
      },
      requestResync() {},
      isReady: () => true,
      getConnectionInfo: (): GameWorldConnectionInfo => ({
        actorId: P1,
        inputStreamId: MATCH_ID,
        lastRttMs: 10,
        lastSceneSequence: null,
        worldEpoch: 1,
      }),
    };

    const fakeRenderer: GameWorldRendererPort = {
      init: () => initPromise,
      setWorldBounds() {},
      setFloorVisuals() {},
      setSceneObjects() {},
      syncActors() {},
      centerCameraOn() {},
      updateLighting() {},
      resize() {},
      destroy() {
        destroyed = true;
      },
    };

    const fakeInput: GameWorldInputPort = {
      attach() {},
      detach() {},
      reset() {},
      setOnChange() {},
      getDirection: () => ({ x: 0, y: 0 }),
    };

    const fakeScheduler: GameWorldFrameScheduler = {
      request: () => 1,
      cancel() {},
      now: () => 0,
    };

    const fakeHost: GameWorldCanvasHost = {
      clientWidth: 800,
      clientHeight: 600,
      appendChild() {},
    };

    const world = new GameWorld({
      ws: fakeWs,
      host: fakeHost,
      renderer: fakeRenderer,
      input: fakeInput,
      scheduler: fakeScheduler,
    });

    const startPromise = world.start();
    world.destroy();
    resolveInit();
    await startPromise;

    expect(destroyed).toBe(true);
    expect(clientReadyCalls).toBe(0);
  });
});
