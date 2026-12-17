/**
 * Movement input: WASD/стрелки, удерживаемое направление (G1, NETWORK_PROTOCOL.md §7).
 *
 * Клиент отправляет ТОЛЬКО направление (held direction), никогда конечную
 * позицию или скорость. Нормализация — та же, что и на сервере: ненулевой
 * вектор приводится к единичной длине, (0,0) останавливает движение.
 */
import type { MovementInput } from '@mnemosin/contracts';

export type MoveKey = 'up' | 'down' | 'left' | 'right';

/** Нормализация направления (диагональ не быстрее оси). */
export function normalizeDirection(dx: number, dy: number): MovementInput {
  const length = Math.hypot(dx, dy);
  if (length <= 1e-9) return { directionX: 0, directionY: 0 };
  return { directionX: dx / length, directionY: dy / length };
}

/** Удерживаемые клавиши → нормализованное направление движения. */
export function directionFromKeys(keys: Readonly<Record<MoveKey, boolean>>): MovementInput {
  const dx = (keys.right ? 1 : 0) - (keys.left ? 1 : 0);
  const dy = (keys.down ? 1 : 0) - (keys.up ? 1 : 0);
  return normalizeDirection(dx, dy);
}

/** `KeyboardEvent.code` → ось движения. */
const KEY_TO_AXIS: Readonly<Record<string, MoveKey>> = Object.freeze({
  KeyW: 'up',
  ArrowUp: 'up',
  KeyS: 'down',
  ArrowDown: 'down',
  KeyA: 'left',
  ArrowLeft: 'left',
  KeyD: 'right',
  ArrowRight: 'right',
});

export interface KeyEventLike {
  readonly code: string;
  readonly altKey?: boolean;
  readonly ctrlKey?: boolean;
  readonly metaKey?: boolean;
}

const MODIFIER_RESET_CODES = new Set(['AltLeft', 'AltRight', 'MetaLeft', 'MetaRight']);

export interface EventTargetLike {
  addEventListener(type: 'keydown', listener: (event: KeyEventLike) => void): void;
  removeEventListener(type: 'keydown', listener: (event: KeyEventLike) => void): void;
  addEventListener(type: 'keyup', listener: (event: KeyEventLike) => void): void;
  removeEventListener(type: 'keyup', listener: (event: KeyEventLike) => void): void;
}

export interface BlurTargetLike {
  addEventListener(type: 'blur', listener: () => void): void;
  removeEventListener(type: 'blur', listener: () => void): void;
}

export interface VisibilityTargetLike {
  addEventListener(type: 'visibilitychange', listener: () => void): void;
  removeEventListener(type: 'visibilitychange', listener: () => void): void;
}

/**
 * Отслеживание удерживаемых клавиш движения. Сброс при потере фокуса окна и
 * при уходе вкладки в фон (visibilitychange → hidden): клиент не должен
 * «прокручивать» движение, пока вкладка неактивна.
 */
export class KeyboardInputController {
  /** Физические `event.code` (KeyW и ArrowUp отслеживаются независимо). */
  private readonly pressedCodes = new Set<string>();
  private direction: MovementInput = { directionX: 0, directionY: 0 };
  private onChange: (() => void) | null = null;
  private target: EventTargetLike | null = null;
  private windowTarget: BlurTargetLike | null = null;
  private visibilityTarget: VisibilityTargetLike | null = null;

  private readonly onKeyDown = (event: KeyEventLike): void => {
    // Alt / Ctrl / Meta (например, Alt+Shift для смены раскладки или системное меню)
    // часто «съедают» последующий keyup в браузере — сбрасываем движение сразу.
    if (
      event.altKey === true ||
      event.ctrlKey === true ||
      event.metaKey === true ||
      MODIFIER_RESET_CODES.has(event.code)
    ) {
      if (this.pressedCodes.size > 0) this.clearAll();
      return;
    }
    const axis = KEY_TO_AXIS[event.code];
    if (axis === undefined || this.pressedCodes.has(event.code)) return;
    this.pressedCodes.add(event.code);
    this.recompute();
  };

  private readonly onKeyUp = (event: KeyEventLike): void => {
    if (!this.pressedCodes.has(event.code)) return;
    this.pressedCodes.delete(event.code);
    this.recompute();
  };

  private readonly onBlur = (): void => {
    this.clearAll();
  };

  private readonly onVisibility = (): void => {
    if (typeof document !== 'undefined' && document.hidden) this.clearAll();
  };

  attach(target: EventTargetLike, windowTarget: BlurTargetLike, visibilityTarget: VisibilityTargetLike): void {
    this.detach();
    this.target = target;
    this.windowTarget = windowTarget;
    this.visibilityTarget = visibilityTarget;
    target.addEventListener('keydown', this.onKeyDown);
    target.addEventListener('keyup', this.onKeyUp);
    windowTarget.addEventListener('blur', this.onBlur);
    const extraWindow = windowTarget as unknown as {
      addEventListener?: (type: string, listener: () => void) => void;
    };
    extraWindow.addEventListener?.('contextmenu', this.onBlur);
    extraWindow.addEventListener?.('pagehide', this.onBlur);
    visibilityTarget.addEventListener('visibilitychange', this.onVisibility);
  }

  detach(): void {
    if (this.target !== null) {
      this.target.removeEventListener('keydown', this.onKeyDown);
      this.target.removeEventListener('keyup', this.onKeyUp);
    }
    if (this.windowTarget !== null) {
      this.windowTarget.removeEventListener('blur', this.onBlur);
      const extraWindow = this.windowTarget as unknown as {
        removeEventListener?: (type: string, listener: () => void) => void;
      };
      extraWindow.removeEventListener?.('contextmenu', this.onBlur);
      extraWindow.removeEventListener?.('pagehide', this.onBlur);
    }
    if (this.visibilityTarget !== null)
      this.visibilityTarget.removeEventListener('visibilitychange', this.onVisibility);
    this.pressedCodes.clear();
    this.direction = { directionX: 0, directionY: 0 };
    this.target = null;
    this.windowTarget = null;
    this.visibilityTarget = null;
  }

  current(): MovementInput {
    return this.direction;
  }

  setOnChange(listener: (() => void) | null): void {
    this.onChange = listener;
  }

  private recompute(): void {
    let up = false;
    let down = false;
    let left = false;
    let right = false;
    for (const code of this.pressedCodes) {
      const axis = KEY_TO_AXIS[code];
      if (axis === 'up') up = true;
      else if (axis === 'down') down = true;
      else if (axis === 'left') left = true;
      else if (axis === 'right') right = true;
    }
    const next = directionFromKeys({ up, down, left, right });
    const changed = next.directionX !== this.direction.directionX || next.directionY !== this.direction.directionY;
    this.direction = next;
    if (changed) this.onChange?.();
  }

  private clearAll(): void {
    if (this.pressedCodes.size === 0 && this.direction.directionX === 0 && this.direction.directionY === 0) return;
    this.pressedCodes.clear();
    this.recompute();
  }
}
