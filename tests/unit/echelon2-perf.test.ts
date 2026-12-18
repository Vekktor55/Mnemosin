import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import Fastify from 'fastify';
import { describe, expect, it } from 'vitest';

import {
  FloorManifestSchema,
  InputSequence,
  InputStreamId,
  MatchId,
  ParticipantId,
  V1ServerEnvelopeSchema,
  WorldEpoch,
  type FloorManifest,
  type V1ServerEnvelope,
} from '@mnemosin/contracts';
import { HotRuntime } from '@mnemosin/core';
import { JwtService } from '@mnemosin/gateway-http';
import {
  ConnectionRegistry,
  DELTA_KEEPALIVE_TICKS,
  SceneReplicationService,
  projectionChanges,
  realtimeNetworkConfig,
  type WsGatewayDeps,
} from '@mnemosin/gateway-ws';
import {
  ActiveMatchRegistry,
  V1Session,
  floorManifestToSpatialWorldPack,
  loadMovementConfig,
  loadV1RuntimeConfig,
  prototypeHotRuntimeConfig,
  prototypeStaticScene,
  registerLobbyRoutes,
} from '@mnemosin/server';

import {
  buildRoomLightIndex,
  computeCharacterLightResponse,
} from '../../client/src/game-world/lighting/scene-lighting.js';
import { CHARACTER_VISUAL_CONFIG } from '../../client/src/game-world/character/character-config.js';
import { buildFloorShadowModel } from '../../client/src/game-world/character/character-shadow.js';
import { parseHeroSheetManifest } from '../../client/src/game-world/character/hero-sheet.js';
import { handleV1Message, resetV1State, v1Store } from '../../client/src/stores/v1.js';
import { get } from 'svelte/store';

const ROOT = process.cwd();
const FLOOR_1_MANIFEST: FloorManifest = FloorManifestSchema.parse(
  JSON.parse(readFileSync(resolve(ROOT, 'content/floors/floor-1/floor-1.manifest.json'), 'utf8')),
);
const FLOOR_1_PACK = floorManifestToSpatialWorldPack(FLOOR_1_MANIFEST);
const MOVEMENT_CONFIG = loadMovementConfig(ROOT);
const V1_CONFIG = loadV1RuntimeConfig(ROOT);

describe('Echelon 2 · производительность, репликация, лобби 6–10 игроков и клиентский свет', () => {
  it('Блок 1: нагрузочный тест 10 одновременно движущихся игроков на реальном floor-1 укладывается в << 50 мс/тик', () => {
    const matchId = MatchId.parse('11111111-1111-4111-8111-111111111101');
    const spawnIds = FLOOR_1_PACK.spawnPoints.map((sp) => sp.spawnPointId);
    const players = Array.from({ length: 10 }, (_, idx) => ({
      participantId: ParticipantId.parse(`11111111-1111-4111-8111-1111111100${String(idx).padStart(2, '0')}`),
      spawnPointId: spawnIds[idx % spawnIds.length]!,
    }));

    const runtime = new HotRuntime({
      pack: FLOOR_1_PACK,
      players,
      config: prototypeHotRuntimeConfig(MOVEMENT_CONFIG),
      matchId,
      worldEpoch: WorldEpoch.parse(1),
    });

    const v1 = new V1Session({
      matchId,
      manifests: [FLOOR_1_MANIFEST],
      config: V1_CONFIG,
      players: runtime.getState().players.map((p) => ({
        participantId: p.participantId,
        position: { x: p.position.x, y: p.position.y },
      })),
    });

    const streams = new Map<ParticipantId, InputStreamId>();
    for (const [idx, p] of players.entries()) {
      const streamId = InputStreamId.parse(`22222222-2222-4222-8222-2222222200${String(idx).padStart(2, '0')}`);
      streams.set(p.participantId, streamId);
      runtime.activateInputStream(p.participantId, streamId);
    }

    const dirs = [
      { directionX: 1, directionY: 0 },
      { directionX: 0, directionY: 1 },
      { directionX: -1, directionY: 0 },
      { directionX: 0, directionY: -1 },
      { directionX: 1, directionY: 1 },
    ] as const;

    const tickDurationsMs: number[] = [];
    let nowMs = 1_700_000_000_000;
    const totalTicks = 100;

    for (let tick = 1; tick <= totalTicks; tick += 1) {
      for (const [idx, p] of players.entries()) {
        const dir = dirs[(tick + idx) % dirs.length]!;
        runtime.receiveValidatedInput(p.participantId, {
          inputStreamId: streams.get(p.participantId)!,
          inputSequence: InputSequence.parse(tick),
          input: dir,
          clientSentAt: nowMs,
        });
      }
      const started = performance.now();
      const result = runtime.tick();
      v1.tick(runtime.getState().players, nowMs);
      const elapsed = performance.now() - started;
      tickDurationsMs.push(elapsed);
      expect(result.diagnostics.overrun).toBe(false);
      nowMs += 50;
    }

    const avgMs = tickDurationsMs.reduce((sum, v) => sum + v, 0) / tickDurationsMs.length;
    const maxMs = Math.max(...tickDurationsMs);
    expect(avgMs).toBeLessThan(10);
    expect(maxMs).toBeLessThan(50);
  });

  it('Блок 2.1: projectionChanges сравнивает поля без JSON.stringify и корректно пропускает пустые дельты', () => {
    const matchId = MatchId.parse('11111111-1111-4111-8111-111111111102');
    const p1 = ParticipantId.parse('11111111-1111-4111-8111-111111111201');
    const runtime = new HotRuntime({
      pack: FLOOR_1_PACK,
      players: [{ participantId: p1, spawnPointId: FLOOR_1_PACK.spawnPoints[0]!.spawnPointId }],
      config: prototypeHotRuntimeConfig(MOVEMENT_CONFIG),
      matchId,
      worldEpoch: WorldEpoch.parse(1),
    });

    const registry = new ConnectionRegistry();
    const deps: WsGatewayDeps = {
      hot: {
        runtime,
        scheduler: { start: () => undefined, stop: () => undefined, status: () => ({ started: true, backlogMs: 0 }) },
        setTickListener: () => undefined,
      },
      scene: prototypeStaticScene(FLOOR_1_PACK),
      authenticate: async () => ({ ok: false, code: 'AUTH_INVALID' }),
      limits: realtimeNetworkConfig(),
      serverVersion: 'test',
      contractsVersion: '1',
    };

    const replication = new SceneReplicationService(deps, registry);
    const baseProj = {
      projectionKind: 'player' as const,
      entities: [{ participantId: p1, position: { x: 1, y: 2 }, velocity: { x: 0, y: 0 } }],
      objects: [],
      environment: deps.scene.environment,
    };
    expect(projectionChanges(baseProj, { ...baseProj, entities: [{ ...baseProj.entities[0]! }] }).hasChanges).toBe(
      false,
    );
    expect(
      projectionChanges(baseProj, {
        ...baseProj,
        entities: [{ participantId: p1, position: { x: 1.1, y: 2 }, velocity: { x: 1, y: 0 } }],
      }).hasChanges,
    ).toBe(true);
    expect(DELTA_KEEPALIVE_TICKS).toBeGreaterThanOrEqual(5);
    expect(replication).toBeDefined();
  });

  it('Блок 2.3: V1Session шлёт match:v1:floor один раз при attach, а match:v1:state не содержит anchors/zones', () => {
    const matchId = MatchId.parse('11111111-1111-4111-8111-111111111103');
    const p1 = ParticipantId.parse('11111111-1111-4111-8111-111111111301');
    const p2 = ParticipantId.parse('11111111-1111-4111-8111-111111111302');
    const session = new V1Session({
      matchId,
      manifests: [FLOOR_1_MANIFEST],
      config: V1_CONFIG,
      roles: ['carrier', 'civilian'],
      players: [
        { participantId: p1, position: { x: 2.5, y: 2.5 } },
        { participantId: p2, position: { x: 3.5, y: 2.5 } },
      ],
    });

    const frames: V1ServerEnvelope[] = [];
    session.attach(
      {
        participantId: p1,
        matchId,
        connectionId: 'conn-1',
        send: (raw) => frames.push(V1ServerEnvelopeSchema.parse(JSON.parse(raw))),
      },
      1_700_000_000_000,
    );

    const floorFrames = frames.filter((f) => f.type === 'match:v1:floor');
    const stateFrames = frames.filter((f) => f.type === 'match:v1:state');
    expect(floorFrames).toHaveLength(1);
    expect(stateFrames).toHaveLength(1);
    expect(floorFrames[0]?.type === 'match:v1:floor' && floorFrames[0].payload.anchors.length).toBe(
      FLOOR_1_MANIFEST.anchors.length,
    );
    expect('anchors' in (stateFrames[0]!.payload as Record<string, unknown>)).toBe(false);
    expect('zones' in (stateFrames[0]!.payload as Record<string, unknown>)).toBe(false);

    // Клиентский store корректно сохраняет геометрию из match:v1:floor
    resetV1State();
    for (const frame of frames) handleV1Message(frame);
    const clientState = get(v1Store);
    expect(clientState.floor?.floorIndex).toBe(1);
    expect(clientState.floor?.anchors.length).toBe(FLOOR_1_MANIFEST.anchors.length);
    expect(clientState.state?.matchId).toBe(matchId);
  });

  it('Блок 3.1: ActiveMatchRegistry + HTTP-лобби создают и пересоздают матч на 6–10 игроков без рестарта', async () => {
    const jwt = new JwtService({
      secret: 'echelon2-lobby-test-secret-0123456789abcdef0123456789',
      accessTtlSeconds: 3600,
      refreshTtlSeconds: 86_400,
    });
    const registry = new ActiveMatchRegistry({
      pack: FLOOR_1_PACK,
      spawnPointIds: FLOOR_1_PACK.spawnPoints.map((sp) => sp.spawnPointId),
      manifest: FLOOR_1_MANIFEST,
      v1Config: V1_CONFIG,
      movement: MOVEMENT_CONFIG,
      jwt,
    });

    const app = Fastify();
    registerLobbyRoutes(app, registry);
    await app.ready();

    try {
      // Создаём матч на 8 игроков
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/matches',
        payload: { playerCount: 8, displayName: 'Host' },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json() as {
        matchId: string;
        maxPlayers: number;
        joinedCount: number;
        token: string;
      };
      expect(created.maxPlayers).toBe(8);
      expect(created.joinedCount).toBe(1);
      expect((await registry.authenticateWsToken(created.token)).ok).toBe(true);

      // Добираем ещё 7 игроков (итого 8/8)
      for (let i = 2; i <= 8; i += 1) {
        const joinRes = await app.inject({
          method: 'POST',
          url: `/api/matches/${created.matchId}/join`,
          payload: { displayName: `Player ${i}` },
        });
        expect(joinRes.statusCode).toBe(200);
        const joined = joinRes.json() as { token: string };
        expect((await registry.authenticateWsToken(joined.token)).ok).toBe(true);
      }

      // 9-й игрок получает отказ (матч полон)
      const fullRes = await app.inject({
        method: 'POST',
        url: `/api/matches/${created.matchId}/join`,
        payload: { displayName: 'Overflow' },
      });
      expect(fullRes.statusCode).toBeGreaterThanOrEqual(400);

      // Пересоздаём новый матч на 6 игроков без перезапуска сервера
      const recreateRes = await app.inject({
        method: 'POST',
        url: '/api/matches',
        payload: { playerCount: 6, displayName: 'NewHost' },
      });
      expect(recreateRes.statusCode).toBe(201);
      const recreated = recreateRes.json() as { matchId: string; maxPlayers: number; token: string };
      expect(recreated.matchId).not.toBe(created.matchId);
      expect(recreated.maxPlayers).toBe(6);
      // Старый токен больше не валиден, новый — валиден
      expect((await registry.authenticateWsToken(created.token)).ok).toBe(false);
      expect((await registry.authenticateWsToken(recreated.token)).ok).toBe(true);
    } finally {
      registry.close();
      await app.close();
    }
  });

  it('Блок 4: индекс ламп по roomId даёт идентичный отклик света, а hero-sheet не требует normal/ao по умолчанию', () => {
    const shadowModel = buildFloorShadowModel(FLOOR_1_MANIFEST, CHARACTER_VISUAL_CONFIG);
    const index = buildRoomLightIndex(shadowModel.rooms, shadowModel.lights);
    const sampleCell = FLOOR_1_MANIFEST.zones[0]!.cells[0]!;
    const player = { x: sampleCell.gx + 0.5, y: sampleCell.gy + 0.5 };
    const ambient: [number, number, number] = [0.12, 0.14, 0.2];

    const unindexed = computeCharacterLightResponse({
      player,
      lights: shadowModel.lights,
      rooms: shadowModel.rooms,
      ambient,
      config: CHARACTER_VISUAL_CONFIG,
      timeSec: 1.5,
    });
    const indexed = computeCharacterLightResponse({
      player,
      lights: shadowModel.lights,
      rooms: shadowModel.rooms,
      roomLightIndex: index,
      ambient,
      config: CHARACTER_VISUAL_CONFIG,
      timeSec: 1.5,
    });
    expect(indexed).toEqual(unindexed);

    const parsedSheet = parseHeroSheetManifest({
      frameWidth: 128,
      frameHeight: 128,
      columns: 4,
      rows: 8,
      animations: {
        idle_s: { row: 0, frames: 1, fps: 4, loop: true, frameAnchors: [{ x: 0.5, y: 0.9 }] },
      },
    });
    expect(parsedSheet.normalMap).toBeUndefined();
    expect(parsedSheet.aoMap).toBeUndefined();
  });
});
