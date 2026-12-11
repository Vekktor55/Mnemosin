/**
 * @mnemosin/client — публичная поверхность пакета (P05-B realtime client).
 *
 * Экспорты нужны unit-тестам (backoff, ws-client, чистые модули движения) и
 * проверяются architecture-тестами (инвариант 15: только @mnemosin/contracts +
 * svelte* + zod + pixi.js).
 */
export const PACKAGE_ID = '@mnemosin/client';
export const IMPLEMENTED_IN_PROMPT = 'P05-B';

export * from './net/backoff.js';
export { WSClient, wsSubprotocol, IDLE_SNAPSHOT } from './net/ws-client.js';
export type {
  ConnectionSnapshot,
  ConnectionStatus,
  WSClientOptions,
  ConnectionInfo,
  WsClientPayload,
  WsServerMessage,
} from './net/ws-client.js';
export { describeError, CLIENT_ACTION_HINT, ruleRejectReason } from './lib/errors.js';
export { newIdempotencyKey, newRequestId, newMessageId } from './lib/ids.js';
export {
  escapeHtml,
  setTextSafe,
  saveIdentity,
  loadIdentity,
  clearIdentity,
  purgeTokensFromLocalStorage,
} from './lib/privacy.js';
export type { ClientIdentity, ClientRole } from './lib/privacy.js';

// --- P05-B: чистые клиентские модули (node-тестируемы, без PixiJS)
export { GridProjection, depthKey, depthTieBreak } from './game-world/projection/GridProjection.js';
export type {
  GridProjectionConfig,
  ScreenPoint,
  WorldPoint,
  GridCell,
} from './game-world/projection/GridProjection.js';
export { normalizeDirection, directionFromKeys, KeyboardInputController } from './game-world/movement/input.js';
export { ClientPrediction } from './game-world/movement/prediction.js';
export type {
  ClientPredictionConfig,
  UnackedInput,
  PredictionReconcile,
  PredictionSnapshot,
} from './game-world/movement/prediction.js';
export { InterpolationBuffer } from './game-world/movement/interpolation.js';
export type { RemoteSnapshot, InterpolationConfig } from './game-world/movement/interpolation.js';
export { parseNetworkProfile, oneWayDelayMs, shouldDrop } from './game-world/net/profile.js';
export type { NetworkProfile } from './game-world/net/profile.js';

// --- Трек B: прозрачность южных стен и визуальные данные этажа (чистые модули)
export {
  OCCLUSION_FADE_MS,
  isInsideOcclusionRect,
  resolveOccludedRoomIds,
  stepOcclusionAlpha,
  computeWallSortY,
} from './game-world/occlusion.js';
export {
  FLOOR_1_MANIFEST_URL,
  FLOOR_1_OCCLUSION_URL,
  DEFAULT_FLOOR_PROJECTION,
  loadFloorVisuals,
  parseOcclusionWalls,
} from './game-world/room/floor-visuals.js';
export type { FloorProjectionCalibration, FloorVisualsPayload } from './game-world/room/floor-visuals.js';

// --- Клиентская коллизия (чистый модуль, node-тестируемый)
export {
  COLLISION_RADIUS,
  resolveClientMovement,
  setCollisionWorld,
  updatePortalState,
  getCollisionWorld,
} from './game-world/collision.js';
export type { ClientCollisionWorld } from './game-world/collision.js';

// --- P05-B: оркестратор сцены и его порты (node-тестируемы, без PixiJS)
export { GameWorld } from './game-world/GameWorld.js';
export type { GameWorldOptions } from './game-world/GameWorld.js';
export type {
  GameWorldCanvasHost,
  GameWorldConnectionInfo,
  GameWorldFrameScheduler,
  GameWorldInputPort,
  GameWorldRendererPort,
  GameWorldResyncReason,
  GameWorldWsPort,
} from './game-world/ports.js';
