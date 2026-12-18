import { randomUUID } from 'node:crypto';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';

import {
  AppError,
  MatchId,
  ParticipantId,
  PlayerId,
  SessionId,
  type FloorManifest,
  type SpatialWorldPack,
} from '@mnemosin/contracts';
import type {
  WsAuthenticationResult,
  WsHotMatchPort,
  WsHotRuntimePort,
  WsHotSchedulerPort,
  WsHotTickResult,
  WsV1MatchPort,
} from '@mnemosin/gateway-ws';

import { PrototypeHotMatch } from './hot-wiring.js';
import type { MovementConfig } from './movement-config.js';
import type { V1RuntimeConfig } from './v1-config.js';
import { V1Session } from './v1-session.js';

export const MIN_MATCH_PLAYERS = 2;
export const MAX_MATCH_PLAYERS = 10;

export interface MatchTokenService {
  issueAccess(identity: {
    readonly playerId: PlayerId;
    readonly sessionId: SessionId;
    readonly isGM: boolean;
  }): Promise<string>;
  verify(
    token: string,
    expectedType: 'access' | 'refresh',
  ): Promise<{ readonly sub: string; readonly sid: string; readonly gm: boolean }>;
}

export interface MatchLobbyPlayerInput {
  readonly participantId: ParticipantId;
  readonly displayName: string;
}

export interface MatchLobbySlot {
  readonly participantId: ParticipantId;
  readonly spawnPointId: string;
  displayName: string;
  joined: boolean;
}

export interface ActiveMatchRecord {
  readonly matchId: MatchId;
  readonly sessionId: SessionId;
  readonly maxPlayers: number;
  readonly slots: MatchLobbySlot[];
  readonly slotsByParticipant: Map<ParticipantId, MatchLobbySlot>;
  readonly hot: PrototypeHotMatch;
  readonly v1: V1Session | undefined;
  readonly createdAtMs: number;
}

export interface MatchLobbySummary {
  readonly matchId: MatchId;
  readonly maxPlayers: number;
  readonly joinedCount: number;
  readonly players: ReadonlyArray<{
    readonly participantId: ParticipantId;
    readonly displayName: string;
    readonly joined: boolean;
  }>;
}

export interface ActiveMatchRegistryOptions {
  readonly pack: SpatialWorldPack;
  readonly spawnPointIds: readonly string[];
  readonly manifest: FloorManifest | null;
  readonly v1Config: V1RuntimeConfig;
  readonly movement?: MovementConfig;
  readonly jwt: MatchTokenService;
  readonly onV1Error?: (cause: unknown) => void;
  readonly idGenerator?: () => string;
}

export interface CreateMatchOptions {
  readonly matchId?: MatchId;
  readonly sessionId?: SessionId;
  readonly playerCount?: number;
  readonly players?: readonly MatchLobbyPlayerInput[];
  readonly preJoined?: boolean;
}

export interface JoinMatchResult {
  readonly matchId: MatchId;
  readonly participantId: ParticipantId;
  readonly displayName: string;
  readonly token: string;
}

/**
 * Реестр активного матча на 2–10 игроков с динамическим созданием и пересозданием
 * без перезапуска процесса сервера.
 *
 * Экспортирует стабильные делегирующие порты `hotPort` и `v1Port` для WS-шлюза,
 * поэтому пересоздание матча прозрачно переключает `HotRuntime`/`V1Session`
 * без перерегистрации WebSocket-маршрута.
 */
export class ActiveMatchRegistry {
  private readonly options: ActiveMatchRegistryOptions;
  private readonly idGenerator: () => string;
  private active: ActiveMatchRecord | null = null;
  private tickListener: (result: WsHotTickResult) => void = () => undefined;
  private schedulerRunning = false;

  readonly hotPort: WsHotMatchPort;
  readonly v1Port: WsV1MatchPort | undefined;

  constructor(options: ActiveMatchRegistryOptions) {
    this.options = options;
    this.idGenerator = options.idGenerator ?? randomUUID;

    const runtimeProxy: WsHotRuntimePort = {
      activateInputStream: (participantId, streamId) => {
        this.requireActive().hot.runtime.activateInputStream(participantId, streamId);
      },
      receiveInput: (participantId, message) => this.requireActive().hot.runtime.receiveInput(participantId, message),
      receiveValidatedInput: (participantId, message) =>
        this.requireActive().hot.runtime.receiveValidatedInput(participantId, message),
      getState: () => this.requireActive().hot.runtime.getState(),
    };

    const schedulerProxy: WsHotSchedulerPort = {
      start: () => {
        this.schedulerRunning = true;
        this.active?.hot.scheduler.start();
      },
      stop: () => {
        this.schedulerRunning = false;
        this.active?.hot.scheduler.stop();
      },
      status: () => this.active?.hot.scheduler.status() ?? { started: false, backlogMs: 0 },
    };

    this.hotPort = {
      runtime: runtimeProxy,
      scheduler: schedulerProxy,
      setTickListener: (listener) => {
        this.tickListener = listener;
        this.active?.hot.setTickListener(listener);
      },
    };

    this.v1Port =
      options.manifest === null
        ? undefined
        : {
            attach: (attachment, nowMs) => this.active?.v1?.attach(attachment, nowMs),
            detach: (participantId, connectionId) => this.active?.v1?.detach(participantId, connectionId),
            receive: (participantId, message, nowMs) => this.active?.v1?.receive(participantId, message, nowMs),
            tick: (players, nowMs) => this.active?.v1?.tick(players, nowMs),
            close: () => this.active?.v1?.close(),
          };
  }

  getActiveMatch(): ActiveMatchRecord | null {
    return this.active;
  }

  getMatchSummary(matchId: string): MatchLobbySummary | null {
    if (this.active === null || this.active.matchId !== matchId) return null;
    return this.toSummary(this.active);
  }

  /**
   * Создаёт (или пересоздаёт) активный матч на 2–10 игроков.
   * Предыдущий матч корректно останавливается (scheduler + V1Session) до запуска нового.
   */
  createMatch(input?: CreateMatchOptions): ActiveMatchRecord {
    const requestedCount = input?.players?.length ?? input?.playerCount ?? MIN_MATCH_PLAYERS;
    if (!Number.isInteger(requestedCount) || requestedCount < MIN_MATCH_PLAYERS || requestedCount > MAX_MATCH_PLAYERS) {
      throw new AppError(
        'VALIDATION',
        `Match player count must be between ${MIN_MATCH_PLAYERS} and ${MAX_MATCH_PLAYERS}`,
        {
          playerCount: requestedCount,
        },
      );
    }

    const matchId = input?.matchId ?? MatchId.parse(this.idGenerator());
    const sessionId = input?.sessionId ?? SessionId.parse(matchId);
    const spawnIds = this.options.spawnPointIds.length > 0 ? this.options.spawnPointIds : ['player-1'];

    const slots: MatchLobbySlot[] = [];
    const slotsByParticipant = new Map<ParticipantId, MatchLobbySlot>();
    for (let index = 0; index < requestedCount; index += 1) {
      const provided = input?.players?.[index];
      const participantId = provided?.participantId ?? ParticipantId.parse(this.idGenerator());
      const slot: MatchLobbySlot = {
        participantId,
        spawnPointId: spawnIds[index % spawnIds.length]!,
        displayName: provided?.displayName ?? `Player ${index + 1}`,
        joined: input?.preJoined ?? provided !== undefined,
      };
      slots.push(slot);
      slotsByParticipant.set(participantId, slot);
    }

    // Останавливаем предыдущий матч, чтобы не оставлять висящих таймеров.
    this.stopActive();

    const hot = new PrototypeHotMatch(
      this.options.pack,
      slots.map((slot) => ({ participantId: slot.participantId, spawnPointId: slot.spawnPointId })),
      {
        matchId,
        ...(this.options.movement !== undefined ? { movement: this.options.movement } : {}),
      },
    );
    hot.setTickListener(this.tickListener);

    const v1 =
      this.options.manifest === null
        ? undefined
        : new V1Session({
            matchId,
            manifests: [this.options.manifest],
            config: this.options.v1Config,
            ...(this.options.onV1Error !== undefined ? { onError: this.options.onV1Error } : {}),
            players: slots.map((slot) => {
              const hotPlayer = hot.runtime
                .getState()
                .players.find((candidate) => candidate.participantId === slot.participantId);
              if (hotPlayer === undefined) throw new Error(`Missing HOT spawn for ${slot.participantId}`);
              return {
                participantId: slot.participantId,
                position: { x: hotPlayer.position.x, y: hotPlayer.position.y },
              };
            }),
          });

    const record: ActiveMatchRecord = {
      matchId,
      sessionId,
      maxPlayers: requestedCount,
      slots,
      slotsByParticipant,
      hot,
      v1,
      createdAtMs: Date.now(),
    };
    this.active = record;
    if (this.schedulerRunning) {
      record.hot.scheduler.start();
    }
    return record;
  }

  /** Вход игрока в матч с выдачей стандартного access JWT. */
  async joinMatch(
    matchId: string,
    input?: { readonly displayName?: string; readonly participantId?: ParticipantId },
  ): Promise<JoinMatchResult> {
    if (this.active === null || this.active.matchId !== matchId) {
      throw new AppError('NOT_FOUND', 'Match not found', { matchId });
    }

    let slot: MatchLobbySlot | undefined;
    if (input?.participantId !== undefined) {
      slot = this.active.slotsByParticipant.get(input.participantId);
      if (slot === undefined) {
        throw new AppError('NOT_FOUND', 'Participant slot not found in match', {
          matchId,
          participantId: input.participantId,
        });
      }
    } else {
      slot = this.active.slots.find((candidate) => !candidate.joined);
      if (slot === undefined) {
        throw new AppError('CONFLICT', 'Match is full', {
          matchId,
          maxPlayers: this.active.maxPlayers,
        });
      }
    }

    slot.joined = true;
    if (input?.displayName !== undefined && input.displayName.trim().length > 0) {
      slot.displayName = input.displayName.trim();
    }

    const token = await this.options.jwt.issueAccess({
      playerId: PlayerId.parse(slot.participantId),
      sessionId: this.active.sessionId,
      isGM: false,
    });

    return {
      matchId: this.active.matchId,
      participantId: slot.participantId,
      displayName: slot.displayName,
      token,
    };
  }

  /** Проверка WS JWT-токена против текущего активного матча. */
  async authenticateWsToken(token: string): Promise<WsAuthenticationResult> {
    const active = this.active;
    if (active === null) {
      return { ok: false, code: 'AUTH_FORBIDDEN' };
    }
    try {
      const claims = await this.options.jwt.verify(token, 'access');
      if (claims.gm || claims.sid !== active.sessionId) {
        return { ok: false, code: 'AUTH_FORBIDDEN' };
      }
      const participantId = ParticipantId.safeParse(claims.sub);
      if (!participantId.success || !active.slotsByParticipant.has(participantId.data)) {
        return { ok: false, code: 'AUTH_FORBIDDEN' };
      }
      return {
        ok: true,
        actor: {
          actorId: participantId.data,
          actorType: 'player',
          matchId: active.matchId,
          sessionId: active.sessionId,
          projectionKind: 'player',
          permissions: ['scene:input', 'scene:resync'],
        },
      };
    } catch (cause) {
      return {
        ok: false,
        code: cause instanceof AppError && cause.code === 'AUTH_EXPIRED' ? 'AUTH_EXPIRED' : 'AUTH_INVALID',
      };
    }
  }

  close(): void {
    this.schedulerRunning = false;
    this.stopActive();
  }

  toSummary(record: ActiveMatchRecord): MatchLobbySummary {
    return {
      matchId: record.matchId,
      maxPlayers: record.maxPlayers,
      joinedCount: record.slots.filter((slot) => slot.joined).length,
      players: record.slots.map((slot) => ({
        participantId: slot.participantId,
        displayName: slot.displayName,
        joined: slot.joined,
      })),
    };
  }

  private stopActive(): void {
    if (this.active === null) return;
    this.active.hot.scheduler.stop();
    this.active.v1?.close();
    this.active = null;
  }

  private requireActive(): ActiveMatchRecord {
    if (this.active === null) {
      throw new AppError('CONFLICT', 'No active match initialized');
    }
    return this.active;
  }
}

const CreateMatchBodySchema = z
  .object({
    playerCount: z.number().int().min(MIN_MATCH_PLAYERS).max(MAX_MATCH_PLAYERS).optional(),
    displayName: z.string().trim().min(1).max(60).optional(),
  })
  .strict()
  .optional();

const JoinMatchBodySchema = z
  .object({
    displayName: z.string().trim().min(1).max(60).optional(),
    participantId: ParticipantId.optional(),
  })
  .strict()
  .optional();

/**
 * Минимальное HTTP-лобби поверх `ActiveMatchRegistry`:
 *  - `POST /api/matches` — создать/пересоздать матч (2–10 игроков), опционально сразу выдать JWT создателю;
 *  - `GET /api/matches/:matchId` — публичный состав слотов матча;
 *  - `POST /api/matches/:matchId/join` — занять слот и получить access JWT для `/ws`.
 */
export function registerLobbyRoutes(app: FastifyInstance, registry: ActiveMatchRegistry): void {
  app.post('/api/matches', async (request, reply) => {
    const body = CreateMatchBodySchema.parse(request.body ?? undefined);
    const match = registry.createMatch({
      ...(body?.playerCount !== undefined ? { playerCount: body.playerCount } : {}),
      preJoined: false,
    });
    const hostJoin =
      body?.displayName !== undefined
        ? await registry.joinMatch(match.matchId, { displayName: body.displayName })
        : null;
    return reply.status(201).send({
      ...registry.toSummary(match),
      ...(hostJoin === null
        ? {}
        : {
            participantId: hostJoin.participantId,
            displayName: hostJoin.displayName,
            token: hostJoin.token,
          }),
    });
  });

  app.get<{ Params: { matchId: string } }>('/api/matches/:matchId', async (request, reply) => {
    const summary = registry.getMatchSummary(request.params.matchId);
    if (summary === null) {
      return reply.status(404).send({
        error: { code: 'NOT_FOUND', message: 'Match not found', requestId: request.id },
      });
    }
    return reply.send(summary);
  });

  app.post<{ Params: { matchId: string } }>('/api/matches/:matchId/join', async (request, reply) => {
    const body = JoinMatchBodySchema.parse(request.body ?? undefined);
    const joined = await registry.joinMatch(request.params.matchId, {
      ...(body?.displayName !== undefined ? { displayName: body.displayName } : {}),
      ...(body?.participantId !== undefined ? { participantId: body.participantId } : {}),
    });
    return reply.status(200).send(joined);
  });
}
