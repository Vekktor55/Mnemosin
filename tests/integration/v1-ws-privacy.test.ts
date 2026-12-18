import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  CONTRACTS_VERSION,
  FloorManifestSchema,
  MatchId,
  ParticipantId,
  SessionId,
  V1ClientEnvelopeSchema,
  V1ServerEnvelopeSchema,
  WsClientEnvelopeSchema,
  WsServerEnvelopeSchema,
  type FloorManifest,
  type V1ClientEnvelope,
  type V1ServerEnvelope,
  type WsClientEnvelope,
  type WsServerEnvelope,
} from '@mnemosin/contracts';
import { loadConfig } from '@mnemosin/config';
import { parseWorldPack } from '@mnemosin/core';
import { createLogger } from '@mnemosin/logging';
import {
  buildApp,
  createPrototypeWsGateway,
  floorManifestToSpatialWorldPack,
  loadV1RuntimeConfig,
} from '@mnemosin/server';
import type { FastifyInstance } from 'fastify';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const matchId = MatchId.parse('00000000-0000-4000-8000-000000000401');
const sessionId = SessionId.parse(matchId);
const civilian = ParticipantId.parse('00000000-0000-4000-8000-000000000402');
const carrier = ParticipantId.parse('00000000-0000-4000-8000-000000000403');
const traitor = ParticipantId.parse('00000000-0000-4000-8000-000000000404');

const manifest: FloorManifest = FloorManifestSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json'), 'utf8')),
);
const runtimeConfig = loadV1RuntimeConfig(process.cwd());

/**
 * Тестовая расстановка: игроки стоят у тех якорей, которые проверяются сценарием.
 * Геометрия этажа остаётся greybox-фикстурой, меняются только точки спавна HOT.
 */
const pack = parseWorldPack(
  JSON.stringify({
    ...floorManifestToSpatialWorldPack(manifest),
    spawnPoints: [
      { spawnPointId: 'player-1', position: { x: 2.5, y: 4.5 } },
      { spawnPointId: 'player-2', position: { x: 6.5, y: 3.5 } },
      { spawnPointId: 'player-3', position: { x: 5.5, y: 3.5 } },
    ],
  }),
);

const TOKENS: Readonly<Record<string, ParticipantId>> = {
  'player-one': civilian,
  'player-two': carrier,
  'player-three': traitor,
};

type V1Message<T extends V1ServerEnvelope['type']> = Extract<V1ServerEnvelope, { type: T }>;
type ActiveMessage<T extends WsServerEnvelope['type']> = Extract<WsServerEnvelope, { type: T }>;

/** WS-клиент, который хранит сырые кадры активного и v1-каналов. */
class V1TestClient {
  readonly rawFrames: string[] = [];
  private readonly v1Messages: V1ServerEnvelope[] = [];
  private readonly activeMessages: WsServerEnvelope[] = [];
  private readonly waiters = new Set<() => void>();
  private protocolError: unknown = null;
  private readonly closed: Promise<number>;

  private constructor(readonly socket: WebSocket) {
    socket.on('message', (raw) => {
      const text = raw.toString();
      this.rawFrames.push(text);
      try {
        const json: unknown = JSON.parse(text);
        const v1 = V1ServerEnvelopeSchema.safeParse(json);
        if (v1.success) {
          this.v1Messages.push(v1.data);
        } else {
          const active = WsServerEnvelopeSchema.safeParse(json);
          if (active.success) this.activeMessages.push(active.data);
          else this.protocolError = new Error(`Неизвестный конверт: ${text}`);
        }
      } catch (error) {
        this.protocolError = error;
      }
      this.notify();
    });
    this.closed = new Promise((resolveClose) => socket.once('close', (code) => resolveClose(code)));
  }

  static async connect(url: string, token: string): Promise<V1TestClient> {
    const socket = new WebSocket(url, `mnemosin.v1.${token}`);
    const client = new V1TestClient(socket);
    await new Promise<void>((resolveOpen, rejectOpen) => {
      const timer = setTimeout(() => rejectOpen(new Error('WS open timeout')), 3_000);
      socket.once('open', () => {
        clearTimeout(timer);
        resolveOpen();
      });
      socket.once('error', (error) => {
        clearTimeout(timer);
        rejectOpen(error);
      });
    });
    return client;
  }

  get rawText(): string {
    return this.rawFrames.join('\n');
  }

  sendActive<T extends WsClientEnvelope['type']>(
    type: T,
    payload: Extract<WsClientEnvelope, { type: T }>['payload'],
  ): void {
    const message = WsClientEnvelopeSchema.parse({
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: randomUUID(),
      type,
      payload,
    });
    this.socket.send(JSON.stringify(message));
  }

  sendV1<T extends V1ClientEnvelope['type']>(
    type: T,
    payload: Extract<V1ClientEnvelope, { type: T }>['payload'],
  ): void {
    const message = V1ClientEnvelopeSchema.parse({
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: randomUUID(),
      type,
      payload,
    });
    this.socket.send(JSON.stringify(message));
  }

  sendRaw(text: string): void {
    this.socket.send(text);
  }

  async waitForActive<T extends WsServerEnvelope['type']>(
    type: T,
    predicate: (message: ActiveMessage<T>) => boolean = () => true,
    timeoutMs = 5_000,
  ): Promise<ActiveMessage<T>> {
    return this.waitFor(
      () =>
        this.activeMessages.find(
          (message): message is ActiveMessage<T> => message.type === type && predicate(message as ActiveMessage<T>),
        ),
      `active:${type}`,
      timeoutMs,
    );
  }

  async waitForV1<T extends V1ServerEnvelope['type']>(
    type: T,
    predicate: (message: V1Message<T>) => boolean = () => true,
    timeoutMs = 5_000,
  ): Promise<V1Message<T>> {
    return this.waitFor(
      () =>
        this.v1Messages.find(
          (message): message is V1Message<T> => message.type === type && predicate(message as V1Message<T>),
        ),
      `v1:${type}`,
      timeoutMs,
    );
  }

  async close(): Promise<void> {
    if (this.socket.readyState === WebSocket.CLOSED) return;
    this.socket.close();
    await Promise.race([
      this.closed,
      new Promise<void>((resolveClose) =>
        setTimeout(() => {
          this.socket.terminate();
          resolveClose();
        }, 500),
      ),
    ]);
  }

  private async waitFor<T>(find: () => T | undefined, label: string, timeoutMs: number): Promise<T> {
    const existing = find();
    if (existing !== undefined) return existing;
    return new Promise<T>((resolveMessage, rejectMessage) => {
      const timer = setTimeout(() => {
        this.waiters.delete(check);
        rejectMessage(new Error(`WS timeout: ${label}`));
      }, timeoutMs);
      const check = (): void => {
        if (this.protocolError !== null) {
          clearTimeout(timer);
          this.waiters.delete(check);
          rejectMessage(this.protocolError);
          return;
        }
        const found = find();
        if (found === undefined) return;
        clearTimeout(timer);
        this.waiters.delete(check);
        resolveMessage(found);
      };
      this.waiters.add(check);
    });
  }

  private notify(): void {
    for (const check of [...this.waiters]) check();
  }
}

/** Объекты, содержащие приватные поля A4: чужие копии таких блоков — утечка. */
const PRIVATE_KEYS = ['role', 'hiddenSlot', 'distortions', 'symptomsActive', 'scanResults'] as const;

function collectPrivateBlocks(value: unknown): Record<string, unknown>[] {
  const found: Record<string, unknown>[] = [];
  const visit = (node: unknown): void => {
    if (Array.isArray(node)) {
      for (const item of node) visit(item);
      return;
    }
    if (typeof node !== 'object' || node === null) return;
    const record = node as Record<string, unknown>;
    if (PRIVATE_KEYS.some((key) => key in record)) found.push(record);
    for (const item of Object.values(record)) visit(item);
  };
  visit(value);
  return found;
}

describe('A5 real WebSocket: персональный v1-канал и приватность', () => {
  let app: FastifyInstance;
  let url: string;
  let clients: V1TestClient[];

  beforeEach(async () => {
    clients = [];
    const config = loadConfig({
      cwd: process.cwd(),
      ignoreDotenv: true,
      version: '0.0.0-test',
      env: {
        NODE_ENV: 'test',
        DATABASE_URL: 'file:./data/v1-ws-integration-not-opened.sqlite',
        JWT_SECRET: 'v1-ws-integration-secret-0123456789abcdef0123456789',
        LOG_LEVEL: 'silent',
      },
    });
    const gateway = createPrototypeWsGateway({
      pack,
      matchId,
      players: [
        { participantId: civilian, spawnPointId: 'player-1' },
        { participantId: carrier, spawnPointId: 'player-2' },
        { participantId: traitor, spawnPointId: 'player-3' },
      ],
      serverVersion: config.version,
      contractsVersion: CONTRACTS_VERSION,
      async authenticate(token) {
        const actorId = TOKENS[token];
        if (actorId === undefined) return { ok: false, code: 'AUTH_INVALID' };
        return {
          ok: true,
          actor: {
            actorId,
            actorType: 'player',
            matchId,
            sessionId,
            projectionKind: 'player',
            permissions: ['scene:input', 'scene:resync'],
          },
        };
      },
      v1: {
        manifests: [manifest],
        config: runtimeConfig,
        roles: ['civilian', 'carrier', 'traitor'],
      },
    });
    app = await buildApp({
      config,
      logger: createLogger({ config, name: 'v1-ws-integration' }),
      cwd: process.cwd(),
      wsGateway: gateway,
    });
    url = `${(await app.listen({ host: '127.0.0.1', port: 0 })).replace('http:', 'ws:')}/ws`;
  });

  afterEach(async () => {
    for (const client of clients) await client.close();
    await app.close();
  });

  async function connect(token: string): Promise<V1TestClient> {
    const client = await V1TestClient.connect(url, token);
    clients.push(client);
    await client.waitForActive('connection:welcome');
    client.sendActive('connection:client-ready', {});
    await client.waitForActive('connection:ready');
    return client;
  }

  it('доставляет каждому клиенту собственный персональный пакет v1', async () => {
    const civilianClient = await connect('player-one');
    const carrierClient = await connect('player-two');
    const traitorClient = await connect('player-three');

    const civilianState = await civilianClient.waitForV1('match:v1:state');
    const carrierState = await carrierClient.waitForV1('match:v1:state');
    const traitorState = await traitorClient.waitForV1('match:v1:state');

    expect(civilianState.payload.playerView?.participantId).toBe(civilian);
    expect(carrierState.payload.playerView?.participantId).toBe(carrier);
    expect(traitorState.payload.playerView?.participantId).toBe(traitor);
    expect(civilianState.payload.observerView).toBeNull();
    expect(civilianState.payload.publicView.participants).toHaveLength(3);
  });

  it('не раскрывает в сокете Мирного чужие роли, скрытые слоты и искажения Носителя', async () => {
    const civilianClient = await connect('player-one');
    const carrierClient = await connect('player-two');
    const traitorClient = await connect('player-three');

    // Носитель читает терминал: сводка приходит, но сырые флаги искажений не утекают в playerView.
    carrierClient.sendV1('scene:terminal:read', { zoneId: 'zone-lab' });
    const carrierSummary = await carrierClient.waitForV1('scene:terminal:summary');
    const carrierWithFlag = await carrierClient.waitForV1('match:v1:state');
    expect(carrierSummary.payload.zoneId).toBe('zone-lab');
    expect(JSON.stringify(carrierWithFlag.payload.playerView)).not.toMatch(
      /distortions|terminal_data_shift|actualAction/,
    );

    // Предатель знает свою роль — значит проверка на утечку роли не vacuous.
    const traitorState = await traitorClient.waitForV1(
      'match:v1:state',
      (message) => message.payload.playerView?.roleKnown === true,
    );
    expect(traitorState.payload.playerView?.role).toBe('traitor');

    // v1-состояние публикуется только по реальным изменениям (без шторма на тиках),
    // поэтому провоцируем изменение у Мирного и дожидаемся его свежего кадра.
    civilianClient.sendV1('scene:hold:start', {
      anchorId: 'anchor-task-read',
      holdKind: 'generic_task',
      clientSentAtMs: Date.now(),
    });
    await civilianClient.waitForV1(
      'match:v1:state',
      (message) => message.payload.serverNowMs > carrierWithFlag.payload.serverNowMs,
    );

    const civilianRaw = civilianClient.rawText;
    expect(civilianRaw).not.toContain('"role":"traitor"');
    expect(civilianRaw).not.toContain('"role":"carrier"');
    expect(civilianRaw).not.toContain('terminal_data_shift');
    expect(civilianRaw).not.toContain('action_label_substitution');

    // В каждом v1-кадре Мирного приватный блок ровно один — собственный.
    for (const frame of civilianClient.rawFrames) {
      const json: unknown = JSON.parse(frame);
      if (typeof json !== 'object' || json === null) continue;
      const type = (json as Record<string, unknown>).type;
      if (type !== 'match:v1:state') continue;
      const privateBlocks = collectPrivateBlocks(json);
      expect(privateBlocks).toHaveLength(1);
      expect(privateBlocks[0]?.participantId).toBe(civilian);
    }
  });

  it('проводит сквозное удержание по WS: старт, прогресс, отмена и обновление состояния', async () => {
    const civilianClient = await connect('player-one');

    civilianClient.sendV1('scene:hold:start', {
      anchorId: 'anchor-task-read',
      holdKind: 'generic_task',
      clientSentAtMs: Date.now(),
    });
    const holdState = await civilianClient.waitForV1('scene:hold:state');
    expect(holdState.payload.accepted).toBe(true);
    expect(holdState.payload.anchorId).toBe('anchor-task-read');

    const progressed = await civilianClient.waitForV1(
      'match:v1:state',
      (message) => (message.payload.playerView?.hold?.progress01 ?? 0) > 0,
    );
    expect(progressed.payload.playerView?.hold?.anchorId).toBe('anchor-task-read');

    civilianClient.sendV1('scene:hold:cancel', { anchorId: 'anchor-task-read', reason: 'released' });
    const holdResult = await civilianClient.waitForV1('scene:hold:result');
    expect(holdResult.payload.outcome).toBe('cancelled');

    const cancelled = await civilianClient.waitForV1(
      'match:v1:state',
      (message) =>
        message.payload.playerView?.hold === null &&
        message.payload.publicView.holds.every((hold) => hold.participantId !== civilian),
    );
    expect(cancelled.payload.playerView?.hold).toBeNull();
  });

  it('отклоняет невалидную v1-команду структурированной ошибкой, не роняя сервер', async () => {
    const civilianClient = await connect('player-one');

    civilianClient.sendRaw(
      JSON.stringify({
        protocolVersion: 'v1',
        schemaVersion: 1,
        messageId: randomUUID(),
        type: 'scene:hold:start',
        payload: { anchorId: 42, holdKind: 'generic_task', clientSentAtMs: Date.now() },
      }),
    );
    const error = await civilianClient.waitForV1('match:v1:error');
    expect(error.payload.code).toBe('PROTOCOL_INVALID_MESSAGE');
    expect(error.payload.retryable).toBe(false);

    // Сервер продолжает принимать корректные команды.
    civilianClient.sendV1('scene:hold:start', {
      anchorId: 'anchor-task-read',
      holdKind: 'generic_task',
      clientSentAtMs: Date.now(),
    });
    const holdState = await civilianClient.waitForV1('scene:hold:state');
    expect(holdState.payload.accepted).toBe(true);
  });

  it('ограничивает частоту v1-команд (rate limit) и возвращает RATE_LIMITED', async () => {
    const civilianClient = await connect('player-one');

    // Шлём пачку v1-команд, превышающую лимит inputRatePerSecond (30/s по умолчанию).
    for (let i = 0; i < 100; i += 1) {
      civilianClient.sendV1('scene:terminal:read', { zoneId: 'zone-lab' });
    }
    const rateLimited = await civilianClient.waitForV1(
      'match:v1:error',
      (message) => message.payload.code === 'RATE_LIMITED',
    );
    expect(rateLimited.payload.code).toBe('RATE_LIMITED');
    expect(rateLimited.payload.retryable).toBe(true);
  });
});
