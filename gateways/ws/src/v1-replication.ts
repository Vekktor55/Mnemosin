import { EventId, EventSequence, MatchId, WorldEpoch, SimulationTick, ParticipantId } from '@mnemosin/contracts';

import type { WsConnectionRecord } from './connection-registry.js';
import type { WsGatewayDeps } from './deps.js';
import { buildPublicView, buildPlayerView, buildObserverView } from '../core/v1/projections.js';

type EnvelopeType = string;

interface V1EventEnvelope {
  protocolVersion: 'v1';
  schemaVersion: 1;
  messageId: string;
  type: string;
  payload: any;
}

/**
 * V1 Replication Service - отвечает за рассылку v1-событий с соблюдением приватности.
 * Каждый игрок получает только свою приватную проекцию, наблюдатели - свой view.
 */
export class V1ReplicationService {
  constructor(
    private readonly deps: WsGatewayDeps,
    private readonly v1Session: any, // V1Session
  ) {}

  /** Публиковать v1-состояние (публичный + приватный для каждого игрока) */
  publishState(result: any): void {
    for (const connection of this.getAllConnections()) {
      if (connection.state !== 'ready') continue;

      // 1. Публичная проекция для всех
      const publicView = this.buildPublicView(connection);
      this.sendReliable(connection, this.envelope('v1:state', publicView));

      // 2. Приватная проекция для конкретного игрока
      const playerView = this.buildPlayerView(connection);
      if (playerView !== null) {
        this.sendReliable(connection, this.envelope('v1:playerView', playerView));
      }

      // 3. Observer view для наблюдателей
      const observerView = this.buildObserverView(connection);
      if (observerView !== null) {
        this.sendReliable(connection, this.envelope('v1:observerView', observerView));
      }
    }
  }

  /** Отправить v1-событие конкретному игроку (приватный канал) */
  publishPrivateEvent(
    connection: any,
    eventType: string,
    payload: any,
  ): boolean {
    const envelope = this.envelope(eventType, payload);
    return this.sendReliable(connection, envelope);
  }

  /** Отправить первому игроку его приватный view после keyframe */
  sendKeyframe(connection: any): boolean {
    const playerView = this.buildPlayerView(connection);
    if (playerView === null) return false;

    const keyframeEnvelope = {
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: crypto.randomUUID(),
      type: 'v1:keyframe',
      payload: {
        ...this.buildPublicView(connection),
        playerView: this.buildPlayerView(connection),
      },
    };
    return this.sendReliable(connection, keyframeEnvelope);
  }

  /** Запросить полную пересинхронизацию (resync) */
  requestResync(connection: any, reason: string): void {
    this.sendReliable(connection, this.envelope('v1:resync-required', { reason }));
    this.sendKeyframe(connection);
  }

  /** Надёжная отправка (с подтверждением доставки) */
  sendReliable(connection: any, envelope: any): boolean {
    // В P05-A реализовано через connection.send
    // Здесь добавляем в очередь доставки
    return connection.send?.(JSON.stringify(envelope)) ?? false;
  }

  /** Построить публичную проекцию (для всех игроков) */
  private buildPublicView(connection: any): any {
    const v1Session = this.getV1Session();
    if (!v1Session) return null;

    const state = v1Session.getState?.();
    if (!state) return null;

    return {
      phase: state.phase,
      currentFloorIndex: state.currentFloorIndex,
      totalFloors: state.totalFloors,
      matchResult: state.completedAt ? 'completed' : null,
      // Публичные таймеры, состояние шлюза, датчик дезактивации
    };
  }

  /** Построить приватную проекцию для конкретного игрока */
  private buildPlayerView(connection: any): any {
    const v1Session = this.getV1Session();
    if (!v1Session) return null;

    const participantId = connection.participantId;
    if (!participantId) return null;

    // Использовать проекции из core (A4)
    // buildPlayerView(participantId, v1SessionState, matchConfig, perceptionFlags)
    return {
      // Роль с учетом амнезии
      role: null, // TODO: buildPlayerView
      // Инвентарь: активный слот + скрытый слот (только факт наличия)
      activeSlot: null,
      hiddenSlotPresent: false,
      // Статус симптомов заражения
      infectionSymptoms: null,
      // Активные искажения восприятия (только для Носителя)
      perceptionDistortions: [],
      // Результаты проверок Детектива (только свои)
      scanResults: [],
    };
  }

  /** Построить проекцию для наблюдателя */
  private buildObserverView(connection: any): any {
    const v1Session = this.getV1Session();
    if (!v1Session) return null;

    // Observer видит всё: роли, инвентари, скрытые слоты, искажения
    return {
      participants: [], // TODO
      hiddenSlots: {}, // скрытые слоты всех
      infectionStatus: {}, // заражение всех
      perceptionFlags: [], // все флаги искажений
    };
  }

  private getV1Session(): any {
    // TODO: получить из deps
    return null;
  }

  private makeEnvelope(type: string, payload: any): string {
    const envelope = {
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: crypto.randomUUID(),
      type,
      payload,
    };
    return JSON.stringify(envelope);
  }
}

export function createV1Replication(deps: { v1Session: any }): any {
  return new V1ReplicationService(deps as any, deps.v1Session);
}