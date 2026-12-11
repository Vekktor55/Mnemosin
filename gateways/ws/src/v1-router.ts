import type { WsClientEnvelope, WsServerEnvelope, WsErrorCode } from '@mnemosin/contracts';
import { V1ClientEnvelopeSchema, V1ServerEnvelopeSchema } from '@mnemosin/contracts';

import type { WsConnectionRecord } from './connection-registry.js';
import type { WsGatewayDeps, WsHotRuntimePort, WsV1SessionPort } from './deps.js';

type V1ClientMessageType = 'scene:hold:start' | 'scene:hold:cancel' | 'scene:item:pickup' | 'scene:item:transfer' | 'scene:item:insert' | 'scene:scan:start' | 'scene:terminal:read' | 'match:airlock:ready' | 'match:airlock:vote' | 'match:postgame:guess';
type V1ServerMessageType = 'scene:hold:state' | 'scene:hold:result' | 'scene:item:ack' | 'scene:item:state' | 'scene:scan:state' | 'scene:scan:result' | 'scene:perception:distort' | 'scene:terminal:summary' | 'match:airlock:state' | 'match:airlock:result' | 'match:postgame:guess:ack' | 'match:postgame:reveal' | 'v1:state' | 'v1:playerView' | 'v1:observerView';

type V1ClientPayloadMap = {
  'scene:hold:start': any;
  'scene:hold:cancel': any;
  'scene:item:pickup': any;
  'scene:item:transfer': any;
  'scene:item:insert': any;
  'scene:scan:start': any;
  'scene:terminal:read': any;
  'match:airlock:ready': any;
  'match:airlock:vote': any;
  'match:postgame:guess': any;
};

type V1ServerPayloadMap = {
  'scene:hold:state': any;
  'scene:hold:result': any;
  'scene:item:ack': any;
  'scene:item:state': any;
  'scene:scan:state': any;
  'scene:scan:result': any;
  'scene:perception:distort': any;
  'scene:terminal:summary': any;
  'match:airlock:state': any;
  'match:airlock:result': any;
  'match:postgame:guess:ack': any;
  'match:postgame:reveal': any;
  'v1:state': any;
  'v1:playerView': any;
  'v1:observerView': any;
};

type V1ClientEnvelope = {
  protocolVersion: 'v1';
  schemaVersion: 1;
  messageId: string;
  type: V1ClientMessageType;
  payload: any;
};

type V1ServerEnvelope = {
  protocolVersion: 'v1';
  schemaVersion: 1;
  messageId: string;
  type: V1ServerMessageType;
  payload: any;
};

export interface V1RouterDeps {
  readonly v1Session: any; // V1Session
  readonly replication: any; // V1ReplicationService
  readonly now: () => number;
  readonly inputRatePerSecond: number;
  readonly rng: () => number;
}

/**
 * V1 Router - маршрутизатор v1-сообщений в WS gateway.
 * Обрабатывает клиентские v1-команды и маршрутизирует серверные v1-события.
 */
export class V1Router {
  private readonly deps: V1RouterDeps;
  private readonly inputRateWindow = new Map<string, { count: number; windowStart: number }>();

  constructor(deps: V1RouterDeps) {
    this.deps = deps;
  }

  /** Обработать входящее v1-сообщение от клиента */
  async routeV1Message(record: any, envelope: any): Promise<void> {
    const { type, payload } = envelope;

    // Валидация типа сообщения
    const clientTypes: string[] = [
      'scene:hold:start',
      'scene:hold:cancel',
      'scene:item:pickup',
      'scene:item:transfer',
      'scene:item:insert',
      'scene:scan:start',
      'scene:terminal:read',
      'match:airlock:ready',
      'match:airlock:vote',
      'match:postgame:guess',
    ];

    if (!['scene:hold:start', 'scene:hold:cancel', 'scene:item:pickup', 'scene:item:transfer', 'scene:item:insert', 'scene:scan:start', 'scene:terminal:read', 'match:airlock:ready', 'match:airlock:vote', 'match:postgame:guess'].includes(envelope.type)) {
      this.sendError(record, 'PROTOCOL_INVALID_MESSAGE', 'v1.unknown_command', false);
      return;
    }

    // Проверка rate limit
    const now = this.deps.now();
    const rateInfo = this.inputRateWindow.get(record.participantId) || { count: 0, windowStart: Date.now() };
    if (now - rateInfo.windowStart >= 1000) {
      rateInfo.count = 0;
      rateInfo.windowStart = now;
    }
    rateInfo.count += 1;
    this.inputRateWindow.set(record.participantId, rateInfo);

    if (rateInfo.count > this.deps.inputRatePerSecond) {
      this.sendError(record, 'RATE_LIMITED', 'input.rate_limited', true);
      return;
    }

    // Делегировать обработку v1-сессии
    try {
      await this.deps.v1Session.handleCommand({ type: envelope.type, payload }, envelope.participantId);
    } catch (error) {
      this.sendError(record, 'INTERNAL_ERROR', 'v1.command_failed', false);
    }
  }

  /** Отправить v1-ошибку клиенту */
  private sendError(record: any, code: string, messageKey: string, retryable: boolean): void {
    const envelope = {
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: crypto.randomUUID(),
      type: 'connection:error',
      payload: {
        code,
        messageKey,
        retryable,
      },
    });
    record.send(JSON.stringify(envelope));
  }

  /** Рассылка v1-события конкретному игроку (приватная проекция) */
  sendToPlayer(participantId: string, type: string, payload: any): void {
    // Implementation will use connection registry
  }

  /** Рассылка публичного состояния всем игрокам */
  broadcastState(): void {
    // Implementation
  }

  /** Отправить v1-обёртку */
  private makeEnvelope<T extends string>(type: T, payload: any): string {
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

export function createV1Router(deps: V1RouterDeps): V1Router {
  return new V1Router(deps);
}