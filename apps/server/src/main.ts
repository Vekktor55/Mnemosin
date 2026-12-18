import type { FastifyInstance } from 'fastify';

import { CONTRACTS_VERSION, MatchId, ParticipantId } from '@mnemosin/contracts';
import { JwtService } from '@mnemosin/gateway-http';
import { realtimeNetworkConfig, type WsGatewayDeps } from '@mnemosin/gateway-ws';
import { prototypeColdScene, prototypeRealtimeLimits, prototypeStaticScene } from './hot-wiring.js';
import { loadPrototypeFloorSafe, resolvePrototypeFloorKind } from './floor-loader.js';
import { registerDevQuickJoinRoute, type DevQuickJoinContext } from './dev-quick-join.js';
import { ActiveMatchRegistry, MAX_MATCH_PLAYERS, MIN_MATCH_PLAYERS, registerLobbyRoutes } from './match-registry.js';
import { loadConfigOrExit, readPackageVersion } from '@mnemosin/config';
import { createLogger } from '@mnemosin/logging';
import { bootstrapDatabase } from '@mnemosin/database';
import { buildApp } from './app.js';
import { resolveProjectRoot } from './project-root.js';
import { loadV1RuntimeConfig } from './v1-config.js';

/**
 * Точка входа (промпт 1.1, критерий A1.1).
 *
 * Порядок: loadConfig (fail-fast) → logger → buildApp → listen → graceful shutdown.
 * Конфигурация загружается ДО создания логгера, чтобы уровень и redact
 * брались из конфига, а не из значений по умолчанию.
 */

async function main(): Promise<void> {
  const root = resolveProjectRoot();
  const config = loadConfigOrExit({ cwd: root, version: readPackageVersion(root) });
  const v1RuntimeConfig = loadV1RuntimeConfig(root);
  const logger = createLogger({ config, name: 'mnemosin' });

  process.on('unhandledRejection', (reason) => {
    logger.fatal({ err: reason }, 'unhandled_rejection');
    process.exit(1);
  });
  process.on('uncaughtException', (error) => {
    logger.fatal({ err: error }, 'uncaught_exception');
    process.exit(1);
  });

  // SB-01: БД открывается ДО listen. Fail-fast если миграции не сошлись.
  const persistence = await bootstrapDatabase({
    url: config.env.DATABASE_URL,
    logger: logger.child({ component: 'database' }),
    seed: config.env.DB_SEED ?? !config.isProduction,
  });
  logger.info(
    {
      event: 'database_ready',
      url: config.env.DATABASE_URL,
      schemaVersion: persistence.version,
      seed: persistence.seed,
    },
    'database_ready',
  );

  // Этаж прототипа. По умолчанию — 1-й этаж из `content/floors/floor-1`;
  // `MNEMOSIN_PROTOTYPE_FLOOR=p03` возвращает тестовую P03-фикстуру (для E2E).
  const floor = loadPrototypeFloorSafe(root, resolvePrototypeFloorKind(process.env), (cause) => {
    logger.warn(
      { event: 'prototype_floor_fallback', reason: cause instanceof Error ? cause.message : String(cause) },
      'prototype_floor_fallback',
    );
  });
  const pack = floor.pack;
  const jwt = new JwtService({
    secret: config.env.JWT_SECRET,
    accessTtlSeconds: config.env.JWT_TTL_SECONDS,
    refreshTtlSeconds: config.env.JWT_REFRESH_TTL_SECONDS,
  });

  const matchRegistry = new ActiveMatchRegistry({
    pack,
    spawnPointIds: floor.spawnPointIds,
    manifest: floor.manifest,
    v1Config: v1RuntimeConfig,
    jwt,
    onV1Error: (cause: unknown) => logger.error({ err: cause, event: 'v1_session_failed' }, 'v1_session_failed'),
  });

  const repositories = persistence.uow.repos();
  let devQuickJoin: DevQuickJoinContext | null = null;
  const configuredSessionId = persistence.seed.sessionId;
  if (configuredSessionId !== null) {
    const configuredPlayers = (await repositories.players.listBySession(configuredSessionId))
      .filter((player) => !player.isGM)
      .slice(0, MAX_MATCH_PLAYERS);
    if (configuredPlayers.length >= MIN_MATCH_PLAYERS) {
      matchRegistry.createMatch({
        matchId: MatchId.parse(configuredSessionId),
        sessionId: configuredSessionId,
        players: configuredPlayers.map((player) => ({
          participantId: ParticipantId.parse(player.playerId),
          displayName: player.displayName,
        })),
        preJoined: true,
      });

      // DEV-ONLY: контекст быстрого входа (те же seeded-игроки, что и активный матч).
      devQuickJoin = {
        sessionId: configuredSessionId,
        jwt,
        players: await Promise.all(
          configuredPlayers.map(async (player) => ({
            playerId: player.playerId,
            displayName: player.displayName,
            characterName: (await repositories.characters.findByPlayer(player.playerId))?.name ?? null,
          })),
        ),
      };
    }
  }

  const wsGateway: WsGatewayDeps = {
    hot: matchRegistry.hotPort,
    ...(matchRegistry.v1Port === undefined ? {} : { v1: matchRegistry.v1Port }),
    scene: prototypeStaticScene(pack),
    serverVersion: config.version,
    contractsVersion: CONTRACTS_VERSION,
    limits: realtimeNetworkConfig(prototypeRealtimeLimits(config.limits)),
    logger,
    loadColdScene: async (matchId) => {
      const active = matchRegistry.getActiveMatch();
      if (active === null || active.matchId !== matchId) {
        return prototypeColdScene(pack, null);
      }
      return prototypeColdScene(pack, await repositories.state.findBySession(active.sessionId));
    },
    authenticate: (token) => matchRegistry.authenticateWsToken(token),
  };

  const app = await buildApp({
    config,
    logger,
    cwd: root,
    persistence,
    wsGateway,
  });

  // Минимальное HTTP-лобби (создание/вход в матч на 2–10 игроков + выдача JWT) работает и в dev, и в prod.
  registerLobbyRoutes(app as unknown as FastifyInstance, matchRegistry);

  // DEV-ONLY: быстрый вход для локального тестирования рендера.
  // В production маршрут не регистрируется вообще (404).
  if (
    registerDevQuickJoinRoute(app as unknown as FastifyInstance, {
      isProduction: config.isProduction,
      context: devQuickJoin,
    })
  ) {
    logger.info(
      {
        event: 'dev_quick_join_enabled',
        path: '/dev/quick-join',
        seedAvailable: devQuickJoin !== null,
      },
      'dev_quick_join_enabled',
    );
  }

  await app.listen({ host: '0.0.0.0', port: config.env.PORT });

  logger.info(
    {
      event: 'server_started',
      port: config.env.PORT,
      env: config.env.NODE_ENV,
      contractsVersion: CONTRACTS_VERSION,
      schemaVersion: persistence.version.applied,
      lastMigration: persistence.version.lastTag,
    },
    'server_started',
  );

  let shuttingDown = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (shuttingDown) return;
    shuttingDown = true;
    logger.info({ event: 'shutdown_started', signal }, 'shutdown_started');
    const timer = setTimeout(() => {
      logger.error({ event: 'shutdown_timeout' }, 'shutdown_timeout');
      process.exit(1);
    }, 10_000);
    timer.unref();
    try {
      matchRegistry.close();
      await app.close();
      await persistence.close();
      clearTimeout(timer);
      logger.info({ event: 'shutdown_complete', signal }, 'shutdown_complete');
      process.exit(0);
    } catch (cause) {
      clearTimeout(timer);
      logger.error({ err: cause, event: 'shutdown_failed' }, 'shutdown_failed');
      process.exit(1);
    }
  };

  process.on('SIGINT', () => void shutdown('SIGINT'));
  process.on('SIGTERM', () => void shutdown('SIGTERM'));
}

void main().catch((cause: unknown) => {
  process.stderr.write(`FATAL: ${(cause as Error).stack ?? (cause as Error).message}\n`);
  process.exit(1);
});
