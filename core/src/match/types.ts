import type {
  ColdToHotCommand,
  MatchId,
  ParticipantId,
  V1AirlockState,
  V1AirlockVoteResult,
  V1AirlockVoteState,
  V1DeactivationSensor,
  V1MatchConfig,
  V1MatchPhase,
  V1MatchResult,
  V1PostgameGuess,
  V1Role,
  V1TimelineEvent,
  WorldEpoch,
} from '@mnemosin/contracts';

/**
 * Типы серверной машины состояний цикла матча v1 (Шаг A2, Трек A).
 *
 * ГРАНИЦА СЛОЯ (D296/D297). Здесь нет ни Fastify, ни WebSocket, ни SQLite,
 * ни PixiJS и ни часов: время передаётся явно (`nowMs`), а случайных
 * источников нет — все решения автомата детерминированы.
 *
 * ПРИВАТНОСТЬ. Типы этого модуля описывают **серверное** состояние: роли,
 * скрытые слоты улик и голоса — приватные факты. Публичная проекция
 * (`V1MatchPublicProjection`) физически не содержит ни идентификаторов
 * участников, ни ролей.
 */

/** Статус участия в партии: игровой участник или наблюдатель. */
export type V1ParticipantStatus = 'active' | 'observer';

/** Участник партии с его ролью и статусом участия. */
export interface V1MatchParticipant {
  readonly participantId: ParticipantId;
  readonly role: V1Role;
  readonly status: V1ParticipantStatus;
}

/** Этаж партии: порядковый номер и идентификатор манифеста этажа. */
export interface V1MatchFloor {
  readonly floorIndex: number;
  readonly floorId: string;
}

/** Зависимости автомата: всё, что нужно для детерминированного запуска. */
export interface V1MatchLifecycleDeps {
  readonly matchId: MatchId;
  readonly config: V1MatchConfig;
  /** Роли назначает внешний слой (Шаг A3); автомат только их проверяет и хранит. */
  readonly participants: readonly V1MatchParticipant[];
  /** Манифесты этажей по порядку: `floors[0]` — этаж 1. */
  readonly floors: readonly V1MatchFloor[];
  /**
   * Минимальное число игроков для старта.
   *
   * PROTOTYPE-ONLY: в документе указано «6+», но это политика комнаты, а не
   * инвариант автомата; тесты и greybox-прогоны используют меньшие составы.
   */
  readonly minPlayers?: number;
  /** Детерминированный источник идентификаторов COLD-команд. */
  readonly idGenerator?: () => string;
}

/** Голос участника шлюза: за изгнание цели или за пропуск. */
export interface V1AirlockVote {
  readonly action: 'skip' | 'eject';
  readonly targetParticipantId?: ParticipantId;
}

/** Внутреннее состояние автомата (снимок для чтения). */
export interface V1MatchState {
  readonly matchId: MatchId;
  readonly phase: V1MatchPhase;
  readonly config: V1MatchConfig;
  readonly currentFloorIndex: number;
  readonly totalFloors: number;
  readonly worldEpoch: WorldEpoch;
  /** Глобальная монотонная ревизия COLD-команд матча. */
  readonly coldRevision: number;
  readonly participants: readonly V1MatchParticipant[];
  readonly activeParticipantIds: readonly ParticipantId[];
  readonly observerParticipantIds: readonly ParticipantId[];
  /** Участники, нажавшие «досрочная готовность» в текущем шлюзе. */
  readonly readyParticipantIds: readonly ParticipantId[];
  /** Участники, дошедшие до зоны шлюза в текущей эвакуации. */
  readonly reachedAirlockParticipantIds: readonly ParticipantId[];
  readonly vote: V1AirlockVoteState;
  readonly deactivationSensor: V1DeactivationSensor;
  /** Сколько чистых шприцов выдано в игровой мир. */
  readonly cleanSyringesIssued: number;
  /** Сколько чистых шприцов доставлено на финальный этаж. */
  readonly cleanSyringesDelivered: number;
  /** Сколько шприцев заражено (все они немедленно обрывают цикл). */
  readonly contaminatedSyringes: number;
  readonly result: V1MatchResult | null;
  readonly guesses: readonly V1PostgameGuess[];
  readonly timeline: readonly V1TimelineEvent[];
  readonly startedAtMs: number | null;
  readonly phaseStartedAtMs: number | null;
  /** Дедлайн текущей фазы; в финальных фазах — `null` (таймера нет). */
  readonly phaseDeadlineMs: number | null;
  /** Дедлайн таймера стерилизации внутри окна эвакуации. */
  readonly sterilizationDeadlineMs: number | null;
}

/**
 * Публичная проекция состояния цикла.
 *
 * НЕ содержит: идентификаторов участников, ролей, скрытых слотов, имён и
 * персональных голосов. Только безличные факты (счётчики, фаза, таймеры).
 */
export interface V1MatchPublicProjection {
  readonly matchId: MatchId;
  readonly phase: V1MatchPhase;
  readonly currentFloorIndex: number;
  readonly totalFloors: number;
  readonly worldEpoch: WorldEpoch;
  readonly activePlayerCount: number;
  readonly observerCount: number;
  /** Сколько чистых шприцев сейчас в игре (безличный факт). */
  readonly cleanSyringesAvailable: number;
  readonly cleanSyringesDelivered: number;
  /** Остаток окна эвакуации; `null` — фаза не эвакуация. */
  readonly evacuationRemainingMs: number | null;
  /** Остаток таймера стерилизации; `null` — фаза не эвакуация. */
  readonly sterilizationRemainingMs: number | null;
  /** Состояние шлюза; `null` — фаза не шлюз. */
  readonly airlock: V1AirlockState | null;
  /** Исход матча; известен только после его определения сервером. */
  readonly result: V1MatchResult | null;
  readonly ended: boolean;
}

/** Результат выполненного перехода автомата. */
export interface V1TransitionResult {
  readonly phase: V1MatchPhase;
  readonly previousPhase: V1MatchPhase;
  readonly phaseChanged: boolean;
  /** COLD-команды, порождённые переходом (для записи и доставки в HOT). */
  readonly commands: readonly ColdToHotCommand[];
  /** Кто переведён в наблюдатели этим переходом. */
  readonly observersAdded: readonly ParticipantId[];
  /** Изгнанный участник — приватный канал адресата, в публику не попадает. */
  readonly ejectedParticipantId: ParticipantId | null;
  /** Публичный результат голосования (без идентичности изгнанного). */
  readonly voteResult: V1AirlockVoteResult | null;
  /** Исход матча, если он определён этим переходом. */
  readonly result: V1MatchResult | null;
}
