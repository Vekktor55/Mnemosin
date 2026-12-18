/**
 * Client-side prediction + reconciliation (NETWORK_PROTOCOL.md §8.2–8.3,
 * HOT_COLD_DESIGN.md §5.3).
 *
 * Клиент НЕ авторитетен: `advance`/`onInput` меняют только предсказанную
 * позицию, а `authoritative` обновляется исключительно из серверного ACK/keyframe
 * через `reconcile`. Клиентское сообщение не может напрямую изменить
 * серверную позицию — это проверяет тест и архитектурная граница.
 *
 * ФИЗИКА (инерция движения): клиент повторяет серверный шаг бит-в-бит —
 * фиксированный шаг `fixedDtSeconds`, разгон/торможение по конфигу, гашение
 * компоненты скорости о стену. Поэтому `advance` копит кадровое время и
 * выполняет целые фиксированные шаги, а reconciliation восстанавливает
 * серверную скорость из ACK и переигрывает неподтверждённые inputs тем же
 * кодом. Расхождение с сервером ловит unit-тест паритета.
 */
import type { MovementInput, WorldPosition } from '@mnemosin/contracts';
import { resolveClientMovement, getCollisionWorld } from '../collision.js';
import { dampVelocityAtNormal, stepDriveVelocity } from './inertia.js';
import type { ClientMovementConfig } from './movement-config.js';

export interface ClientPredictionConfig {
  /** PROTOTYPE-ONLY: скорость (cells/s); зеркало серверного HOT config. */
  readonly speedCellsPerSecond: number;
  /** Радиус круга коллизии: зеркало серверного entityRadius. */
  readonly playerRadius: number;
  /** PROTOTYPE-ONLY: фиксированный шаг серверного тика (секунды). */
  readonly fixedDtSeconds: number;
  /** PROTOTYPE-ONLY: время разгона до максимальной скорости (секунды). */
  readonly accelerationSeconds: number;
  /** PROTOTYPE-ONLY: время торможения до нуля (секунды). */
  readonly decelerationSeconds: number;
}

export interface UnackedInput {
  readonly inputSequence: number;
  readonly direction: MovementInput;
}

export interface PredictionReconcile {
  readonly lastProcessedInputSequence: number;
  readonly authoritativePosition: WorldPosition;
  /** Серверная скорость после инерции — источник истины для переигровки. */
  readonly authoritativeVelocity?: WorldPosition;
}

export interface PredictionSnapshot {
  readonly predicted: WorldPosition;
  readonly authoritative: WorldPosition;
  readonly pendingCount: number;
  readonly nextInputSequence: number;
  /** Текущая предсказанная скорость (после инерции и гашения о стену). */
  readonly velocity: WorldPosition;
}

export class ClientPrediction {
  private readonly speed: number;
  private readonly playerRadius: number;
  private readonly fixedDt: number;
  private readonly accelerationSeconds: number;
  private readonly decelerationSeconds: number;
  private authoritative: WorldPosition;
  private previousPredicted: WorldPosition;
  private predicted: WorldPosition;
  private velocity: WorldPosition = { x: 0, y: 0 };
  private direction: MovementInput = { directionX: 0, directionY: 0 };
  private readonly unacked: UnackedInput[] = [];
  private nextSequence = 1;
  private lastReconciledSequence = 0;
  /** Остаток кадрового времени: шаги выполняются только целыми fixedDt. */
  private accumulator = 0;
  /** Сглаженное визуальное смещение после reconcile(), гасится экспоненциально за ~80 мс. */
  private visualOffsetX = 0;
  private visualOffsetY = 0;

  constructor(start: WorldPosition, config: ClientPredictionConfig) {
    this.speed = config.speedCellsPerSecond;
    this.playerRadius = config.playerRadius;
    this.fixedDt = config.fixedDtSeconds;
    this.accelerationSeconds = config.accelerationSeconds;
    this.decelerationSeconds = config.decelerationSeconds;
    this.authoritative = { x: start.x, y: start.y };
    this.previousPredicted = { x: start.x, y: start.y };
    this.predicted = { x: start.x, y: start.y };
  }

  /** Регистрировать новый локальный held-direction input; возвращает его sequence. */
  onInput(direction: MovementInput): number {
    this.direction = { directionX: direction.directionX, directionY: direction.directionY };
    const sequence = this.nextSequence;
    this.nextSequence += 1;
    this.unacked.push({
      inputSequence: sequence,
      direction: { directionX: direction.directionX, directionY: direction.directionY },
    });
    return sequence;
  }

  /**
   * Обновляет локальное направление без постановки в сетевую очередь
   * (например, остановка при временной неготовности WebSocket).
   */
  setLocalDirection(direction: MovementInput): void {
    this.direction = { directionX: direction.directionX, directionY: direction.directionY };
  }

  /**
   * Интерполированная позиция для рендера между шагами 20 Гц.
   *
   * Сама симуляция остаётся строго дискретной (`fixedDt`), а рендер плавно
   * смешивает `previousPredicted → predicted` по остатку аккумулятора — это
   * убирает «строб» 20 Гц на экранах 60/120/144 Гц без нарушения паритета с сервером.
   */
  private rawRenderPosition(): WorldPosition {
    if (this.fixedDt <= 0) return { x: this.predicted.x, y: this.predicted.y };
    const alpha = Math.min(1, Math.max(0, this.accumulator / this.fixedDt));
    return {
      x: this.previousPredicted.x + (this.predicted.x - this.previousPredicted.x) * alpha,
      y: this.previousPredicted.y + (this.predicted.y - this.previousPredicted.y) * alpha,
    };
  }

  renderPosition(): WorldPosition {
    const raw = this.rawRenderPosition();
    return {
      x: raw.x + this.visualOffsetX,
      y: raw.y + this.visualOffsetY,
    };
  }

  /**
   * Плавная интеграция между серверными тиками: кадровое время копится в
   * аккумуляторе, пока не набирается целый фиксированный шаг — ровно тот же
   * шаг, который делает сервер (FIXED_DT). Используются клиентские коллизии
   * для скольжения вдоль стен и то же гашение скорости, что и на сервере.
   */
  advance(frameDtSeconds: number, onFixedStep?: () => void): WorldPosition {
    if (frameDtSeconds <= 0) return this.predicted;
    if (this.visualOffsetX !== 0 || this.visualOffsetY !== 0) {
      const decay = Math.exp(-frameDtSeconds / 0.08);
      this.visualOffsetX *= decay;
      this.visualOffsetY *= decay;
      if (Math.abs(this.visualOffsetX) < 1e-4) this.visualOffsetX = 0;
      if (Math.abs(this.visualOffsetY) < 1e-4) this.visualOffsetY = 0;
    }
    this.accumulator += frameDtSeconds;
    while (this.accumulator >= this.fixedDt) {
      this.accumulator -= this.fixedDt;
      onFixedStep?.();
      this.step(this.fixedDt, this.direction);
    }
    return this.predicted;
  }

  /** Последний sequence, уже применённый в reconcile(). */
  lastReconciledInputSequence(): number {
    return this.lastReconciledSequence;
  }

  /** Один фиксированный шаг движения: инерция → перемещение → гашение о стену. */
  private step(dtSeconds: number, direction: MovementInput): void {
    const target = {
      x: direction.directionX * this.speed,
      y: direction.directionY * this.speed,
    };
    const drive = stepDriveVelocity(
      this.velocity,
      target,
      {
        accelerationSeconds: this.accelerationSeconds,
        decelerationSeconds: this.decelerationSeconds,
        maxSpeedCellsPerSecond: this.speed,
      },
      dtSeconds,
    );
    const result = resolveClientMovement(
      this.predicted.x,
      this.predicted.y,
      drive.x * dtSeconds,
      drive.y * dtSeconds,
      this.playerRadius,
      getCollisionWorld(),
    );
    this.previousPredicted = this.predicted;
    this.predicted = { x: result.x, y: result.y };
    this.velocity = dampVelocityAtNormal(drive, result.normal);
  }

  /**
   * Reconciliation: установить серверную authoritative позицию и скорость,
   * удалить подтверждённые inputs (sequence ≤ lastProcessedInputSequence) и
   * переиграть неподтверждённые поверх baseline через ту же физику, что advance.
   */
  reconcile(ack: PredictionReconcile): void {
    if (ack.lastProcessedInputSequence < this.lastReconciledSequence) return;
    this.lastReconciledSequence = ack.lastProcessedInputSequence;
    this.authoritative = {
      x: ack.authoritativePosition.x,
      y: ack.authoritativePosition.y,
    };
    this.velocity =
      ack.authoritativeVelocity === undefined
        ? { x: 0, y: 0 }
        : { x: ack.authoritativeVelocity.x, y: ack.authoritativeVelocity.y };

    const cutoff = ack.lastProcessedInputSequence;
    while (this.unacked.length > 0 && (this.unacked[0]?.inputSequence ?? Number.POSITIVE_INFINITY) <= cutoff) {
      this.unacked.shift();
    }

    const oldRender = this.renderPosition();
    const prevDeltaX = this.predicted.x - this.previousPredicted.x;
    const prevDeltaY = this.predicted.y - this.previousPredicted.y;
    // Переигрываем неподтверждённые инпуты С коллизиями (resolveClientMovement),
    // чтобы reconciliation не двигал игрока сквозь стены
    this.recomputePredictedWithCollisions();
    const jumpDist = Math.hypot(
      this.predicted.x - (this.previousPredicted.x + prevDeltaX),
      this.predicted.y - (this.previousPredicted.y + prevDeltaY),
    );
    this.previousPredicted =
      jumpDist > 1
        ? { x: this.predicted.x, y: this.predicted.y }
        : { x: this.predicted.x - prevDeltaX, y: this.predicted.y - prevDeltaY };
    if (jumpDist > 1) {
      this.visualOffsetX = 0;
      this.visualOffsetY = 0;
    } else {
      const newRender = this.rawRenderPosition();
      const offsetX = oldRender.x - newRender.x;
      const offsetY = oldRender.y - newRender.y;
      if (Math.hypot(offsetX, offsetY) > 1) {
        this.visualOffsetX = 0;
        this.visualOffsetY = 0;
      } else {
        this.visualOffsetX = offsetX;
        this.visualOffsetY = offsetY;
      }
    }
  }

  /**
   * Пересчитывает predicted позицию, переигрывая все неподтверждённые инпуты
   * через resolveClientMovement (с коллизиями), а не просто складывая векторы.
   * Это критично для предотвращения рассинхрона при упирании в стены.
   */
  private recomputePredictedWithCollisions(): void {
    let position = { x: this.authoritative.x, y: this.authoritative.y };
    let velocity = { ...this.velocity };
    for (const input of this.unacked) {
      const dir = input.direction;
      const target = { x: dir.directionX * this.speed, y: dir.directionY * this.speed };
      const drive = stepDriveVelocity(
        velocity,
        target,
        {
          accelerationSeconds: this.accelerationSeconds,
          decelerationSeconds: this.decelerationSeconds,
          maxSpeedCellsPerSecond: this.speed,
        },
        this.fixedDt,
      );
      const result = resolveClientMovement(
        position.x,
        position.y,
        drive.x * this.fixedDt,
        drive.y * this.fixedDt,
        this.playerRadius,
        getCollisionWorld(),
      );
      position = { x: result.x, y: result.y };
      velocity = dampVelocityAtNormal(drive, result.normal);
    }
    this.predicted = position;
    this.velocity = velocity;
  }

  /** Сброс при reconnect: старые inputs никогда не переигрываются. */
  reset(authoritative: WorldPosition): void {
    this.authoritative = { x: authoritative.x, y: authoritative.y };
    this.previousPredicted = { x: authoritative.x, y: authoritative.y };
    this.predicted = { x: authoritative.x, y: authoritative.y };
    this.direction = { directionX: 0, directionY: 0 };
    this.velocity = { x: 0, y: 0 };
    this.accumulator = 0;
    this.visualOffsetX = 0;
    this.visualOffsetY = 0;
    this.lastReconciledSequence = 0;
    this.unacked.length = 0;
  }

  snapshot(): PredictionSnapshot {
    return {
      predicted: { x: this.predicted.x, y: this.predicted.y },
      authoritative: { x: this.authoritative.x, y: this.authoritative.y },
      pendingCount: this.unacked.length,
      nextInputSequence: this.nextSequence,
      velocity: { x: this.velocity.x, y: this.velocity.y },
    };
  }
}

/** Конфиг prediction из внешнего клиентского зеркала настроек движения. */
export function predictionConfigFrom(movement: ClientMovementConfig): ClientPredictionConfig {
  return {
    speedCellsPerSecond: movement.speedCellsPerSecond,
    playerRadius: movement.playerRadius,
    fixedDtSeconds: movement.fixedDtSeconds,
    accelerationSeconds: movement.accelerationSeconds,
    decelerationSeconds: movement.decelerationSeconds,
  };
}
