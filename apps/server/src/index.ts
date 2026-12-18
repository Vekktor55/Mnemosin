/**
 * Публичный API пакета @mnemosin/server.
 * main.ts — точка входа процесса (не экспортируется, чтобы импорт пакета
 * не запускал сервер).
 */
export { buildApp, type BuildAppOptions } from './app.js';
export { resolveProjectRoot } from './project-root.js';
export {
  createPrototypeWsGateway,
  prototypeStaticScene,
  prototypeColdScene,
  prototypeRealtimeLimits,
  prototypeHotRuntimeConfig,
  PrototypeHotMatch,
  type PrototypeHotPlayer,
  type PrototypeWsOptions,
} from './hot-wiring.js';
export {
  loadMovementConfig,
  MovementConfigSchema,
  MOVEMENT_CONFIG_PATH,
  type MovementConfig,
} from './movement-config.js';
export { V1Session, prototypeFloorManifests, type V1SessionOptions, type V1SessionPlayer } from './v1-session.js';
export {
  loadV1RuntimeConfig,
  V1RuntimeConfigSchema,
  V1_RUNTIME_CONFIG_PATH,
  type V1RuntimeConfig,
} from './v1-config.js';
export {
  buildHealthPayload,
  buildVersionPayload,
  type HealthPayload,
  type HealthExtras,
  type VersionPayload,
} from './health.js';
export {
  registerDevQuickJoinRoute,
  type DevQuickJoinContext,
  type DevQuickJoinOptions,
  type DevQuickJoinPlayer,
  type DevQuickJoinPlayerPayload,
  type DevQuickJoinResponse,
  type DevAccessTokenIssuer,
} from './dev-quick-join.js';
export {
  loadFloorManifestFloor,
  loadPrototypeFloor,
  loadPrototypeFloorSafe,
  resolvePrototypeFloorKind,
  floorManifestToSpatialWorldPack,
  deriveUuid,
  FLOOR_1_CONTENT_PATH,
  P03_FIXTURE_PATH,
  type LoadedPrototypeFloor,
  type PrototypeFloor,
  type PrototypeFloorKind,
} from './floor-loader.js';
export {
  ActiveMatchRegistry,
  registerLobbyRoutes,
  MIN_MATCH_PLAYERS,
  MAX_MATCH_PLAYERS,
  type ActiveMatchRecord,
  type ActiveMatchRegistryOptions,
  type CreateMatchOptions,
  type JoinMatchResult,
  type MatchLobbyPlayerInput,
  type MatchLobbySlot,
  type MatchLobbySummary,
  type MatchTokenService,
} from './match-registry.js';
