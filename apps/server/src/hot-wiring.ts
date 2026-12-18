import {
  MatchId,
  ProjectionRevision,
  WorldEpoch,
  WorldPositionSchema,
  type GameState,
  type SpatialWorldPack,
} from '@mnemosin/contracts';
import type { LimitsConfig } from '@mnemosin/config';
import { FIXED_DT_MS, HotRuntime, HotTickScheduler, type HotRuntimeConfig, type HotTickResult } from '@mnemosin/core';
import {
  realtimeNetworkConfig,
  type RealtimeNetworkConfig,
  type WsGatewayDeps,
  type WsHotMatchPort,
  type WsHotTickResult,
  type WsColdSceneSnapshot,
  type WsStaticScene,
} from '@mnemosin/gateway-ws';
import { V1Session, type V1SessionOptions } from './v1-session.js';
import { loadMovementConfig, type MovementConfig } from './movement-config.js';
import { resolveProjectRoot } from './project-root.js';

/**
 * PROTOTYPE-ONLY: P04 movement tuning; не клиентский сетевой контракт и не баланс.
 *
 * Числа приходят из внешнего конфига `assets/data/movement.json`: разгон и
 * торможение — часть инерции движения, а не «зашитые» в формулу константы.
 */
export function prototypeHotRuntimeConfig(movement: MovementConfig): HotRuntimeConfig {
  return Object.freeze({
    movementSpeedCellsPerSecond: movement.speedCellsPerSecond,
    accelerationSeconds: movement.accelerationSeconds,
    decelerationSeconds: movement.decelerationSeconds,
    entityRadius: movement.playerRadius,
    collisionEpsilon: 1e-9,
    inputLeaseTicks: 100,
  });
}

export interface PrototypeHotPlayer {
  readonly participantId: Parameters<HotRuntime['activateInputStream']>[0];
  /**
   * Идентификатор точки спавна в World Pack. Для P03-фикстуры — `player-1`/
   * `player-2`, для этажа из контента — идентификаторы спавнов манифеста
   * (например `spawn_1`/`spawn_2`).
   */
  readonly spawnPointId: string;
}

export class PrototypeHotMatch implements WsHotMatchPort {
  readonly runtime: HotRuntime;
  readonly scheduler: HotTickScheduler;
  readonly matchId: MatchId;
  readonly worldEpoch: WorldEpoch;
  private listener: (result: WsHotTickResult) => void = () => undefined;

  constructor(
    pack: SpatialWorldPack,
    players: readonly PrototypeHotPlayer[],
    options?: {
      /**
       * PROTOTYPE-ONLY: идентификатор матча. В P06-прототипе одна сессия = один match,
       * поэтому wiring передаёт UUID сессии явно. `matchId` и `sessionId` — разные
       * идентификаторы: match определяет HOT-контекст, session — COLD-состояние.
       */
      readonly matchId?: MatchId;
      readonly worldEpoch?: WorldEpoch;
      /** Настройки движения; по умолчанию — `assets/data/movement.json`. */
      readonly movement?: MovementConfig;
    },
    onDiagnostics?: (result: HotTickResult) => void,
  ) {
    const monotonicNow = () => performance.now();
    const matchId = options?.matchId ?? MatchId.parse(pack.manifest.floorId);
    const worldEpoch = options?.worldEpoch ?? WorldEpoch.parse(1);
    const movement = options?.movement ?? loadMovementConfig(resolveProjectRoot());
    this.matchId = matchId;
    this.worldEpoch = worldEpoch;
    this.runtime = new HotRuntime({
      pack,
      players,
      config: prototypeHotRuntimeConfig(movement),
      now: monotonicNow,
      matchId,
      worldEpoch,
    });
    this.scheduler = new HotTickScheduler({
      now: monotonicNow,
      timers: {
        setInterval: (callback, intervalMs) => {
          const timer = setInterval(callback, intervalMs);
          timer.unref();
          return timer;
        },
        clearInterval: (handle) => clearInterval(handle as ReturnType<typeof setInterval>),
      },
      tick: () => {
        const tickStartedAt = monotonicNow();
        const result = this.runtime.tick();
        this.listener(result);
        const fullDurationMs = Math.max(0, monotonicNow() - tickStartedAt);
        const fullResult: HotTickResult = {
          ...result,
          diagnostics: {
            ...result.diagnostics,
            durationMs: fullDurationMs,
            overrun: fullDurationMs > FIXED_DT_MS,
          },
        };
        onDiagnostics?.(fullResult);
        return fullResult;
      },
    });
  }

  setTickListener(listener: (result: WsHotTickResult) => void): void {
    this.listener = listener;
  }
}

const staticSceneCache = new WeakMap<SpatialWorldPack, WsStaticScene>();

export function prototypeStaticScene(pack: SpatialWorldPack): WsStaticScene {
  const cached = staticSceneCache.get(pack);
  if (cached !== undefined) return cached;
  const portalByStateObjectId = new Map(pack.portals.map((portal) => [portal.stateObjectId, portal]));
  const scene: WsStaticScene = {
    worldPackVersion: pack.manifest.contentVersion,
    worldEpoch: WorldEpoch.parse(1),
    projectionRevision: ProjectionRevision.parse(1),
    environment: {
      worldId: pack.manifest.worldId,
      floorId: pack.manifest.floorId,
      worldSpaceId: pack.manifest.worldSpaceId,
    },
    objects: pack.objects.map((object) => {
      const portal = portalByStateObjectId.get(object.objectId);
      return {
        objectId: object.objectId,
        position: WorldPositionSchema.parse(object.position),
        ...(portal?.initialState !== undefined ? { portalState: portal.initialState } : {}),
      };
    }),
  };
  staticSceneCache.set(pack, scene);
  return scene;
}

/** P06 reconnect read-model: committed COLD object facts + revision, без чтения БД в HOT tick. */
export function prototypeColdScene(pack: SpatialWorldPack, state: GameState | null): WsColdSceneSnapshot {
  return {
    projectionRevision: ProjectionRevision.parse((state?.version ?? 0) + 1),
    objects: prototypeStaticScene(pack).objects.map((object) => {
      const cold = state?.objectStates[object.objectId];
      return cold === undefined ? object : { ...object, taken: cold.taken };
    }),
  };
}

/** Единственный mapping application config → WS prototype limits. */
export function prototypeRealtimeLimits(
  limits: Pick<
    LimitsConfig,
    'wsAuthTimeoutMs' | 'wsMaxConnectionsPerIp' | 'wsMaxPayloadBytes' | 'wsRatePerConnection' | 'heartbeat'
  >,
): Partial<RealtimeNetworkConfig> {
  return {
    wsAuthTimeoutMs: limits.wsAuthTimeoutMs,
    wsMaxConnectionsPerIp: limits.wsMaxConnectionsPerIp,
    wsMaxPayloadBytes: limits.wsMaxPayloadBytes,
    inputRatePerSecond: limits.wsRatePerConnection.DEFAULT,
    heartbeat: limits.heartbeat,
  };
}

export interface PrototypeWsOptions extends Omit<WsGatewayDeps, 'hot' | 'scene' | 'limits' | 'v1'> {
  readonly pack: SpatialWorldPack;
  readonly players: readonly PrototypeHotPlayer[];
  readonly limits?: Partial<RealtimeNetworkConfig>;
  /**
   * PROTOTYPE-ONLY: идентификатор матча для HOT-контекста и WS-сцены.
   * Если не задан — берётся floorId World Pack. `matchId` (матч) и `sessionId`
   * (COLD-сессия) — разные идентификаторы и не подменяют друг друга.
   */
  readonly matchId?: MatchId;
  readonly worldEpoch?: WorldEpoch;
  /** Настройки движения; по умолчанию — `assets/data/movement.json`. */
  readonly movement?: MovementConfig;
  /** Отдельный A5-порт; отсутствие опции сохраняет прежний P04–P06 gateway. */
  readonly v1?: Omit<V1SessionOptions, 'matchId' | 'players'>;
}

export function createPrototypeWsGateway(
  options: PrototypeWsOptions,
): WsGatewayDeps & { readonly hot: PrototypeHotMatch } {
  const hot = new PrototypeHotMatch(options.pack, options.players, {
    ...(options.matchId !== undefined ? { matchId: options.matchId } : {}),
    ...(options.worldEpoch !== undefined ? { worldEpoch: options.worldEpoch } : {}),
    ...(options.movement !== undefined ? { movement: options.movement } : {}),
  });
  const { v1: v1Options, ...gatewayOptions } = options;
  const v1 =
    v1Options === undefined
      ? undefined
      : new V1Session({
          ...v1Options,
          matchId: hot.matchId,
          players: options.players.map((player) => {
            const hotPlayer = hot.runtime
              .getState()
              .players.find((candidate) => candidate.participantId === player.participantId);
            if (hotPlayer === undefined) throw new Error(`Missing HOT spawn for ${player.participantId}`);
            return {
              participantId: player.participantId,
              position: { x: hotPlayer.position.x, y: hotPlayer.position.y },
            };
          }),
        });
  return {
    ...gatewayOptions,
    hot,
    ...(v1 === undefined ? {} : { v1 }),
    scene: prototypeStaticScene(options.pack),
    limits: realtimeNetworkConfig(options.limits),
  };
}
