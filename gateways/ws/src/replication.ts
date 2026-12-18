import {
  type HotGameplayEventEnvelope,
  type InputSequence,
  type MessageId,
  type ObjectId,
  type ObserverSceneEntity,
  type ParticipantId,
  type PlayerSceneEntity,
  type SceneDeltaPayload,
  type SceneEnvironment,
  type SceneKeyframePayload,
  type SceneObject,
  type SceneProjection,
  type SceneSequence,
  type SnapshotId,
  type WsServerEnvelope,
} from '@mnemosin/contracts';

import type { ConnectionRegistry, WsConnectionRecord } from './connection-registry.js';
import type { WsGatewayDeps, WsHotPlayerState, WsHotSimulationState, WsHotTickResult } from './deps.js';
import { buildProjection, ownActorState } from './projections.js';

type EnvelopeType = WsServerEnvelope['type'];
type PayloadOf<T extends EnvelopeType> = Extract<WsServerEnvelope, { type: T }>['payload'];

/**
 * Интервал редкого keepalive-кадра `scene:delta` (в тиках 20 Гц), когда сцена
 * не менялась: 10 тиков = 500 мс (2 Гц вместо 20 Гц — снижение холостого трафика в 10×
 * при сохранении синхронизации часов клиента и коалесинга).
 */
export const DELTA_KEEPALIVE_TICKS = 10;

interface TickPublishCache {
  readonly state: WsHotSimulationState;
  readonly serverTimeMs: number;
  readonly playersByParticipant: ReadonlyMap<ParticipantId, WsHotPlayerState>;
  readonly defaultProjections: Map<'player' | 'observer', SceneProjection>;
}

export class SceneReplicationService {
  constructor(
    private readonly deps: WsGatewayDeps,
    private readonly registry: ConnectionRegistry,
  ) {}

  readonly envelope = <T extends EnvelopeType>(
    type: T,
    payload: PayloadOf<T>,
  ): Extract<WsServerEnvelope, { type: T }> =>
    ({
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: (this.deps.newId?.() ?? crypto.randomUUID()) as MessageId,
      type,
      payload,
    }) as Extract<WsServerEnvelope, { type: T }>;

  publish(result: WsHotTickResult): void {
    for (const acknowledgement of result.acknowledgements) {
      const recipient = this.registry.byInputStream(acknowledgement.inputStreamId);
      if (recipient !== undefined) {
        this.sendReliable(recipient, this.envelope('scene:input-ack', acknowledgement));
      }
    }
    const connections = this.registry.all();
    if (connections.length === 0) return;

    const state = this.deps.hot.runtime.getState();
    const playersByParticipant = new Map<ParticipantId, WsHotPlayerState>();
    for (const player of state.players) {
      playersByParticipant.set(player.participantId, player);
    }
    const tickCache: TickPublishCache = {
      state,
      serverTimeMs: this.serverTimeMs(),
      playersByParticipant,
      defaultProjections: new Map(),
    };

    for (const connection of connections) {
      if (connection.state === 'ready') this.publishDelta(connection, tickCache);
    }
    for (const connection of connections) connection.delivery.flush();
  }

  /**
   * Reliable durable gameplay event; bypasses delta coalescing entirely.
   *
   * Граница публикации — место, где известна привязка match↔connection, поэтому
   * match-контекст события проверяется здесь (D300). COLD-процессор применяет
   * событие к явно переданной сессии и не сравнивает matchId с sessionId:
   * это разные идентификаторы.
   */
  publishDurableEvent(connection: WsConnectionRecord, event: HotGameplayEventEnvelope): boolean {
    if (event.matchId !== connection.context.matchId) {
      this.deps.logger?.warn(
        {
          event: 'durable_event_match_mismatch',
          eventId: event.eventId,
          eventMatchId: event.matchId,
          connectionMatchId: connection.context.matchId,
        },
        'durable event rejected: match context differs from connection',
      );
      return false;
    }
    return this.sendReliable(connection, this.envelope('scene:durable-event', event));
  }

  async sendKeyframe(connection: WsConnectionRecord): Promise<boolean> {
    const restoreReady = connection.state === 'ready';
    if (restoreReady) connection.state = 'syncing'; // не запускать resync повторно каждый HOT tick
    // COLD read разрешён только на lifecycle/reconnect границе, не в HOT tick.
    const cold = await this.deps.loadColdScene?.(connection.context.matchId);
    if (connection.state === 'closing' || connection.state === 'closed') return false;
    if (cold !== undefined) {
      connection.coldObjects = cold.objects;
      connection.projectionRevision = cold.projectionRevision;
    }
    const state = this.deps.hot.runtime.getState();
    const projection = this.currentProjection(connection, state);
    connection.delivery.discardDeltasForKeyframe();
    const player = state.players.find((candidate) => candidate.participantId === connection.context.actorId);
    const sequence = this.allocateSequence(connection);
    const payload: SceneKeyframePayload = {
      matchId: connection.context.matchId,
      worldEpoch: this.deps.scene.worldEpoch,
      snapshotId: (this.deps.newId?.() ?? crypto.randomUUID()) as SnapshotId,
      sceneSequence: sequence,
      simulationTick: state.simulationTick,
      serverTimeMs: this.serverTimeMs(),
      projectionRevision: connection.projectionRevision ?? this.deps.scene.projectionRevision,
      worldPackVersion: this.deps.scene.worldPackVersion,
      projection,
      ...(connection.context.actorType === 'player'
        ? { ownActorState: ownActorState(state, connection.context.actorId) }
        : {}),
      ...(player?.lastProcessedInputSequence !== null && player?.lastProcessedInputSequence !== undefined
        ? { lastProcessedInputSequence: player.lastProcessedInputSequence as InputSequence }
        : {}),
      ...(connection.context.actorType === 'player' ? { inputStreamId: connection.inputStreamId } : {}),
    };
    if (!this.sendReliable(connection, this.envelope('scene:keyframe', payload))) return false;
    connection.lastProjection = projection;
    connection.lastGeneratedSceneSequence = sequence;
    connection.ticksSinceLastDelta = 0;
    connection.lastPublishedInputSequence = player?.lastProcessedInputSequence ?? null;
    if (restoreReady) connection.state = 'ready';
    return true;
  }

  async requestResync(connection: WsConnectionRecord): Promise<void> {
    this.sendReliable(
      connection,
      this.envelope('scene:resync-required', {
        reason: 'client_recovery',
        ...(connection.lastGeneratedSceneSequence > 0
          ? { lastValidSceneSequence: connection.lastGeneratedSceneSequence }
          : {}),
      }),
    );
    await this.sendKeyframe(connection);
  }

  private publishDelta(connection: WsConnectionRecord, tickCache: TickPublishCache): void {
    const projection = this.cachedProjectionFor(connection, tickCache);
    const previous = connection.lastProjection;
    if (previous === null || previous.projectionKind !== projection.projectionKind) {
      void this.requestResync(connection).catch((error: unknown) => this.recoveryFailed(connection, error));
      return;
    }

    const diff = projectionChanges(previous, projection);
    const player = tickCache.playersByParticipant.get(connection.context.actorId);
    const currentInputSeq = player?.lastProcessedInputSequence ?? null;
    const inputSeqChanged = currentInputSeq !== connection.lastPublishedInputSequence;

    connection.ticksSinceLastDelta += 1;
    if (!diff.hasChanges && !inputSeqChanged && connection.ticksSinceLastDelta < DELTA_KEEPALIVE_TICKS) {
      return;
    }

    const sequence = this.allocateSequence(connection);
    const baseSceneSequence = connection.lastGeneratedSceneSequence;
    const ownState =
      connection.context.actorType === 'player' && player !== undefined
        ? {
            participantId: player.participantId,
            position: { x: player.position.x, y: player.position.y },
            velocity: { x: player.velocity.x, y: player.velocity.y },
          }
        : undefined;

    const payload: SceneDeltaPayload = {
      matchId: connection.context.matchId,
      worldEpoch: this.deps.scene.worldEpoch,
      sceneSequence: sequence,
      baseSceneSequence,
      simulationTick: tickCache.state.simulationTick,
      serverTimeMs: tickCache.serverTimeMs,
      projectionRevision: connection.projectionRevision ?? this.deps.scene.projectionRevision,
      projectionKind: projection.projectionKind,
      entityUpserts: diff.entityUpserts,
      entityRemovals: diff.entityRemovals,
      objectUpserts: diff.objectUpserts,
      objectRemovals: diff.objectRemovals,
      ...(diff.environment !== undefined ? { environment: diff.environment } : {}),
      ...(ownState !== undefined ? { ownActorState: ownState } : {}),
      ...(currentInputSeq !== null ? { lastProcessedInputSequence: currentInputSeq as InputSequence } : {}),
      ...(connection.context.actorType === 'player' ? { inputStreamId: connection.inputStreamId } : {}),
    };
    const result = connection.delivery.enqueueDelta(this.envelope('scene:delta', payload));
    if (result === 'resync-required') {
      this.sendReliable(
        connection,
        this.envelope('scene:resync-required', {
          reason: 'projection_reset',
          lastValidSceneSequence: baseSceneSequence,
        }),
      );
      void this.sendKeyframe(connection).catch((error: unknown) => this.recoveryFailed(connection, error));
      return;
    }
    connection.lastProjection = projection;
    connection.lastGeneratedSceneSequence = sequence;
    connection.ticksSinceLastDelta = 0;
    connection.lastPublishedInputSequence = currentInputSeq;
  }

  private cachedProjectionFor(connection: WsConnectionRecord, tickCache: TickPublishCache): SceneProjection {
    if (connection.coldObjects !== null) {
      return this.currentProjection(connection, tickCache.state);
    }
    const kind = connection.context.projectionKind;
    let cached = tickCache.defaultProjections.get(kind);
    if (cached === undefined) {
      cached = buildProjection(kind, tickCache.state, this.deps.scene, this.deps.hiddenFacts);
      tickCache.defaultProjections.set(kind, cached);
    }
    return cached;
  }

  private currentProjection(connection: WsConnectionRecord, state: WsHotSimulationState): SceneProjection {
    return buildProjection(
      connection.context.projectionKind,
      state,
      connection.coldObjects === null ? this.deps.scene : { ...this.deps.scene, objects: connection.coldObjects },
      this.deps.hiddenFacts,
    );
  }

  sendReliable(connection: WsConnectionRecord, envelope: WsServerEnvelope): boolean {
    const sent = connection.delivery.enqueueReliable(envelope);
    if (!sent) {
      connection.state = 'closing';
      connection.socket.close(4429, '{"code":"SERVER_BUSY"}');
    }
    return sent;
  }

  private recoveryFailed(connection: WsConnectionRecord, error: unknown): void {
    this.deps.logger?.error(
      { err: error, connectionId: connection.context.connectionId },
      'cold keyframe recovery failed',
    );
    connection.state = 'closing';
    connection.socket.close(4500, '{"code":"INTERNAL"}');
  }

  private serverTimeMs(): number {
    return Math.max(0, Math.trunc((this.deps.now ?? Date.now)()));
  }

  private allocateSequence(connection: WsConnectionRecord): SceneSequence {
    return (connection.lastGeneratedSceneSequence + 1) as SceneSequence;
  }
}

type AnySceneEntity = PlayerSceneEntity | ObserverSceneEntity;

function entityEquals(a: AnySceneEntity, b: AnySceneEntity): boolean {
  if (
    a.participantId !== b.participantId ||
    a.position.x !== b.position.x ||
    a.position.y !== b.position.y ||
    a.velocity.x !== b.velocity.x ||
    a.velocity.y !== b.velocity.y
  ) {
    return false;
  }
  const aObs = a as Partial<ObserverSceneEntity>;
  const bObs = b as Partial<ObserverSceneEntity>;
  return aObs.hiddenRole === bObs.hiddenRole && aObs.infected === bObs.infected;
}

function sceneObjectEquals(a: SceneObject, b: SceneObject): boolean {
  return (
    a.objectId === b.objectId &&
    a.position.x === b.position.x &&
    a.position.y === b.position.y &&
    a.portalState === b.portalState &&
    a.taken === b.taken
  );
}

function environmentEquals(a: SceneEnvironment, b: SceneEnvironment): boolean {
  return a.worldId === b.worldId && a.floorId === b.floorId && a.worldSpaceId === b.worldSpaceId;
}

export function projectionChanges(previous: SceneProjection, current: SceneProjection) {
  const previousEntities = new Map<ParticipantId, AnySceneEntity>();
  for (const entity of previous.entities) previousEntities.set(entity.participantId, entity);

  const entityUpserts: AnySceneEntity[] = [];
  const currentEntityIds = new Set<ParticipantId>();
  for (const entity of current.entities) {
    currentEntityIds.add(entity.participantId);
    const before = previousEntities.get(entity.participantId);
    if (before === undefined || !entityEquals(before, entity)) {
      entityUpserts.push(entity);
    }
  }
  const entityRemovals: ParticipantId[] = [];
  for (const id of previousEntities.keys()) {
    if (!currentEntityIds.has(id)) entityRemovals.push(id);
  }

  const previousObjects = new Map<ObjectId, SceneObject>();
  for (const object of previous.objects) previousObjects.set(object.objectId, object);

  const objectUpserts: SceneObject[] = [];
  const currentObjectIds = new Set<ObjectId>();
  for (const object of current.objects) {
    currentObjectIds.add(object.objectId);
    const before = previousObjects.get(object.objectId);
    if (before === undefined || !sceneObjectEquals(before, object)) {
      objectUpserts.push(object);
    }
  }
  const objectRemovals: ObjectId[] = [];
  for (const id of previousObjects.keys()) {
    if (!currentObjectIds.has(id)) objectRemovals.push(id);
  }

  const envChanged = !environmentEquals(previous.environment, current.environment);
  const hasChanges =
    entityUpserts.length > 0 ||
    entityRemovals.length > 0 ||
    objectUpserts.length > 0 ||
    objectRemovals.length > 0 ||
    envChanged;

  return {
    hasChanges,
    entityUpserts,
    entityRemovals,
    objectUpserts,
    objectRemovals,
    ...(envChanged ? { environment: { ...current.environment } } : {}),
  };
}
