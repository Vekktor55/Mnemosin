/**
 * Barrel сторов P05-B: connection + game HUD. Legacy session/chat/turn/visual/ui
 * сторы удалены вместе с v3-протоколом (P05-A удалил Turn/GM/Chat из шлюза).
 */
export { connectionStore } from './connection.js';
export { gameStore, EMPTY_GAME_HUD, setGameHud, playerPositionStore, setPlayerPosition } from './game.js';
export type { GameHudState, PlayerPositionState } from './game.js';
export {
  v1Store,
  EMPTY_V1_STATE,
  handleV1Message,
  closeV1Modals,
  clearV1Feedback,
  setV1Error,
  resetV1State,
} from './v1.js';
export type { V1ClientState } from './v1.js';
