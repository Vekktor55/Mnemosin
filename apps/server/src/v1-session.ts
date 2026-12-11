import {
  MatchId,
  ParticipantId,
  WorldEpoch,
  SimulationTick,
  EventId,
  EventSequence,
  FloorId,
  ObjectId,
} from '@mnemosin/contracts';

import {
  V1MatchPhaseSchema,
  V1MatchConfigSchema,
  V1AirlockStateSchema,
  V1AirlockVoteStateSchema,
  V1AirlockVoteResultSchema,
  V1EjectionNoticeSchema,
  V1MatchEndReasonSchema,
  V1MatchResultSchema,
  V1PostgameGuessSchema,
  V1PostgameRevealSchema,
  V1DeactivationSensorSchema,
  V1TimelineEventKindSchema,
  V1TimelineEventSchema,
  V1MatchConfig,
  V1AirlockState,
  V1AirlockVoteState,
  V1AirlockVoteResult,
  V1EjectionNotice,
  V1MatchEndReason,
  V1MatchResult,
  V1PostgameGuess,
  V1PostgameReveal,
  V1DeactivationSensor,
  V1TimelineEvent,
  V1MatchPhase,
  V1AirlockVoteCommand,
  V1PostgameGuessCommand,
  V1AirlockReadyCommand,
  V1AirlockVoteCommand,
  V1PostgameGuessCommand,
} from '@mnemosin/contracts';

import {
  V1RoleSchema,
  V1RoleTableSchema,
  V1RoleStateSchema,
  V1DetectiveScanStateSchema,
  V1DetectiveScanResultSchema,
  V1ScanTargetNotificationSchema,
} from '@mnemosin/contracts';

import {
  V1ActiveSlotSchema,
  V1HiddenSlotSchema,
  V1InventorySchema,
  V1SyringeStateSchema,
  V1NeutralizerStateSchema,
  V1ItemTransferStateSchema,
  V1SyringeContaminationSchema,
  V1SyringeSymptomSchema,
} from '@mnemosin/contracts';

import {
  V1GeneratorStateSchema,
  V1PurifierStateSchema,
  V1TrashBinEventSchema,
  V1ProtocolCardSchema,
  V1TerminalZoneSummarySchema,
  V1TerminalLogEntrySchema,
  V1TerminalSummarySchema,
  V1TerminalEventKindSchema,
  V1TerminalEventKind,
  V1TerminalLogEntry,
  V1TerminalSummary,
} from '@mnemosin/contracts';

import {
  PerceptionDistortionFlagSchema,
  V1PerceptionDistortionEventSchema,
  PerceptionDistortionFlag,
  V1PerceptionDistortionEvent,
  PerceptionDistortionKind,
  V1TerminalOutputFilter,
  V1HoldLabelFilter,
} from '@mnemosin/contracts';

import {
  V1MatchPhaseSchema,
  V1MatchConfigSchema,
  V1AirlockStateSchema,
  V1AirlockVoteStateSchema,
  V1AirlockVoteResultSchema,
  V1EjectionNoticeSchema,
  V1MatchEndReasonSchema,
  V1MatchResultSchema,
  V1PostgameGuessSchema,
  V1PostgameRevealSchema,
  V1DeactivationSensorSchema,
  V1TimelineEventKindSchema,
  V1TimelineEventSchema,
  V1MatchConfig,
  V1AirlockState,
  V1AirlockVoteState,
  V1AirlockVoteResult,
  V1EjectionNotice,
  V1MatchEndReason,
  V1MatchResult,
  V1PostgameGuess,
  V1PostgameReveal,
  V1DeactivationSensor,
  V1TimelineEvent,
  V1MatchPhase,
} from '@mnemosin/contracts';

import { V1MatchLifecycle, V1MatchLifecycleDeps } from '@mnemosin/core';
import { V1Mechanics, V1MechanicsConfig } from '@mnemosin/core';
import { V1Perception, V1PerceptionConfig } from '@mnemosin/core';
import { V1Projections } from '@mnemosin/core';

import { PerceptionDistortionFlagSchema, V1PerceptionDistortionEventSchema } from '@mnemosin/contracts';
import { V1ClientPayloadSchemas, V1ServerPayloadSchemas } from '@mnemosin/contracts';

import { randomUUID } from 'crypto';

/**
 * V1 Session Coordinator - координирует v1-матч на сервере.
 * Связывает V1MatchLifecycle (A2), V1Mechanics (A3), V1Perception (A4) и V1Projections (A4).
 * Обрабатывает входящие v1-команды, управляет таймерами, рассылает приватные проекции.
 */

export interface V1SessionConfig {
  readonly matchId: string;
  readonly worldEpoch: number;
  readonly config: V1MatchConfig;
  readonly players: readonly V1SessionPlayer[];
  readonly floorPack: any; // FloorManifest / SpatialWorldPack
  readonly rng: () => number;
  readonly now: () => number;
}

export interface V1SessionPlayer {
  readonly participantId: string;
  readonly actorId: string;
  readonly isGM: boolean;
  readonly initialRole: 'civilian' | 'detective' | 'carrier' | 'traitor';
}

export interface V1SessionState {
  readonly matchId: string;
  readonly worldEpoch: number;
  readonly phase: 'lobby' | 'floor_active' | 'evacuation' | 'airlock' | 'postgame_guess' | 'postgame_reveal';
  readonly currentFloorIndex: number;
  readonly totalFloors: number;
  readonly startedAt: number | null;
  readonly completedAt: number | null;
  readonly revision: number;
}

export interface V1SessionDeps {
  readonly lifecycle: V1MatchLifecycle;
  readonly mechanics: any; // V1Mechanics
  readonly perception: any; // V1Perception
  readonly projections: any; // V1Projections
}

export interface V1CommandEnvelope {
  readonly type: string;
  readonly payload: any;
  readonly participantId: string;
  readonly matchId: string;
}

export interface V1EventEnvelope {
  readonly type: string;
  readonly payload: any;
}

export class V1Session {
  private readonly config: V1SessionConfig;
  private readonly deps: V1SessionDeps;
  private readonly connections = new Map<string, V1Connection>(); // participantId -> connection
  private state: V1SessionState;
  private tickInterval: ReturnType<typeof setInterval> | null = null;
  private airlockTimer: ReturnType<typeof setTimeout> | null = null;
  private sterilizationTimer: ReturnType<typeof setTimeout> | null = null;
  private evacuationTimer: ReturnType<typeof setTimeout> | null = null;
  private floorTimer: ReturnType<typeof setTimeout> | null = null;
  private postgameTimer: ReturnType<typeof setTimeout> | null = null;

  constructor(config: V1SessionConfig, deps: V1SessionDeps) {
    this.config = config;
    this.deps = deps;
    this.state = {
      matchId: config.matchId,
      worldEpoch: config.worldEpoch,
      phase: 'lobby',
      currentFloorIndex: 1,
      totalFloors: config.config.totalFloors,
      startedAt: null,
      completedAt: null,
      revision: 0,
    };
  }

  /** Добавить подключение игрока */
  addConnection(participantId: string, send: (event: any) => void, close: () => void): void {
    const player = this.config.players.find(p => p.participantId === participantId);
    if (!player) throw new Error(`Player ${participantId} not found in session`);

    this.connections.set(participantId, {
      participantId,
      send,
      close,
      isReady: false,
      hasAcknowledgedKeyframe: false,
      lastAckSequence: 0,
    });
  }

  /** Удалить подключение игрока */
  removeConnection(participantId: string): void {
    this.connections.delete(participantId);
  }

  /** Запустить матч */
  async start(): Promise<void> {
    if (this.state.phase !== 'lobby') {
      throw new Error('Match already started');
    }

    // Проверить минимальное количество игроков (6+)
    const activePlayers = this.config.players.filter(p => !p.isGM);
    if (activePlayers.length < 6) {
      throw new Error('Not enough players to start match (minimum 6)');
    }

    this.state.phase = 'floor_active';
    this.state.startedAt = this.config.now();
    this.state.currentFloorIndex = 1;

    // Запустить таймер этажа (разгонный 1-й этаж или обычный)
    this.startFloorTimer();

    // Инициализировать v1 механики
    await this.initializeV1Mechanics();

    // Рассылать state snapshot всем подключениям
    this.broadcastState();
  }

  /** Инициализировать v1 механики (A3/A4) */
  private async initializeV1Mechanics(): Promise<void> {
    // Настроить v1 mechanics с конфигом
    // Настроить perception с фильтрами
    // Инициализировать projections
  }

  /** Запустить таймер этажа */
  private startFloorTimer(): void {
    const config = this.config.config;
    const isIntroFloor = this.state.currentFloorIndex === 1;
    const durationMs = isIntroFloor
      ? config.introFloorDurationMs
      : config.standardFloorDurationMs;

    this.floorTimer = setTimeout(() => {
      this.onFloorTimerExpired();
    }, durationMs);
  }

  /** Таймер этажа истёк - переход к эвакуации */
  private onFloorTimerExpired(): void {
    if (this.state.phase !== 'floor_active') return;

    this.state.phase = 'evacuation';
    this.broadcastState();

    // Запустить таймер стерилизации/эвакуации
    const config = this.config.config;
    this.sterilizationTimer = setTimeout(() => {
      this.onSterilizationComplete();
    }, this.config.config.sterilizationDurationMs);

    this.evacuationTimer = setTimeout(() => {
      this.onEvacuationComplete();
    }, this.config.config.evacuationWindowMs);
  }

  /** Стерилизация завершена - зафиксировать состояние */
  private onSterilizationComplete(): void {
    // Сервер зафиксировал состояние для keyframe
  }

  /** Эвакуация завершена - игроки не успевшие в шлюз становятся наблюдателями */
  private onEvacuationComplete(): void {
    // Игроки не в шлюзе -> наблюдатели
    this.transitionToAirlock();
  }

  /** Переход к шлюзу */
  private transitionToAirlock(): void {
    this.state.phase = 'airlock';
    this.broadcastState();

    const config = this.config.config;
    this.airlockTimer = setTimeout(() => {
      this.onAirlockTimerExpired();
    }, config.airlockDurationMs);
  }

  /** Таймер шлюза истёк */
  private onAirlockTimerExpired(): void {
    // Автоматически пропустить голосование
    this.resolveAirlockVote('skip');
  }

  /** Игрок нажал "Готов" в шлюзе */
  setAirlockReady(participantId: string): void {
    // Реализация в handleCommand
  }

  /** Игрок проголосовал в шлюзе */
  submitAirlockVote(participantId: string, action: 'skip' | 'eject', targetParticipantId?: string): void {
    // Реализация в handleCommand
  }

  /** Обработать результат голосования */
  private resolveAirlockVote(action: 'skip' | 'eject', targetParticipantId?: string): void {
    // Подсчёт голосов, проверка кворума
    // Если eject - проверить, не Носитель ли изгнан
    // Переход к следующему этажу или финал
  }

  /** Зарегистрировать готовность игрока в шлюзе */
  private handleAirlockReady(participantId: string): void {
    // Пометить игрока как готового
  }

  /** Обработать голос игрока в шлюзе */
  private handleAirlockVote(participantId: string, action: 'skip' | 'eject', targetParticipantId?: string): void {
    // Зарегистрировать голос
  }

  /** Игрок доставил чистый шприц на финальном этаже */
  reportCleanSyringeDelivered(participantId: string): void {
    // Увеличить счетчик доставленных шприцев
  }

  /** Игрок ввёл шприц цели */
  reportInjection(participantId: string, targetParticipantId: string, syringeState: any): void {
    // Проверить, чистый ли шприц, если заражённый - мгновенный обрыв (поражение)
  }

  /** Цель недостижима (игроки сдались/провалили) */
  reportGoalUnreachable(): void {
    // Мгновенный обрыв, победа предателей
  }

  /** Зафиксировать событие в хронологии */
  recordTimelineEvent(event: any): void {
    // Добавить в хронологию матча
  }

  /** Игрок установил/сбросил улику в скрытом слоте */
  setHiddenEvidence(participantId: string, hasEvidence: boolean): void {
    // Обновить скрытый слот
  }

  /** Игрок зафиксировал догадку на postgame_guess */
  submitGuess(participantId: string, guess: any): void {
    // Зафиксировать догадку
  }

  /** Раскрытие ролей и хронологии (postgame_reveal) */
  reveal(): void {
    // Переход в postgame_reveal, рассылка раскрытия
  }

  /** Обработать входящую v1-команду от клиента */
  async handleCommand(envelope: any, participantId: string): Promise<void> {
    const { type, payload } = envelope;

    switch (envelope.type) {
      case 'scene:hold:start':
        await this.handleHoldStart(payload, participantId);
        break;
      case 'scene:hold:cancel':
        await this.handleHoldCancel(payload, participantId);
        break;
      case 'scene:item:pickup':
        await this.handleItemPickup(payload, participantId);
        break;
      case 'scene:item:transfer':
        await this.handleItemTransfer(payload, participantId);
        break;
      case 'scene:item:insert':
        await this.handleItemInsert(payload, participantId);
        break;
      case 'scene:scan:start':
        await this.handleScanStart(payload, participantId);
        break;
      case 'scene:terminal:read':
        await this.handleTerminalRead(payload, participantId);
        break;
      case 'match:airlock:ready':
        await this.handleAirlockReady(payload, participantId);
        break;
      case 'match:airlock:vote':
        await this.handleAirlockVote(payload, participantId);
        break;
      case 'match:postgame:guess':
        await this.handlePostgameGuess(payload, participantId);
        break;
      default:
        // Неизвестная команда - игнорировать или ошибку
        break;
    }
  }

  // Обработчики команд
  private async handleHoldStart(payload: any, participantId: string): Promise<void> {
    // Валидация: есть ли у игрока доступ к якорю, есть ли кулдаун и т.д.
    // Запуск удержания в V1Mechanics
  }

  private async handleHoldCancel(payload: any, participantId: string): Promise<void> {
    // Отмена удержания
  }

  private async handleItemPickup(payload: any, participantId: string): Promise<void> {
    // Подбор предмета
  }

  private async handleItemTransfer(payload: any, participantId: string): Promise<void> {
    // Передача предмета другому игроку
  }

  private async handleItemInsert(payload: any, participantId: string): Promise<void> {
    // Вставка предмета в якорь (шприц в очистку, ключ в кейпад)
  }

  private async handleScanStart(payload: any, participantId: string): Promise<void> {
    // Контактная проверка Детектива
  }

  private async handleTerminalRead(payload: any, participantId: string): Promise<void> {
    // Чтение терминала / карточки протокола
  }

  private async handleAirlockReady(payload: any, participantId: string): Promise<void> {
    // Игрок нажал "Готов" в шлюзе
  }

  private async handleAirlockVote(payload: any, participantId: string): Promise<void> {
    // Голосование в шлюзе
  }

  private async handlePostgameGuess(payload: any, participantId: string): Promise<void> {
    // Догадка игрока на postgame_guess
  }

  /** Рассылка обновления состояния всем подключениям */
  broadcastState(): void {
    const publicView = this.buildPublicView();
    const now = this.getNow();

    for (const [participantId, conn] of this.connections) {
      if (!conn.isReady) continue;

      // Публичная проекция для всех
      conn.send({
        type: 'v1:state',
        payload: publicView,
      });

      // Приватная проекция для конкретного игрока
      const playerView = this.buildPlayerView(participantId);
      if (playerView) {
        conn.send({
          type: 'v1:playerView',
          payload: playerView,
        });
      }

      // Observer view для наблюдателей
      const observerView = this.buildObserverView(participantId);
      if (observerView) {
        conn.send({
          type: 'v1:observerView',
          payload: observerView,
        });
      }
    }
  }

  /** Построить публичную проекцию (для всех) */
  private buildPublicView(): any {
    return {
      phase: this.state.phase,
      currentFloorIndex: this.state.currentFloorIndex,
      totalFloors: this.state.totalFloors,
      matchResult: this.state.completedAt ? 'completed' : null,
      // Публичные данные этажа, таймеры, шлюз и т.д.
    };
  }

  /** Построить приватную проекцию для конкретного игрока */
  private buildPlayerView(participantId: string): any {
    // Роль, инвентарь, симптомы, флаги искажений, результаты проверок Детектива
    return null; // TODO
  }

  /** Построить проекцию для наблюдателя */
  private buildObserverView(participantId: string): any {
    // Полный доступ к скрытым данным (для Observer/Developer)
    return null; // TODO
  }

  /** Получить текущее время */
  private getNow(): number {
    return this.config.now();
  }

  /** Получить состояние сессии */
  getState(): V1SessionState {
    return { ...this.state };
  }

  /** Остановить сессию */
  stop(): void {
    if (this.tickInterval) clearInterval(this.tickInterval);
    if (this.floorTimer) clearTimeout(this.floorTimer);
    if (this.airlockTimer) clearTimeout(this.airlockTimer);
    if (this.sterilizationTimer) clearTimeout(this.sterilizationTimer);
    if (this.evacuationTimer) clearTimeout(this.evacuationTimer);
    if (this.floorTimer) clearTimeout(this.floorTimer);
    if (this.postgameTimer) clearTimeout(this.postgameTimer);

    for (const conn of this.connections.values()) {
      conn.close();
    }
    this.connections.clear();
  }
}

interface V1Connection {
  readonly participantId: string;
  readonly send: (event: any) => void;
  readonly close: () => void;
  isReady: boolean;
  hasAcknowledgedKeyframe: boolean;
  lastAckSequence: number;
}