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
  private predicted: WorldPosition;
  private velocity: WorldPosition = { x: 0, y: 0 };
  private direction: MovementInput = { directionX: 0, directionY: 0 };
  private readonly unacked: UnackedInput[] = [];
  private nextSequence = 1;
  /** Остаток кадрового времени: шаги выполняются только целыми fixedDt. */
  private accumulator = 0;

  constructor(start: WorldPosition, config: ClientPredictionConfig) {
    this.speed = config.speedCellsPerSecond;
    this.playerRadius = config.playerRadius;
    this.fixedDt = config.fixedDtSeconds;
    this.accelerationSeconds = config.accelerationSeconds;
    this.decelerationSeconds = config.decelerationSeconds;
    this.authoritative = { x: start.x, y: start.y };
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
   * Плавная интеграция между серверными тиками: кадровое время копится в
   * аккумуляторе, пока не набирается целый фиксированный шаг — ровно тот же
   * шаг, который делает сервер (FIXED_DT). Используются клиентские коллизии
   * для скольжения вдоль стен и то же гашение скорости, что и на сервере.
   */
  advance(frameDtSeconds: number): WorldPosition {
    if (frameDtSeconds <= 0) return this.predicted;
    this.accumulator += frameDtSeconds;
    while (this.accumulator >= this.fixedDt) {
      this.accumulator -= this.fixedDt;
      this.step(this.fixedDt, this.direction);
    }
    return this.predicted;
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
    this.predicted = { x: result.x, y: result.y };
    this.velocity = dampVelocityAtNormal(drive, result.normal);
  }

  /**
   * Reconciliation: установить серверную authoritative позицию и скорость,
   * удалить подтверждённые inputs (sequence ≤ lastProcessedInputSequence) и
   * переиграть неподтверждённые поверх baseline через ту же физику, что advance.
   */
  reconcile(ack: PredictionReconcile): void {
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

    // Переигрываем неподтверждённые инпуты С коллизиями (resolveClientMovement),
    // чтобы reconciliation не двигал игрока сквозь стены
    this.recomputePredictedWithCollisions();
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
    this.predicted = { x: authoritative.x, y: authoritative.y };
    this.direction = { directionX: 0, directionY: 0 };
    this.velocity = { x: 0, y: 0 };
    this.accumulator = 0;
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
