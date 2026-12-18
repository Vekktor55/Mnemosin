import {
  AppError,
  ColdToHotCommandSchema,
  CommandId,
  V1MatchConfigSchema,
  V1PostgameGuessSchema,
  WorldEpoch,
  newId,
  type ColdToHotCommand,
  type MatchId,
  type ParticipantId,
  type V1AirlockState,
  type V1AirlockVoteResult,
  type V1AirlockVoteState,
  type V1DeactivationSensor,
  type V1MatchConfig,
  type V1MatchPhase,
  type V1MatchResult,
  type V1PostgameGuess,
  type V1PostgameReveal,
  type V1Role,
  type V1TimelineEvent,
  type V1TimelineEventKind,
} from '@mnemosin/contracts';

import type {
  V1AirlockVote,
  V1MatchFloor,
  V1MatchLifecycleDeps,
  V1MatchParticipant,
  V1MatchPublicProjection,
  V1MatchState,
  V1ParticipantStatus,
  V1TransitionResult,
} from './types.js';

/**
 * `V1MatchLifecycle` — серверная машина состояний цикла матча прототипа v1
 * (Шаг A2, Трек A; `docs/MATCH_LIFECYCLE.md`).
 *
 * ЧИСТОТА ЯДРА (D296/D297). Здесь нет часов, таймеров, Fastify, WebSocket,
 * SQLite и PixiJS: время всегда передаётся явно (`nowMs`), случайных
 * источников нет — автомат полностью детерминирован. Один и тот же набор
 * вызовов даёт один и тот же результат (важно для тестов и replay COLD-журнала).
 *
 * ГРАФ ФАЗ. `lobby → floor_active → evacuation → airlock →` (следующий этаж
 * либо финал) `→ postgame_guess → postgame_reveal`. Финальные фазы **без
 * таймера** (§10.1).
 *
 * ПРИВАТНОСТЬ. Роли, скрытые слоты улик, персональные голоса и догадки —
 * серверные факты. Публичная проекция отдаёт только безличные счётчики и
 * факты (например, `evidenceDetected: boolean` без имени).
 *
 * ГРАНИЦА HOT/COLD. Автомат — COLD-слой: он владеет фазами, ролями, инвентарём
 * и исходом. Переходы порождают `ColdToHotCommand` с монотонной ревизией и
 * новым `worldEpoch` при смене этажа; HOT-слой применяет их на границе тика.
 */
export class V1MatchLifecycle {
  private readonly matchId: MatchId;
  private readonly config: V1MatchConfig;
  private readonly floors: readonly V1MatchFloor[];
  private readonly minPlayers: number;
  private readonly idGenerator: () => string;

  private readonly participants = new Map<ParticipantId, { role: V1Role; status: V1ParticipantStatus }>();
  /** Носитель матча — ровно один, фиксируется при создании автомата. */
  private readonly carrierId: ParticipantId;
  private carrierStatus: V1ParticipantStatus;
  /** Дедлайн текущего шлюза (не `null`, в отличие от общего дедлайна фазы). */
  private airlockDeadlineMs = 0;
  private readonly readyParticipantIds = new Set<ParticipantId>();
  private readonly reachedAirlockParticipantIds = new Set<ParticipantId>();
  private readonly votes = new Map<ParticipantId, V1AirlockVote>();
  private readonly hiddenEvidence = new Set<ParticipantId>();
  private readonly guesses = new Map<ParticipantId, V1PostgameGuess>();
  private readonly timeline: V1TimelineEvent[] = [];
  private readonly pendingCommands: ColdToHotCommand[] = [];

  private phase: V1MatchPhase = 'lobby';
  private currentFloorIndex = 1;
  private worldEpoch: WorldEpoch = WorldEpoch.parse(1);
  private coldRevision = 0;
  private phaseStartedAtMs: number | null = null;
  private phaseDeadlineMs: number | null = null;
  private sterilizationDeadlineMs: number | null = null;
  private startedAtMs: number | null = null;
  private lastNowMs = 0;
  private voteState: V1AirlockVoteState = {
    status: 'not_started',
    action: null,
    votesFor: 0,
    votesAgainst: 0,
    threshold: 1,
  };
  private deactivationSensor: V1DeactivationSensor = { evidenceDetected: false };
  private cleanSyringesIssued = 0;
  private cleanSyringesDelivered = 0;
  private contaminatedSyringes = 0;
  private matchResult: V1MatchResult | null = null;

  /** Накопленные детали текущей операции (сбрасываются в `begin`). */
  private operationObserversAdded: ParticipantId[] = [];
  private operationEjected: ParticipantId | null = null;
  private operationVoteResult: V1AirlockVoteResult | null = null;

  constructor(deps: V1MatchLifecycleDeps) {
    this.matchId = deps.matchId;
    this.config = V1MatchConfigSchema.parse(deps.config);
    this.floors = [...deps.floors].sort((a, b) => a.floorIndex - b.floorIndex);
    this.minPlayers = deps.minPlayers ?? 1;
    this.idGenerator = deps.idGenerator ?? newId;
    if (this.floors.length !== this.config.totalFloors) {
      throw new AppError('VALIDATION', 'Floor manifests count does not match totalFloors', {
        floors: this.floors.length,
        totalFloors: this.config.totalFloors,
      });
    }
    for (const participant of deps.participants) {
      if (this.participants.has(participant.participantId)) {
        throw new AppError('VALIDATION', 'Duplicate participant in match', {
          participantId: participant.participantId,
        });
      }
      this.participants.set(participant.participantId, {
        role: participant.role,
        status: participant.status,
      });
    }
    // Роль назначает внешний слой (Шаг A3), но её корректность проверяется
    // сразу: ровно один Носитель — иначе «вычислить Носителя» невозможно.
    const carrierEntry = [...this.participants.entries()].find(([, value]) => value.role === 'carrier');
    if (carrierEntry === undefined) {
      throw new AppError('VALIDATION', 'Match must contain exactly one carrier', { carriers: 0 });
    }
    this.carrierId = carrierEntry[0];
    this.carrierStatus = carrierEntry[1].status;
    this.validateRoleTable();
  }

  // ------------------------------------------------------------------ lifecycle

  /** `lobby → floor_active`: старт партии на разгонном 1-м этаже. */
  start(nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requirePhase('lobby', 'start');
    if (this.participants.size < this.minPlayers) {
      throw new AppError('VALIDATION', 'Match has too few players to start', {
        players: this.participants.size,
        minPlayers: this.minPlayers,
      });
    }
    this.startedAtMs = nowMs;
    this.currentFloorIndex = 1;
    this.worldEpoch = WorldEpoch.parse(1);
    this.phase = 'floor_active';
    this.phaseStartedAtMs = nowMs;
    this.phaseDeadlineMs = nowMs + this.config.introFloorDurationMs;
    this.sterilizationDeadlineMs = null;
    this.pushTimeline('match_started', 'Партия началась');
    this.pushTimeline('floor_started', 'Начался этаж 1');
    this.emitPhaseCommands('floor_active');
    this.emitFloorIndexCommand();
    return this.finish(begin);
  }

  /** `floor_active → evacuation`: задачи этажа завершены, открывается эвакуация. */
  completeFloor(nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requirePhase('floor_active', 'completeFloor');
    this.phase = 'evacuation';
    this.phaseStartedAtMs = nowMs;
    this.phaseDeadlineMs = nowMs + this.config.evacuationWindowMs;
    this.sterilizationDeadlineMs = nowMs + this.config.sterilizationDurationMs;
    this.pushTimeline('evacuation_started', `Началась эвакуация с этажа ${this.currentFloorIndex}`);
    this.emitPhaseCommands('evacuation');
    return this.finish(begin);
  }

  /** Игрок дошёл до зоны шлюза; когда дошли все — стартует фаза шлюза. */
  markReachedAirlock(participantId: ParticipantId, nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requirePhase('evacuation', 'markReachedAirlock');
    this.requireActiveParticipant(participantId, 'markReachedAirlock');
    this.reachedAirlockParticipantIds.add(participantId);
    const allReached = this.activeParticipantIds().every((id) => this.reachedAirlockParticipantIds.has(id));
    if (allReached) this.enterAirlock(nowMs);
    return this.finish(begin);
  }

  /**
   * Тик автомата: проверяет дедлайны фаз.
   *
   * - `floor_active`: истёк лимит этажа → принудительная эвакуация;
   * - `evacuation`: истекло окно → опоздавшие в наблюдатели, остальные в шлюз;
   * - `airlock`: истёк таймер шлюза → голосование без большинства пропускается.
   */
  tick(nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    if (this.phase === 'floor_active' && this.phaseDeadlineMs !== null && nowMs >= this.phaseDeadlineMs) {
      this.completeFloor(nowMs);
    } else if (this.phase === 'evacuation' && this.phaseDeadlineMs !== null && nowMs >= this.phaseDeadlineMs) {
      this.closeEvacuation(nowMs);
    } else if (this.phase === 'airlock' && this.phaseDeadlineMs !== null && nowMs >= this.phaseDeadlineMs) {
      // Таймер шлюза истёк: голосование без большинства пропускается.
      this.resolveVote('skipped', null, nowMs);
    }
    return this.finish(begin);
  }

  /** Кнопка досрочной готовности в шлюзе. */
  setAirlockReady(participantId: ParticipantId, nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requirePhase('airlock', 'setAirlockReady');
    this.requireActiveParticipant(participantId, 'setAirlockReady');
    this.readyParticipantIds.add(participantId);
    const voteSettled = this.voteState.status !== 'open';
    const allReady = this.activeParticipantIds().every((id) => this.readyParticipantIds.has(id));
    if (voteSettled && allReady) this.advanceAfterAirlock(nowMs);
    return this.finish(begin);
  }

  /**
   * Голосование в шлюзе: `skip` или `eject` с целью.
   *
   * Публичный результат не содержит идентичности изгнанного — только факт
   * (`outcome`, `ejectedCount`); изгнанный получает приватное уведомление.
   */
  submitAirlockVote(participantId: ParticipantId, vote: V1AirlockVote, nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requirePhase('airlock', 'submitAirlockVote');
    this.requireActiveParticipant(participantId, 'submitAirlockVote');
    if (this.votes.has(participantId)) {
      throw new AppError('CONFLICT', 'Participant already voted in this airlock');
    }
    if (vote.action === 'eject') {
      const target = vote.targetParticipantId;
      if (target === undefined) {
        throw new AppError('VALIDATION', 'Eject vote requires a target participant');
      }
      this.requireActiveParticipant(target, 'submitAirlockVote');
      if (target === participantId) {
        throw new AppError('VALIDATION', 'Participant cannot vote to eject themselves');
      }
    }
    this.votes.set(participantId, vote);
    const tally = this.recomputeVoteState();
    const activeCount = this.activeParticipantIds().length;
    const remainingVoters = Math.max(0, activeCount - this.votes.size);
    if (tally.leaderId !== null && tally.leaderVotes >= this.voteState.threshold) {
      this.resolveVote('ejected', tally.leaderId, nowMs);
    } else if (
      tally.skipVotes >= this.voteState.threshold ||
      remainingVoters === 0 ||
      (tally.leaderVotes > 0 && tally.leaderVotes + remainingVoters < this.voteState.threshold)
    ) {
      this.resolveVote('skipped', null, nowMs);
    }
    return this.finish(begin);
  }

  /** Заражение шприца предателем: уменьшает число доступных чистых шприцов. */
  reportSyringeContaminated(nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    if (this.matchResult !== null) {
      return this.finish(begin);
    }
    this.contaminatedSyringes += 1;
    this.pushTimeline('syringe_contaminated', 'Шприц заражён');
    return this.finish(begin);
  }

  /** Доставка чистого шприца на финальный этаж (шаг к победе мирных). */
  reportCleanSyringeDelivered(nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requirePlayablePhase('reportCleanSyringeDelivered');
    if (this.currentFloorIndex !== this.config.totalFloors) {
      throw new AppError('CONFLICT', 'Clean syringes are delivered on the final floor only', {
        currentFloorIndex: this.currentFloorIndex,
        totalFloors: this.config.totalFloors,
      });
    }
    if (this.cleanSyringesDelivered >= 2) {
      throw new AppError('CONFLICT', 'All clean syringes are already delivered');
    }
    this.cleanSyringesDelivered += 1;
    this.pushTimeline('clean_syringe_delivered', 'Доставлен чистый шприц');
    return this.finish(begin);
  }

  /**
   * Инъекция: заражённый шприц обрывает цикл, чистый — победа мирных
   * (при двух доставленных чистых шприцах и цели-Носителе).
   */
  reportInjection(input: {
    readonly targetParticipantId: ParticipantId;
    readonly syringeState: 'clean' | 'contaminated';
    readonly nowMs: number;
  }): V1TransitionResult {
    const begin = this.begin(input.nowMs);
    this.requirePlayablePhase('reportInjection');
    if (input.syringeState === 'contaminated') {
      this.contaminatedSyringes += 1;
      this.pushTimeline('syringe_contaminated', 'Введён заражённый шприц');
      this.endMatch('civilians_lose', 'contaminated_syringe_injected', input.nowMs);
      return this.finish(begin);
    }
    const carrier = this.carrierId;
    if (carrier !== input.targetParticipantId) {
      throw new AppError('CONFLICT', 'The antidote can only be injected into the carrier');
    }
    if (this.cleanSyringesDelivered < 2) {
      throw new AppError('CONFLICT', 'Two clean syringes must be delivered before the injection', {
        cleanSyringesDelivered: this.cleanSyringesDelivered,
      });
    }
    this.pushTimeline('carrier_injected', 'Носитель обезврежен');
    this.endMatch('civilians_win', 'two_clean_syringes_delivered', input.nowMs);
    return this.finish(begin);
  }

  /** Серверная ошибка, делающая цель недостижимой (§9.1). */
  reportGoalUnreachable(nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requirePlayablePhase('reportGoalUnreachable');
    this.endMatch('civilians_lose', 'goal_unreachable', nowMs);
    return this.finish(begin);
  }

  /** Событие хронологии от приборов (Шаг A3): без технических полей. */
  reportTimelineEvent(kind: V1TimelineEventKind, summary: string, nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    if (this.matchResult !== null) {
      throw new AppError('CONFLICT', 'Match is already finished');
    }
    this.pushTimeline(kind, summary);
    return this.finish(begin);
  }

  /**
   * Наличие остаточной улики в скрытом слоте игрока.
   *
   * Приборы и инвентарь — Шаг A3; автомат только хранит факт и пересчитывает
   * безличное предупреждение датчика дезактивации.
   */
  setHiddenEvidence(participantId: ParticipantId, present: boolean, nowMs: number): V1TransitionResult {
    const begin = this.begin(nowMs);
    this.requireKnownParticipant(participantId, 'setHiddenEvidence');
    if (present) this.hiddenEvidence.add(participantId);
    else this.hiddenEvidence.delete(participantId);
    this.refreshDeactivationSensor(nowMs);
    return this.finish(begin);
  }

  /** Фиксация догадки в `postgame_guess` (при скрытых ролях). */
  submitGuess(
    participantId: ParticipantId,
    guess: Omit<V1PostgameGuess, 'submittedAtMs'>,
    nowMs: number,
  ): { readonly submitted: number } {
    this.begin(nowMs);
    this.requirePhase('postgame_guess', 'submitGuess');
    this.requireKnownParticipant(participantId, 'submitGuess');
    const parsed = V1PostgameGuessSchema.parse({
      ...(guess.carrierParticipantId === undefined ? {} : { carrierParticipantId: guess.carrierParticipantId }),
      ...(guess.traitorParticipantIds === undefined ? {} : { traitorParticipantIds: guess.traitorParticipantIds }),
      submittedAtMs: nowMs,
    });
    this.guesses.set(participantId, parsed);
    return { submitted: this.guesses.size };
  }

  /** `postgame_guess → postgame_reveal`: раскрытие ролей и хронология 4–6 событий. */
  reveal(nowMs: number): V1PostgameReveal {
    this.begin(nowMs);
    this.requirePhase('postgame_guess', 'reveal');
    // В фазе `postgame_guess` исход уже определён (его устанавливает
    // `endMatch`, который и переводит партию в эту фазу).
    const result = this.matchResult;
    if (result === null) {
      throw new AppError('CONFLICT', 'Match result is not determined yet');
    }
    const payload: V1PostgameReveal = {
      result,
      roles: this.participantList().map((participant) => ({
        participantId: participant.participantId,
        role: participant.role,
      })),
      timeline: this.buildTimeline(),
    };
    this.phase = 'postgame_reveal';
    this.phaseStartedAtMs = nowMs;
    this.phaseDeadlineMs = null;
    this.sterilizationDeadlineMs = null;
    this.emitPhaseCommands('postgame_reveal');
    return payload;
  }

  // ------------------------------------------------------------------ read models

  /** Лёгкие read-only геттеры для горячих путей без клонирования всего `V1MatchState`. */
  getPhase(): V1MatchPhase {
    return this.phase;
  }

  getCurrentFloorIndex(): number {
    return this.currentFloorIndex;
  }

  hasParticipant(participantId: ParticipantId): boolean {
    return this.participants.has(participantId);
  }

  getParticipantStatus(participantId: ParticipantId): V1ParticipantStatus | undefined {
    return this.participants.get(participantId)?.status;
  }

  getParticipantCount(): number {
    return this.participants.size;
  }

  hasReachedAirlock(participantId: ParticipantId): boolean {
    return this.reachedAirlockParticipantIds.has(participantId);
  }

  getReachedAirlockCount(): number {
    return this.reachedAirlockParticipantIds.size;
  }

  getActiveParticipantIds(): readonly ParticipantId[] {
    return this.activeParticipantIds();
  }

  forEachParticipant(visitor: (participantId: ParticipantId, status: V1ParticipantStatus) => void): void {
    for (const [participantId, value] of this.participants) {
      visitor(participantId, value.status);
    }
  }

  getState(): V1MatchState {
    return {
      matchId: this.matchId,
      phase: this.phase,
      config: this.config,
      currentFloorIndex: this.currentFloorIndex,
      totalFloors: this.config.totalFloors,
      worldEpoch: this.worldEpoch,
      coldRevision: this.coldRevision,
      participants: this.participantList(),
      activeParticipantIds: this.activeParticipantIds(),
      observerParticipantIds: [...this.participants.entries()]
        .filter(([, value]) => value.status === 'observer')
        .map(([id]) => id),
      readyParticipantIds: [...this.readyParticipantIds],
      reachedAirlockParticipantIds: [...this.reachedAirlockParticipantIds],
      vote: this.voteState,
      deactivationSensor: this.deactivationSensor,
      cleanSyringesIssued: this.cleanSyringesIssued,
      cleanSyringesDelivered: this.cleanSyringesDelivered,
      contaminatedSyringes: this.contaminatedSyringes,
      result: this.matchResult,
      guesses: [...this.guesses.values()],
      timeline: [...this.timeline],
      startedAtMs: this.startedAtMs,
      phaseStartedAtMs: this.phaseStartedAtMs,
      phaseDeadlineMs: this.phaseDeadlineMs,
      sterilizationDeadlineMs: this.sterilizationDeadlineMs,
    };
  }

  /** Публичная проекция: без идентификаторов участников, ролей и имён. */
  getPublicProjection(): V1MatchPublicProjection {
    const now = this.lastNowMs;
    const deadline = this.phaseDeadlineMs;
    const sterilization = this.sterilizationDeadlineMs;
    const active = this.activeParticipantIds().length;
    return {
      matchId: this.matchId,
      phase: this.phase,
      currentFloorIndex: this.currentFloorIndex,
      totalFloors: this.config.totalFloors,
      worldEpoch: this.worldEpoch,
      activePlayerCount: active,
      observerCount: this.participants.size - active,
      cleanSyringesAvailable: this.cleanSyringesAvailable(),
      cleanSyringesDelivered: this.cleanSyringesDelivered,
      evacuationRemainingMs: this.phase === 'evacuation' && deadline !== null ? Math.max(0, deadline - now) : null,
      sterilizationRemainingMs:
        this.phase === 'evacuation' && sterilization !== null ? Math.max(0, sterilization - now) : null,
      airlock: this.phase === 'airlock' ? this.airlockState(now) : null,
      result: this.matchResult,
      ended: this.matchResult !== null,
    };
  }

  /** Состояние шлюза для публичной проекции (без имён и ролей). */
  private airlockState(nowMs: number): V1AirlockState {
    return {
      phase: 'airlock',
      remainingMs: Math.max(0, this.airlockDeadlineMs - nowMs),
      earlyReadyRequested: this.readyParticipantIds.size > 0,
      vote: this.voteState,
      deactivationSensor: this.deactivationSensor,
    };
  }

  /** Забирает накопленные COLD-команды (для записи и доставки в HOT). */
  drainColdCommands(): readonly ColdToHotCommand[] {
    const commands = [...this.pendingCommands];
    this.pendingCommands.length = 0;
    return commands;
  }

  /** Текущий этаж: манифест и поколение мира для wiring-слоя. */
  getCurrentFloor(): V1MatchFloor | null {
    return this.floors.find((floor) => floor.floorIndex === this.currentFloorIndex) ?? null;
  }

  // ------------------------------------------------------------------ internals

  private begin(nowMs: number): { readonly previousPhase: V1MatchPhase; readonly commandMark: number } {
    this.lastNowMs = nowMs;
    this.operationObserversAdded = [];
    this.operationEjected = null;
    this.operationVoteResult = null;
    return { previousPhase: this.phase, commandMark: this.pendingCommands.length };
  }

  private finish(begin: { readonly previousPhase: V1MatchPhase; readonly commandMark: number }): V1TransitionResult {
    return {
      phase: this.phase,
      previousPhase: begin.previousPhase,
      phaseChanged: this.phase !== begin.previousPhase,
      commands: [...this.pendingCommands.slice(begin.commandMark)],
      observersAdded: [...this.operationObserversAdded],
      ejectedParticipantId: this.operationEjected,
      voteResult: this.operationVoteResult,
      result: this.matchResult,
    };
  }

  private requirePhase(expected: V1MatchPhase, operation: string): void {
    if (this.phase !== expected) {
      throw new AppError('CONFLICT', `Operation ${operation} is not allowed in phase ${this.phase}`, {
        operation,
        expectedPhase: expected,
        actualPhase: this.phase,
      });
    }
  }

  private requirePlayablePhase(operation: string): void {
    if (this.matchResult !== null) {
      throw new AppError('CONFLICT', `Operation ${operation} is not allowed after the match ended`);
    }
    if (this.phase !== 'floor_active' && this.phase !== 'evacuation' && this.phase !== 'airlock') {
      throw new AppError('CONFLICT', `Operation ${operation} is not allowed in phase ${this.phase}`, {
        operation,
        actualPhase: this.phase,
      });
    }
  }

  private requireKnownParticipant(participantId: ParticipantId, operation: string): void {
    if (!this.participants.has(participantId)) {
      throw new AppError('VALIDATION', `Unknown participant in ${operation}`, { participantId });
    }
  }

  private requireActiveParticipant(participantId: ParticipantId, operation: string): void {
    this.requireKnownParticipant(participantId, operation);
    const participant = this.participants.get(participantId);
    if (participant === undefined || participant.status !== 'active') {
      throw new AppError('CONFLICT', `Participant is not an active player in ${operation}`, {
        participantId,
        operation,
      });
    }
  }

  /**
   * Проверка ролевого состава: 1–2 Предателя, не более 2 Детективов.
   *
   * Носитель проверяется в конструкторе: ровно один Носитель — иначе сама
   * постановка задачи «вычислить Носителя» теряет смысл.
   */
  private validateRoleTable(): void {
    const roles: V1Role[] = [...this.participants.values()].map((participant) => participant.role);
    const detectives = roles.filter((role) => role === 'detective').length;
    const traitors = roles.filter((role) => role === 'traitor').length;
    const civilians = roles.filter((role) => role === 'civilian').length;
    if (detectives > 2 || traitors > 2 || civilians > 16) {
      throw new AppError('VALIDATION', 'Role table exceeds the prototype limits', {
        detectives,
        traitors,
        civilians,
      });
    }
  }

  private participantList(): readonly V1MatchParticipant[] {
    return [...this.participants.entries()].map(([participantId, value]) => ({
      participantId,
      role: value.role,
      status: value.status,
    }));
  }

  private activeParticipantIds(): readonly ParticipantId[] {
    return [...this.participants.entries()].filter(([, value]) => value.status === 'active').map(([id]) => id);
  }

  private cleanSyringesAvailable(): number {
    return Math.max(0, this.cleanSyringesIssued - this.contaminatedSyringes);
  }

  private enterAirlock(nowMs: number): void {
    this.phase = 'airlock';
    this.phaseStartedAtMs = nowMs;
    this.phaseDeadlineMs = nowMs + this.config.airlockDurationMs;
    this.airlockDeadlineMs = this.phaseDeadlineMs;
    this.sterilizationDeadlineMs = null;
    this.readyParticipantIds.clear();
    this.votes.clear();
    this.reachedAirlockParticipantIds.clear();
    this.voteState = {
      status: 'not_started',
      action: null,
      votesFor: 0,
      votesAgainst: 0,
      threshold: this.voteThreshold(),
    };
    this.refreshDeactivationSensor(nowMs);
    this.emitPhaseCommands('airlock');
  }

  /** Окно эвакуации закрылось: опоздавшие — в наблюдатели, остальные — в шлюз. */
  private closeEvacuation(nowMs: number): void {
    const late = this.activeParticipantIds().filter((id) => !this.reachedAirlockParticipantIds.has(id));
    for (const participantId of late) this.setParticipantStatus(participantId, 'observer');
    this.operationObserversAdded = [...late];
    if (late.length > 0) {
      this.pushTimeline('player_ejected', 'Участник не успел к шлюзу и переведён в наблюдатели');
    }
    if (!this.evaluateEndConditions(nowMs)) this.enterAirlock(nowMs);
  }

  private voteThreshold(): number {
    const active = this.activeParticipantIds().length;
    return Math.max(1, Math.floor(active / 2) + 1);
  }

  private recomputeVoteState(): {
    readonly leaderId: ParticipantId | null;
    readonly leaderVotes: number;
    readonly skipVotes: number;
  } {
    const ejectCounts = new Map<ParticipantId, number>();
    let skipVotes = 0;
    for (const vote of this.votes.values()) {
      if (vote.action === 'skip') {
        skipVotes += 1;
      } else if (vote.action === 'eject' && vote.targetParticipantId !== undefined) {
        ejectCounts.set(vote.targetParticipantId, (ejectCounts.get(vote.targetParticipantId) ?? 0) + 1);
      }
    }
    let leaderId: ParticipantId | null = null;
    let leaderVotes = 0;
    for (const [targetId, count] of ejectCounts) {
      if (count > leaderVotes) {
        leaderVotes = count;
        leaderId = targetId;
      }
    }
    this.voteState = {
      status: 'open',
      action: null,
      votesFor: leaderVotes,
      votesAgainst: skipVotes,
      threshold: this.voteThreshold(),
    };
    return { leaderId, leaderVotes, skipVotes };
  }

  private resolveVote(outcome: 'ejected' | 'skipped', target: ParticipantId | null, nowMs: number): void {
    this.voteState = {
      status: 'resolved',
      action: outcome === 'ejected' ? 'eject' : 'skip',
      votesFor: this.voteState.votesFor,
      votesAgainst: this.voteState.votesAgainst,
      threshold: this.voteState.threshold,
    };
    this.operationVoteResult = {
      outcome: outcome === 'ejected' ? 'ejected' : 'skipped',
      ejectedCount: outcome === 'ejected' ? 1 : 0,
    };
    if (outcome === 'ejected' && target !== null) {
      this.setParticipantStatus(target, 'observer');
      this.operationEjected = target;
      this.pushTimeline('player_ejected', 'Участник изгнан по итогам голосования в шлюзе');
    }
    if (!this.evaluateEndConditions(nowMs)) this.advanceAfterAirlock(nowMs);
  }

  /** Переход к следующему этажу либо завершение партии. */
  private advanceAfterAirlock(nowMs: number): void {
    // Условия окончания проверяются и здесь: к последнему шлюзу предатели
    // могли быть изгнаны раньше, а чистые шприцы появились только на выходе
    // из 1-го шлюза.
    if (this.evaluateEndConditions(nowMs)) return;
    if (this.currentFloorIndex < this.config.totalFloors) {
      const previousFloor = this.currentFloorIndex;
      this.currentFloorIndex += 1;
      this.worldEpoch = WorldEpoch.parse(this.worldEpoch + 1);
      this.phase = 'floor_active';
      this.phaseStartedAtMs = nowMs;
      this.phaseDeadlineMs = nowMs + this.config.standardFloorDurationMs;
      this.airlockDeadlineMs = 0;
      this.sterilizationDeadlineMs = null;
      this.readyParticipantIds.clear();
      this.votes.clear();
      this.reachedAirlockParticipantIds.clear();
      this.voteState = {
        status: 'not_started',
        action: null,
        votesFor: 0,
        votesAgainst: 0,
        threshold: this.voteThreshold(),
      };
      this.pushTimeline('floor_started', `Начался этаж ${this.currentFloorIndex}`);
      // Шприцы появляются в мире на выходе из 1-го шлюза (§7.4).
      if (previousFloor === 1) {
        this.cleanSyringesIssued = 2;
        this.pushTimeline('clean_syringes_issued', 'На выходе из 1-го шлюза выданы 2 чистых шприца');
      }
      this.emitPhaseCommands('floor_active');
      this.emitFloorIndexCommand();
      return;
    }
    this.endMatch('civilians_lose', 'floors_exhausted', nowMs);
  }

  /**
   * Проверка условий окончания.
   *
   * 1. Носитель выбыл — немедленный обрыв цикла.
   * 2. Все осознанные предатели выбыли и в игре есть чистые шприцы — победа.
   */
  private evaluateEndConditions(nowMs: number): boolean {
    if (this.carrierStatus !== 'active') {
      this.endMatch('civilians_lose', 'carrier_ejected', nowMs);
      return true;
    }
    const traitors = [...this.participants.entries()].filter(([, value]) => value.role === 'traitor');
    const allTraitorsOut = traitors.length > 0 && traitors.every(([, value]) => value.status !== 'active');
    if (allTraitorsOut && this.cleanSyringesAvailable() > 0) {
      this.endMatch('civilians_win', 'all_traitors_ejected', nowMs);
      return true;
    }
    return false;
  }

  private endMatch(outcome: 'civilians_win' | 'civilians_lose', reason: V1MatchResult['reason'], nowMs: number): void {
    this.matchResult = {
      outcome,
      reason,
      cleanSyringesDelivered: this.cleanSyringesDelivered,
    };
    this.phase = 'postgame_guess';
    this.phaseStartedAtMs = nowMs;
    this.phaseDeadlineMs = null;
    this.airlockDeadlineMs = 0;
    this.sterilizationDeadlineMs = null;
    this.pushTimeline('match_ended', 'Партия завершена');
    this.emitPhaseCommands('postgame_guess');
  }

  private setParticipantStatus(participantId: ParticipantId, status: V1ParticipantStatus): void {
    // Участник гарантированно есть: вызывающие места берут id из карты.
    const participant = this.participants.get(participantId)!;
    this.participants.set(participantId, { ...participant, status });
    if (participantId === this.carrierId) this.carrierStatus = status;
  }

  private refreshDeactivationSensor(nowMs: number): void {
    // Датчик дезактивации работает **в шлюзе** (§8.4): вне шлюза он не выдаёт
    // предупреждение даже если улика есть.
    const detected = this.phase === 'airlock' && this.activeParticipantIds().some((id) => this.hiddenEvidence.has(id));
    if (detected && !this.deactivationSensor.evidenceDetected) {
      this.pushTimeline('deactivation_detected', 'Датчик дезактивации: обнаружена остаточная улика');
    }
    this.deactivationSensor = { evidenceDetected: detected };
    this.lastNowMs = nowMs;
  }

  private pushTimeline(kind: V1TimelineEventKind, summary: string): void {
    this.timeline.push({
      timestampMs: this.lastNowMs,
      kind,
      summary,
    });
  }

  /** Хронология до 6 событий: при > 6 сохраняются первые четыре и два последних. */
  private buildTimeline(): V1TimelineEvent[] {
    const events = [...this.timeline];
    if (events.length <= 6) return events;
    return [...events.slice(0, 4), ...events.slice(events.length - 2)];
  }

  private pushPendingCommand(command: ColdToHotCommand): void {
    const MAX_PENDING_COMMANDS = 512;
    this.pendingCommands.push(command);
    if (this.pendingCommands.length > MAX_PENDING_COMMANDS) {
      this.pendingCommands.splice(0, this.pendingCommands.length - MAX_PENDING_COMMANDS);
    }
  }

  private emitPhaseCommands(phase: V1MatchPhase): void {
    for (const participantId of this.activeParticipantIds()) {
      this.coldRevision += 1;
      this.pushPendingCommand(
        ColdToHotCommandSchema.parse({
          schemaVersion: 1,
          commandId: CommandId.parse(this.idGenerator()),
          matchId: this.matchId,
          revision: this.coldRevision,
          worldEpoch: this.worldEpoch,
          type: 'prototype.runtime.fact',
          target: { participantId },
          payload: { key: 'prototype.match.phase', value: phase },
        }),
      );
    }
  }

  private emitFloorIndexCommand(): void {
    for (const participantId of this.activeParticipantIds()) {
      this.coldRevision += 1;
      this.pushPendingCommand(
        ColdToHotCommandSchema.parse({
          schemaVersion: 1,
          commandId: CommandId.parse(this.idGenerator()),
          matchId: this.matchId,
          revision: this.coldRevision,
          worldEpoch: this.worldEpoch,
          type: 'prototype.runtime.fact',
          target: { participantId },
          payload: { key: 'prototype.match.floorIndex', value: this.currentFloorIndex },
        }),
      );
    }
  }
}
