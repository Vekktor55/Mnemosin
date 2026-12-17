import { writable } from 'svelte/store';

/**
 * HUD-метрики клиента (P05-B §7.6): обновляются throttled из GameWorld, чтобы
 * не дергать Svelte-реактивность на каждом кадре. Raw per-frame метрики для E2E
 * публикуются отдельно в `window.__MNEMOSIN__`.
 */
export interface GameHudState {
  readonly fps: number;
  readonly frameTimeMs: number;
  readonly inputToVisualMs: number;
  readonly rttMs: number | null;
  readonly ready: boolean;
  readonly myParticipantId: string | null;
  readonly playerCount: number;
  readonly ownX: number;
  readonly ownY: number;
}

export const EMPTY_GAME_HUD: GameHudState = Object.freeze({
  fps: 0,
  frameTimeMs: 0,
  inputToVisualMs: 0,
  rttMs: null,
  ready: false,
  myParticipantId: null,
  playerCount: 0,
  ownX: 0,
  ownY: 0,
});

export const gameStore = writable<GameHudState>(EMPTY_GAME_HUD);

export function setGameHud(patch: Partial<GameHudState>): void {
  gameStore.update((state) => Object.freeze({ ...state, ...patch }));
}

/**
 * Координаты локального игрока, отделённые от 4 Hz телеметрии (`fps`/`frameTimeMs`).
 * Обновляется только при реальном смещении > 0.05 клетки, чтобы HUD не пересчитывался в покое.
 */
export interface PlayerPositionState {
  readonly ownX: number;
  readonly ownY: number;
}

const POSITION_EPSILON = 0.05;
let lastPublishedX = 0;
let lastPublishedY = 0;

export const playerPositionStore = writable<PlayerPositionState>(Object.freeze({ ownX: 0, ownY: 0 }));

export function setPlayerPosition(ownX: number, ownY: number, force = false): void {
  if (!force && Math.abs(ownX - lastPublishedX) < POSITION_EPSILON && Math.abs(ownY - lastPublishedY) < POSITION_EPSILON) {
    return;
  }
  lastPublishedX = ownX;
  lastPublishedY = ownY;
  playerPositionStore.set(Object.freeze({ ownX, ownY }));
}
