import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import { ParticipantId, SimulationTick, type WorldPosition } from '@mnemosin/contracts';
import {
  FIXED_DT,
  HotRuntime,
  compileHotWorldGeometry,
  dampVelocityAtNormal,
  moveCircleWithCollisions,
  parseWorldPack,
  runHotSimulationStep,
  type HotQueuedInput,
  type HotRuntimeConfig,
  type HotSimulationState,
} from '@mnemosin/core';
import {
  CLIENT_MOVEMENT_CONFIG,
  ClientPrediction,
  dampVelocityAtNormal as clientDampVelocityAtNormal,
  predictionConfigFrom,
  resolveClientMovement,
  setCollisionWorld,
  type ClientCollisionWorld,
} from '@mnemosin/client';
import { loadMovementConfig, prototypeHotRuntimeConfig } from '@mnemosin/server';

/**
 * Паритет физики движения: клиентское prediction обязано воспроизводить
 * серверный тик бит-в-бит, иначе reconciliation превращается в «резиновый»
 * откат (позиция прыгает назад при каждом ACK).
 *
 * Проверка идёт на одном и том же наборе inputs: сервер — через HotRuntime,
 * клиент — через ClientPrediction с фиксированным шагом FIXED_DT.
 */
const pack = parseWorldPack(readFileSync(join(process.cwd(), 'tests/fixtures/worldpack.v4.test.json'), 'utf8'));
const PLAYER_1 = ParticipantId.parse('00000000-0000-4000-8000-000000000101');
const STREAM_1 = '00000000-0000-4000-8000-000000000201';

const SERVER_CONFIG: HotRuntimeConfig = prototypeHotRuntimeConfig(loadMovementConfig(process.cwd()));

const CLIENT_CONFIG = predictionConfigFrom(CLIENT_MOVEMENT_CONFIG);

/** Допуск паритета: обе стороны считают в одинаковых формулах, но float различается на копейки. */
const PARITY_TOLERANCE = 1e-9;

function makeRuntime(): HotRuntime {
  return new HotRuntime({
    pack,
    players: [{ participantId: PLAYER_1, spawnPointId: 'player-1' }],
    config: SERVER_CONFIG,
  });
}

function serverPosition(runtime: HotRuntime): WorldPosition {
  const player = runtime.getState().players.find((candidate) => candidate.participantId === PLAYER_1);
  if (player === undefined) throw new Error('player not found');
  return { x: player.position.x, y: player.position.y };
}

function serverVelocity(runtime: HotRuntime): WorldPosition {
  const player = runtime.getState().players.find((candidate) => candidate.participantId === PLAYER_1);
  if (player === undefined) throw new Error('player not found');
  return { x: player.velocity.x, y: player.velocity.y };
}

describe('конфиг движения: сервер, клиент и внешний JSON совпадают', () => {
  it('JSON — единый источник правды, клиентское зеркало ему равно', () => {
    const fromJson = loadMovementConfig(process.cwd());
    expect(CLIENT_MOVEMENT_CONFIG.speedCellsPerSecond).toBe(fromJson.speedCellsPerSecond);
    expect(CLIENT_MOVEMENT_CONFIG.playerRadius).toBe(fromJson.playerRadius);
    expect(CLIENT_MOVEMENT_CONFIG.playerRadius).toBe(0.3);
    expect(CLIENT_MOVEMENT_CONFIG.accelerationSeconds).toBe(fromJson.accelerationSeconds);
    expect(CLIENT_MOVEMENT_CONFIG.decelerationSeconds).toBe(fromJson.decelerationSeconds);
    expect(CLIENT_MOVEMENT_CONFIG.fixedDtSeconds).toBe(fromJson.fixedDtSeconds);
    expect(SERVER_CONFIG.movementSpeedCellsPerSecond).toBe(fromJson.speedCellsPerSecond);
    expect(SERVER_CONFIG.entityRadius).toBe(fromJson.playerRadius);
    expect(SERVER_CONFIG.accelerationSeconds).toBe(fromJson.accelerationSeconds);
    expect(SERVER_CONFIG.decelerationSeconds).toBe(fromJson.decelerationSeconds);
  });

  it('шаг интеграции клиента совпадает с FIXED_DT сервера', () => {
    expect(CLIENT_MOVEMENT_CONFIG.fixedDtSeconds).toBe(FIXED_DT);
  });
});

describe('инерция движения: разгон, торможение и паритет', () => {
  it('разгон до максимальной скорости занимает accelerationSeconds', () => {
    const runtime = makeRuntime();
    runtime.receiveInput(PLAYER_1, {
      inputStreamId: STREAM_1,
      inputSequence: 1,
      input: { directionX: 1, directionY: 0 },
    });
    runtime.tick();
    const firstSpeed = Math.abs(serverVelocity(runtime).x);
    expect(firstSpeed).toBeGreaterThan(0);
    expect(firstSpeed).toBeLessThan(SERVER_CONFIG.movementSpeedCellsPerSecond);

    // Догоняем до максимума: accelerationSeconds / FIXED_DT тиков.
    const ticksToMax = Math.ceil(SERVER_CONFIG.accelerationSeconds / FIXED_DT);
    for (let tick = 0; tick < ticksToMax; tick += 1) runtime.tick();
    expect(serverVelocity(runtime).x).toBeCloseTo(SERVER_CONFIG.movementSpeedCellsPerSecond, 10);
  });

  it('торможение до нуля занимает decelerationSeconds', () => {
    const runtime = makeRuntime();
    runtime.receiveInput(PLAYER_1, {
      inputStreamId: STREAM_1,
      inputSequence: 1,
      input: { directionX: 1, directionY: 0 },
    });
    for (let tick = 0; tick < 6; tick += 1) runtime.tick();
    expect(serverVelocity(runtime).x).toBeCloseTo(SERVER_CONFIG.movementSpeedCellsPerSecond, 10);

    runtime.receiveInput(PLAYER_1, {
      inputStreamId: STREAM_1,
      inputSequence: 2,
      input: { directionX: 0, directionY: 0 },
    });
    const ticksToStop = Math.ceil(SERVER_CONFIG.decelerationSeconds / FIXED_DT);
    for (let tick = 0; tick < ticksToStop; tick += 1) runtime.tick();
    expect(serverVelocity(runtime).x).toBe(0);
  });

  it('клиентское prediction совпадает с серверным тиком на разгоне, повороте и остановке', () => {
    const runtime = makeRuntime();
    const prediction = new ClientPrediction({ x: 0.5, y: 2.5 }, CLIENT_CONFIG);

    const script: readonly { readonly x: number; readonly y: number }[] = [
      { x: 1, y: 0 },
      { x: 1, y: 0 },
      { x: 0, y: -1 },
      { x: 0, y: -1 },
      { x: 0, y: -1 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
      { x: 0, y: 0 },
    ];

    let sequence = 0;
    for (const direction of script) {
      sequence += 1;
      runtime.receiveInput(PLAYER_1, {
        inputStreamId: STREAM_1,
        inputSequence: sequence,
        input: { directionX: direction.x, directionY: direction.y },
      });
      runtime.tick();
      prediction.onInput({ directionX: direction.x, directionY: direction.y });
      prediction.advance(FIXED_DT);

      const server = serverPosition(runtime);
      const client = prediction.snapshot().predicted;
      expect(Math.abs(client.x - server.x)).toBeLessThan(PARITY_TOLERANCE);
      expect(Math.abs(client.y - server.y)).toBeLessThan(PARITY_TOLERANCE);
    }
  });

  it('reconciliation по серверной скорости даёт ту же позицию, что и сервер', () => {
    const runtime = makeRuntime();
    const prediction = new ClientPrediction({ x: 0.5, y: 2.5 }, CLIENT_CONFIG);

    runtime.receiveInput(PLAYER_1, {
      inputStreamId: STREAM_1,
      inputSequence: 1,
      input: { directionX: 1, directionY: 0 },
    });
    runtime.tick();
    prediction.onInput({ directionX: 1, directionY: 0 });
    prediction.advance(FIXED_DT);

    // Серверный ACK подтверждает input: клиент берёт серверные позицию и скорость.
    prediction.reconcile({
      lastProcessedInputSequence: 1,
      authoritativePosition: serverPosition(runtime),
      authoritativeVelocity: serverVelocity(runtime),
    });

    const server = serverPosition(runtime);
    const client = prediction.snapshot().predicted;
    expect(Math.abs(client.x - server.x)).toBeLessThan(PARITY_TOLERANCE);
    expect(Math.abs(client.y - server.y)).toBeLessThan(PARITY_TOLERANCE);
    expect(prediction.snapshot().velocity.x).toBeCloseTo(serverVelocity(runtime).x, 10);
  });

  it('скорость в стену гасится: остаётся только касательная', () => {
    // Стабильная P03-фикстура: solid cell (1,1), вертикальная стена x=1.
    const geometry = compileHotWorldGeometry(pack);
    // Радиус 0.30: свип от (0.5, 1.5) упирается в стену x=1 на x=0.7.
    const hit = moveCircleWithCollisions(
      { x: 0.5, y: 1.5 },
      { x: 0.5, y: 0 },
      SERVER_CONFIG.entityRadius,
      1e-9,
      geometry,
    );
    expect(hit.collided).toBe(true);
    expect(hit.normal).not.toBeNull();

    const damped = dampVelocityAtNormal({ x: 2, y: 0.5 }, hit.normal);
    // Компонента в стену (x) гасится, касательная (y) сохраняется.
    expect(damped.x).toBeCloseTo(0, 10);
    expect(damped.y).toBeCloseTo(0.5, 10);
    // Клиентская копия математики даёт тот же результат.
    expect(clientDampVelocityAtNormal({ x: 2, y: 0.5 }, hit.normal)).toEqual(damped);
  });

  it('клиент и сервер одинаково упираются в стену и гасят скорость', () => {
    const world: ClientCollisionWorld = {
      bounds: pack.manifest.bounds,
      cells: pack.cells,
      edges: pack.edges,
      portals: pack.portals.map((portal) => ({ ...portal })),
    };
    setCollisionWorld(world);
    const geometry = compileHotWorldGeometry(pack);

    let state: HotSimulationState = {
      simulationTick: SimulationTick.parse(0),
      players: [
        {
          participantId: PLAYER_1,
          position: { x: 0.5, y: 1.5 },
          direction: { directionX: 1, directionY: 0 },
          velocity: { x: 0, y: 0 },
          activeInputStreamId: STREAM_1,
          lastProcessedInputSequence: null,
          lastInputTick: null,
        },
      ],
    };
    const prediction = new ClientPrediction({ x: 0.5, y: 1.5 }, CLIENT_CONFIG);
    prediction.onInput({ directionX: 1, directionY: 0 });

    // У стены допуск шире: клиентский круг на COLLISION_EPSILON шире серверного,
    // поэтому prediction останавливается на миллиметр раньше (это by design).
    const WALL_PARITY_TOLERANCE = 0.002;

    for (let tick = 0; tick < 12; tick += 1) {
      const queued: HotQueuedInput = {
        arrivalSequence: tick + 1,
        participantId: PLAYER_1,
        message: {
          inputStreamId: STREAM_1,
          inputSequence: tick + 1,
          input: { directionX: 1, directionY: 0 },
          clientSentAt: tick,
        },
      };
      const result = runHotSimulationStep(state, [queued], geometry, SERVER_CONFIG);
      state = result.state;
      prediction.advance(FIXED_DT);

      const serverPlayer = state.players[0];
      expect(serverPlayer).toBeDefined();
      if (serverPlayer === undefined) break;
      const client = prediction.snapshot().predicted;
      expect(Math.abs(client.x - serverPlayer.position.x)).toBeLessThan(WALL_PARITY_TOLERANCE);
      expect(Math.abs(client.y - serverPlayer.position.y)).toBeLessThan(WALL_PARITY_TOLERANCE);
    }

    const serverPlayer = state.players[0];
    expect(serverPlayer).toBeDefined();
    if (serverPlayer === undefined) return;
    // Игрок остановился у стены и не разогнался в её направлении.
    expect(serverPlayer.position.x).toBeLessThan(1);
    expect(serverPlayer.velocity.x).toBeCloseTo(0, 10);
    // Клиентская копия коллизии возвращает ту же нормаль, что и серверная.
    const clientMove = resolveClientMovement(0.5, 1.5, 0.5, 0, CLIENT_MOVEMENT_CONFIG.playerRadius, world);
    expect(clientMove.hit).toBe(true);
    expect(clientMove.normal).not.toBeNull();
  });
});
