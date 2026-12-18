import type {
  InputSequence,
  InputStreamId,
  MovementInput,
  ParticipantId,
  SceneInputAckMessage,
  SceneInputMessage,
  SimulationTick,
  WorldPosition,
} from '@mnemosin/contracts';

/** Все численные значения здесь — PROTOTYPE-ONLY, а не игровой баланс. */
export interface HotRuntimeConfig {
  readonly movementSpeedCellsPerSecond: number;
  /** Время разгона до максимальной скорости, с (инерция движения). */
  readonly accelerationSeconds: number;
  /** Время торможения до нуля, с (инерция движения). */
  readonly decelerationSeconds: number;
  readonly entityRadius: number;
  readonly collisionEpsilon: number;
  /** Число логических тиков без свежего input до автоматической остановки. */
  readonly inputLeaseTicks: number;
}

export interface HotPlayerState {
  readonly participantId: ParticipantId;
  readonly position: WorldPosition;
  readonly direction: MovementInput;
  /**
   * Команда скорости с инерцией: текущая скорость после разгона/торможения и
   * гашения о стену. Именно она уходит в ACK (authoritativeVelocity), поэтому
   * клиент восстанавливает ровно то же состояние при reconciliation.
   */
  readonly velocity: WorldPosition;
  readonly activeInputStreamId: InputStreamId | null;
  readonly lastProcessedInputSequence: InputSequence | null;
  readonly lastInputTick: SimulationTick | null;
}

export interface HotSimulationState {
  readonly simulationTick: SimulationTick;
  /** Всегда отсортировано по participantId для стабильного порядка сущностей. */
  readonly players: readonly HotPlayerState[];
}

export interface HotQueuedInput {
  readonly arrivalSequence: number;
  readonly participantId: ParticipantId;
  readonly message: SceneInputMessage;
}

export interface HotStepResult {
  readonly state: HotSimulationState;
  /** Один cumulative ACK на игрока за тик, в стабильном порядке игроков. */
  readonly acknowledgements: readonly SceneInputAckMessage[];
}

export interface HotTickDiagnostics {
  readonly simulationTick: SimulationTick;
  readonly durationMs: number;
  readonly overrun: boolean;
  readonly coldRevisionsApplied: number;
  readonly awaitingColdRevision: number | null;
}

export interface HotTickResult {
  readonly acknowledgements: readonly SceneInputAckMessage[];
  readonly diagnostics: HotTickDiagnostics;
}

export type HotInputRejectionReason = 'invalid_message' | 'unknown_player' | 'inactive_stream' | 'stale_sequence';

export type HotInputReceipt =
  | { readonly accepted: true; readonly arrivalSequence: number }
  | { readonly accepted: false; readonly reason: HotInputRejectionReason };
