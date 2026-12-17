import type {
  FloorManifest,
  ParticipantId,
  V1HoldKind,
  V1TerminalEventKind,
  V1TerminalSummary,
  V1TimelineEventKind,
} from '@mnemosin/contracts';

import type { V1MatchLifecycle } from '../match/lifecycle.js';
import {
  appendTerminalEvent,
  buildTerminalSummary,
  generatorPowered,
  generatorStateFor,
  interactWithTrashBin,
  repairGenerator,
  sabotageGenerator,
  tickGeneratorCooldown,
} from './devices.js';
import {
  acceptTransfer,
  contaminateSyringe,
  emptyInventory,
  issueCleanSyringes,
  loadPurifier,
  pickupItem,
  rejectTransfer,
  requestTransfer,
  spawnNeutralizers,
  tickPurifier,
  tickSyringeSymptoms,
} from './inventory.js';
import {
  advanceRoleAwareness,
  resetScanCountersForFloor,
  startDetectiveScan,
  tickDetectiveScans,
  tickScanCooldowns,
} from './roles.js';
import {
  advanceTaskProgress,
  checkTaskAvailability,
  completeTask,
  findTask,
  insertTaskItem,
  readAnchor,
  startTaskHold,
  submitKeypadSequence,
} from './tasks.js';
import type {
  V1HoldLabelFilter,
  V1HoldOutcomeResolver,
  V1HoldValidator,
  V1ItemOperationResult,
  V1LocalAudioEvent,
  V1MechanicsConfig,
  V1MechanicsDeps,
  V1MechanicsPlayer,
  V1MechanicsWorldState,
  V1PublicHoldState,
  V1ScanCompletion,
  V1TerminalOutputFilter,
} from './types.js';

/**
 * Фасад серверной доменной логики прототипа v1 (Шаг A3).
 *
 * СОСТАВ МОДУЛЯ. Роли и амнезия (`roles.ts`), инвентарь и шприцы
 * (`inventory.ts`), приборы (`devices.ts`), движок задач (`tasks.ts`) и этот
 * фасад, который связывает их с автоматом цикла матча A2.
 *
 * ЧИСТОТА ЯДРА (D296/D297). Здесь нет ни Fastify, ни WebSocket, ни SQLite,
 * ни PixiJS, ни часов, ни `Math.random()`: время приходит аргументом
 * (`nowMs`), а источники идентификаторов и ролей инжектируются.
 *
 * ПРИВАТНОСТЬ. Публичные проекции (сводка терминала, состояние удержания)
 * **не содержат** ни имён, ни `playerId`, ни ролей. Вид удержания известен
 * только серверу: ремонт и саботаж генератора, проверка урны и сброс улики,
 * реальная задача и Fake Task выглядят снаружи одинаково.
 */
export class V1Mechanics {
  private readonly lifecycle: V1MatchLifecycle;
  private readonly floors: readonly FloorManifest[];
  private readonly config: V1MechanicsConfig;
  private readonly idGenerator: () => string;
  private readonly world: V1MechanicsWorldState;
  private readonly scanCompletions: V1ScanCompletion[] = [];
  private terminalFilter: V1TerminalOutputFilter | null = null;
  private holdLabelFilter: V1HoldLabelFilter | null = null;
  private holdValidator: V1HoldValidator | null = null;
  private holdOutcomeResolver: V1HoldOutcomeResolver | null = null;
  private lastTickMs = 0;

  constructor(deps: V1MechanicsDeps) {
    this.lifecycle = deps.lifecycle;
    this.floors = deps.floors;
    this.config = deps.config;
    this.idGenerator = deps.idGenerator;

    const players = new Map<ParticipantId, V1MechanicsPlayer>();
    for (const player of deps.players) {
      players.set(player.participantId, {
        participantId: player.participantId,
        role: player.role,
        status: 'active',
        position: player.position,
        inventory: emptyInventory(),
        // Предатель знает свою роль со старта; остальные узнают позже.
        roleKnown: player.role === 'traitor',
        roleRevealedAtFloorIndex: player.role === 'traitor' ? 1 : null,
        symptomsActive: false,
      });
    }

    const firstManifest = deps.floors[0];
    const generatorAnchor =
      firstManifest?.anchors.find((anchor) => anchor.kind === 'generator')?.anchorId ?? 'generator';
    const purifierAnchor = firstManifest?.anchors.find((anchor) => anchor.kind === 'purifier')?.anchorId ?? 'purifier';

    this.world = {
      players,
      syringes: new Map(),
      neutralizers: new Map(),
      generator: generatorStateFor(generatorAnchor, deps.config),
      purifier: {
        anchorId: purifierAnchor,
        status: 'idle',
        loadedSyringeId: null,
        loadedNeutralizerId: null,
        progressMs: 0,
        requiredDurationMs: deps.config.purifierDurationMs,
      },
      terminalLog: [],
      taskRuntime: new Map(),
      holds: new Map(),
      scans: new Map(),
      scanStateByDetective: new Map(),
      transfers: new Map(),
      contaminationsThisFloor: 0,
      currentFloorIndex: 1,
      localAudioEvents: [],
      completedTaskIds: new Set(),
      firedEventIds: new Set(),
      issuedSyringeCount: 0,
    };
  }

  // ------------------------------------------------------------------ доступ

  getWorldState(): V1MechanicsWorldState {
    return this.world;
  }

  getPlayer(participantId: ParticipantId): V1MechanicsPlayer | undefined {
    return this.world.players.get(participantId);
  }

  getCurrentManifest(): FloorManifest | null {
    return this.manifestForFloor(this.world.currentFloorIndex);
  }

  /** Установить фильтр выдачи терминала — точка расширения для A4. */
  setTerminalOutputFilter(filter: V1TerminalOutputFilter | null): void {
    this.terminalFilter = filter;
  }

  /** Установить подмену подписи действия — точка расширения для A4. */
  setHoldLabelFilter(filter: V1HoldLabelFilter | null): void {
    this.holdLabelFilter = filter;
  }

  /** Подпись действия для UI; A4 может подменить смысл. */
  getHoldLabel(participantId: ParticipantId, holdKind: V1HoldKind, anchorId?: string): string | null {
    return this.holdLabelFilter?.(holdKind, participantId, anchorId) ?? null;
  }

  /**
   * Валидатор удержания — **точка расширения для A4**.
   *
   * Вызывается до штатных правил: если вернул решение, оно authoritative.
   * Нужно для искажения Носителя: его «ремонт» генератора на 2+ этаже
   * принимается, хотя стандартные правила ремонт при исправном генераторе
   * отклоняют.
   */
  setHoldValidator(validator: V1HoldValidator | null): void {
    this.holdValidator = validator;
  }

  /**
   * Авторитетное разрешение удержания — **точка расширения для A4**.
   *
   * Позволяет искажению изменить серверный исход действия: Носитель видит в
   * UI «сброс перегрузки», а сервер реально отключает питание.
   */
  setHoldOutcomeResolver(resolver: V1HoldOutcomeResolver | null): void {
    this.holdOutcomeResolver = resolver;
  }

  /** Есть ли на текущем этаже генератор (оборудование питания). */
  currentFloorHasGenerator(): boolean {
    const manifest = this.getCurrentManifest();
    if (manifest === null) return false;
    return manifest.anchors.some((anchor) => anchor.kind === 'generator');
  }

  // ------------------------------------------------------------- жизненный цикл

  /**
   * Начало этажа: сброс этажных лимитов, продвижение осознания ролей и
   * появление флаконов нейтрализатора со 2-го этажа.
   */
  startFloor(floorIndex: number, nowMs: number): void {
    this.world.currentFloorIndex = floorIndex;
    this.world.contaminationsThisFloor = 0;
    this.world.holds.clear();
    this.world.scans.clear();
    this.world.transfers.clear();
    this.world.completedTaskIds.clear();
    this.world.taskRuntime.clear();

    const manifest = this.manifestForFloor(floorIndex);
    this.world.generator.anchorId =
      manifest?.anchors.find((anchor) => anchor.kind === 'generator')?.anchorId ?? 'generator';
    this.world.purifier.anchorId =
      manifest?.anchors.find((anchor) => anchor.kind === 'purifier')?.anchorId ?? 'purifier';

    resetScanCountersForFloor(this.world);
    this.syncParticipantStatuses();
    for (const player of this.world.players.values()) {
      advanceRoleAwareness(player, floorIndex);
    }
    if (floorIndex >= 2 && this.world.neutralizers.size === 0) {
      spawnNeutralizers(this.world, this.config.neutralizerCount, this.idGenerator);
    }
    this.lastTickMs = nowMs;
    this.syncIssuedSyringes();
  }

  /**
   * Тик механик.
   *
   * Продвигает удержания, установку очистки, симптомы, кулдауны и проверки
   * Детектива. Частота вызова определяет шаг симуляции (20 Гц в HOT-контуре).
   */
  tick(nowMs: number): void {
    const elapsedMs = Math.max(0, nowMs - this.lastTickMs);
    this.lastTickMs = nowMs;
    this.syncParticipantStatuses();
    this.syncIssuedSyringes();

    tickGeneratorCooldown(this.world, elapsedMs);
    tickScanCooldowns(this.world, elapsedMs);
    this.advanceHolds(nowMs, elapsedMs);

    const purifier = tickPurifier(this.world, elapsedMs, this.powerAvailable());
    if (purifier.completed) {
      this.appendTerminal('purifier_completed', 'Очистка шприца завершена', nowMs, this.world.purifier.anchorId);
      this.reportTimeline('purifier_completed', 'Шприц очищен', nowMs);
    }
    tickSyringeSymptoms(this.world, nowMs);

    for (const completion of tickDetectiveScans(this.world, nowMs, this.config)) {
      this.scanCompletions.push(completion);
    }
  }

  /** Приватные результаты завершённых проверок Детектива. */
  drainScanCompletions(): readonly V1ScanCompletion[] {
    const drained = [...this.scanCompletions];
    this.scanCompletions.length = 0;
    return drained;
  }

  /** Локальные аудио-события (без `playerId` и ролей). */
  drainLocalAudioEvents(): readonly V1LocalAudioEvent[] {
    const drained = [...this.world.localAudioEvents];
    this.world.localAudioEvents.length = 0;
    return drained;
  }

  // ------------------------------------------------------------------ удержания

  /**
   * Начать удержание.
   *
   * Публично удержание не различает ремонт/саботаж, проверку урны/сброс
   * улики и реальную задачу/Fake Task: наружу уходит только якорь, прогресс и
   * остаток времени.
   */
  startHold(
    participantId: ParticipantId,
    anchorId: string,
    holdKind: V1HoldKind,
    nowMs: number,
  ): { readonly accepted: boolean; readonly reason?: string } {
    const player = this.world.players.get(participantId);
    if (player === undefined) return { accepted: false, reason: 'unknown_participant' };
    if (player.status !== 'active') return { accepted: false, reason: 'participant_not_active' };
    if (this.world.holds.has(participantId)) {
      return { accepted: false, reason: 'hold_already_active' };
    }
    const manifest = this.getCurrentManifest();
    if (manifest === null) return { accepted: false, reason: 'no_floor_manifest' };

    const validation = this.validateHold(player, anchorId, holdKind, manifest, nowMs);
    if (!validation.accepted) return validation;

    const durationMs = this.holdDuration(anchorId, holdKind, manifest);
    if (validation.taskId !== undefined) {
      const task = findTask(manifest, validation.taskId);
      if (task !== null) startTaskHold(this.world, participantId, task);
    }
    this.world.holds.set(participantId, {
      participantId,
      anchorId,
      holdKind,
      durationMs,
      startedAtMs: nowMs,
      elapsedMs: 0,
      clickEmitted: false,
      taskId: validation.taskId ?? null,
    });
    return { accepted: true };
  }

  /** Отменить удержание. */
  cancelHold(participantId: ParticipantId): { readonly cancelled: boolean } {
    const removed = this.world.holds.delete(participantId);
    return { cancelled: removed };
  }

  /** Публичное состояние удержания — без вида действия. */
  getPublicHoldState(participantId: ParticipantId): V1PublicHoldState | null {
    const hold = this.world.holds.get(participantId);
    if (hold === undefined) return null;
    return {
      anchorId: hold.anchorId,
      progress01: Math.min(1, hold.elapsedMs / hold.durationMs),
      remainingMs: Math.max(0, hold.durationMs - hold.elapsedMs),
    };
  }

  // -------------------------------------------------------------------- предметы

  pickupItem(
    participantId: ParticipantId,
    kind: 'task_item' | 'neutralizer' | 'syringe',
    itemId: string,
    nowMs: number,
  ): V1ItemOperationResult {
    return pickupItem(this.world, participantId, kind, itemId, nowMs);
  }

  requestTransfer(
    fromParticipantId: ParticipantId,
    toParticipantId: ParticipantId,
    itemId: string,
    nowMs: number,
  ): V1ItemOperationResult {
    return requestTransfer(
      this.world,
      fromParticipantId,
      toParticipantId,
      itemId,
      nowMs,
      this.config.detectiveScanRadiusCells,
      this.idGenerator,
    );
  }

  acceptTransfer(transferId: string, nowMs: number): V1ItemOperationResult {
    return acceptTransfer(this.world, transferId, nowMs);
  }

  rejectTransfer(transferId: string): V1ItemOperationResult {
    return rejectTransfer(this.world, transferId);
  }

  /** Загрузить предмет в установку очистки. */
  loadIntoPurifier(participantId: ParticipantId, itemId: string, nowMs: number): V1ItemOperationResult {
    const result = loadPurifier(this.world, participantId, this.world.purifier.anchorId, itemId, this.powerAvailable());
    if (result.outcome === 'inserted') {
      this.appendTerminal('purifier_started', 'Начата очистка шприца', nowMs);
    }
    return result;
  }

  // ------------------------------------------------------------------- детектив

  /** Начать контактную проверку (цель получает уведомление). */
  startScan(
    detectiveParticipantId: ParticipantId,
    targetParticipantId: ParticipantId,
    nowMs: number,
  ): { readonly accepted: boolean; readonly reason?: string } {
    return startDetectiveScan(
      this.world,
      detectiveParticipantId,
      targetParticipantId,
      nowMs,
      this.config,
      this.idGenerator,
    );
  }

  // -------------------------------------------------------------------- терминал

  /**
   * Сводка информационного терминала.
   *
   * Без питания генератора терминал недоступен (`null`). Сводка безличная:
   * только количество силуэтов по зонам и журнал без имён.
   */
  readTerminal(participantId: ParticipantId, zoneId: string, nowMs: number): V1TerminalSummary | null {
    const manifest = this.getCurrentManifest();
    if (manifest === null) return null;
    const summary = buildTerminalSummary(this.world, manifest, zoneId, nowMs);
    if (summary === null) return null;
    return this.terminalFilter?.(summary, participantId) ?? summary;
  }

  // ---------------------------------------------------------------------- задачи

  /** Примитив `keypad`. */
  submitKeypad(
    participantId: ParticipantId,
    taskId: string,
    sequence: readonly string[],
    nowMs: number,
  ): { readonly ok: boolean; readonly reason?: string } {
    const manifest = this.getCurrentManifest();
    if (manifest === null) return { ok: false, reason: 'no_floor_manifest' };
    const task = findTask(manifest, taskId);
    if (task === null) return { ok: false, reason: 'unknown_task' };
    const availability = checkTaskAvailability(this.world, participantId, task, this.powerAvailable());
    if (!availability.ok) return availability;
    const result = submitKeypadSequence(this.world, participantId, task, sequence, nowMs);
    if (result.ok) {
      this.appendTerminal('floor_task_completed', `Задача ${task.taskId} выполнена`, nowMs, task.anchorId);
      this.checkFloorTasksCompleted(nowMs);
    }
    return result;
  }

  /** Примитив `read`. */
  readAnchor(
    participantId: ParticipantId,
    anchorId: string,
    nowMs: number,
  ): { readonly ok: boolean; readonly reason?: string; readonly contentRef?: string } {
    const manifest = this.getCurrentManifest();
    if (manifest === null) return { ok: false, reason: 'no_floor_manifest' };
    const task = manifest.tasks.find(
      (candidate) => candidate.primitive === 'read' && candidate.targetAnchorId === anchorId,
    );
    if (task === undefined) return { ok: false, reason: 'no_read_task_at_anchor' };
    const availability = checkTaskAvailability(this.world, participantId, task, this.powerAvailable());
    if (!availability.ok) return availability;
    const result = readAnchor(this.world, participantId, manifest, anchorId, nowMs);
    if (result.ok) {
      this.appendTerminal('floor_task_completed', `Задача ${task.taskId} выполнена`, nowMs, anchorId);
      this.checkFloorTasksCompleted(nowMs);
    }
    return result;
  }

  /** Примитив `pickup_insert`: вставка предмета в целевой якорь. */
  insertTaskItem(
    participantId: ParticipantId,
    anchorId: string,
    itemId: string,
    nowMs: number,
  ): { readonly ok: boolean; readonly reason?: string } {
    const manifest = this.getCurrentManifest();
    if (manifest === null) return { ok: false, reason: 'no_floor_manifest' };
    const task = manifest.tasks.find(
      (candidate) =>
        candidate.primitive === 'pickup_insert' && candidate.targetAnchorId === anchorId && candidate.itemId === itemId,
    );
    if (task === undefined) return { ok: false, reason: 'no_matching_insert_task' };
    const availability = checkTaskAvailability(this.world, participantId, task, this.powerAvailable());
    if (!availability.ok) return availability;
    const result = insertTaskItem(this.world, participantId, manifest, anchorId, itemId, nowMs);
    if (result.ok) {
      this.appendTerminal('floor_task_completed', `Задача ${task.taskId} выполнена`, nowMs, anchorId);
      this.checkFloorTasksCompleted(nowMs);
    }
    return result;
  }

  // --------------------------------------------------------------------- финал

  /**
   * Доставка чистого шприца на финальный этаж.
   *
   * Это отдельная операция от инъекции: победа мирных требует **двух**
   * доставленных чистых шприцов (A2, `reportCleanSyringeDelivered`).
   */
  deliverCleanSyringe(
    syringeId: string,
    nowMs: number,
  ): { readonly outcome: 'delivered' | 'rejected'; readonly reason?: string } {
    const syringe = this.world.syringes.get(syringeId);
    if (syringe === undefined) return { outcome: 'rejected', reason: 'unknown_item' };
    if (syringe.contamination !== 'clean') {
      return { outcome: 'rejected', reason: 'syringe_is_contaminated' };
    }
    this.lifecycle.reportCleanSyringeDelivered(nowMs);
    return { outcome: 'delivered' };
  }

  /**
   * Финальная инъекция.
   *
   * Чистый шприц: инъекция Носителю (победа — при двух доставленных чистых
   * шприцах). Заражённый шприц: мгновенный обрыв цикла.
   */
  injectSyringe(
    targetParticipantId: ParticipantId,
    syringeId: string,
    nowMs: number,
  ): { readonly outcome: 'injected' | 'rejected'; readonly reason?: string } {
    const syringe = this.world.syringes.get(syringeId);
    if (syringe === undefined) return { outcome: 'rejected', reason: 'unknown_item' };
    if (syringe.contamination === 'contaminated') {
      this.lifecycle.reportInjection({
        targetParticipantId,
        syringeState: 'contaminated',
        nowMs,
      });
      return { outcome: 'injected' };
    }
    this.lifecycle.reportInjection({ targetParticipantId, syringeState: 'clean', nowMs });
    return { outcome: 'injected' };
  }

  // ------------------------------------------------------------------ внутреннее

  private manifestForFloor(floorIndex: number): FloorManifest | null {
    return this.floors.find((manifest) => manifest.floorIndex === floorIndex) ?? null;
  }

  /**
   * Доступно ли питание на текущем этаже.
   *
   * На этажах **без** генератора (например, 1-й этаж Floor 1) системы питания
   * нет вовсе: установка очистки не встаёт на паузу, а задачи, требующие
   * питания, не блокируются. Искажения оборудования тоже не активируются.
   */
  private powerAvailable(): boolean {
    if (!this.currentFloorHasGenerator()) return true;
    return generatorPowered(this.world);
  }

  /**
   * Синхронизация выданных шприцов с автоматом A2.
   *
   * 2 чистых шприца выдаются на выходе из 1-го шлюза: автомат увеличивает
   * счётчик `cleanSyringesIssued`, механики создают сущности шприцов.
   */
  private syncIssuedSyringes(): void {
    const issued = this.lifecycle.getState().cleanSyringesIssued;
    if (issued <= this.world.issuedSyringeCount) return;
    issueCleanSyringes(this.world, issued - this.world.issuedSyringeCount, this.idGenerator);
  }

  private advanceHolds(nowMs: number, elapsedMs: number): void {
    for (const hold of [...this.world.holds.values()]) {
      hold.elapsedMs = Math.max(0, nowMs - hold.startedAtMs);

      if (hold.holdKind === 'contaminate_syringe' && !hold.clickEmitted) {
        if (hold.elapsedMs >= this.config.contaminateClickAtMs) {
          hold.clickEmitted = true;
          this.world.localAudioEvents.push({
            kind: 'soft_click',
            anchorId: hold.anchorId,
            radiusCells: this.config.clickRadiusCells,
          });
        }
      }

      if (hold.holdKind === 'generic_task' && hold.taskId !== null) {
        const manifest = this.getCurrentManifest();
        const task = manifest === null ? null : findTask(manifest, hold.taskId);
        if (task !== null && task.primitive === 'hold') {
          advanceTaskProgress(this.world, task, elapsedMs);
        }
      }

      if (hold.elapsedMs < hold.durationMs) continue;
      this.world.holds.delete(hold.participantId);
      this.resolveHold(hold, nowMs);
    }
  }

  /** Разрешение завершившегося удержания — вид действия известен только серверу. */
  private resolveHold(
    hold: {
      readonly participantId: ParticipantId;
      readonly anchorId: string;
      readonly holdKind: V1HoldKind;
      readonly taskId: string | null;
    },
    nowMs: number,
  ): void {
    const player = this.world.players.get(hold.participantId);
    if (player === undefined) return;

    // Точка расширения A4: авторитетный исход действия может быть подменён
    // искажением Носителя (UI показывает одно, сервер делает другое).
    const custom = this.holdOutcomeResolver?.({
      participantId: hold.participantId,
      anchorId: hold.anchorId,
      holdKind: hold.holdKind,
      nowMs,
    });
    if (custom !== undefined && custom.handled) {
      if (custom.terminalEventKind !== undefined && custom.terminalSummary !== undefined) {
        this.appendTerminal(custom.terminalEventKind, custom.terminalSummary, nowMs, hold.anchorId);
      }
      if (custom.timelineKind !== undefined && custom.timelineSummary !== undefined) {
        this.reportTimeline(custom.timelineKind, custom.timelineSummary, nowMs);
      }
      return;
    }

    switch (hold.holdKind) {
      case 'repair_generator': {
        const result = repairGenerator(this.world, hold.participantId, nowMs, this.config.generatorSabotageCooldownMs);
        if (result.ok) this.appendTerminal('power_restored', 'Питание восстановлено', nowMs, hold.anchorId);
        return;
      }
      case 'sabotage_generator': {
        const result = sabotageGenerator(this.world, hold.participantId, nowMs);
        if (result.ok) {
          this.appendTerminal('generator_sabotage', 'Отключено питание генератора', nowMs, hold.anchorId);
          this.reportTimeline('generator_sabotaged', 'Отключено питание генератора', nowMs);
        }
        return;
      }
      case 'purify_syringe': {
        const slot = player.inventory.activeSlot;
        if (slot.kind === 'syringe') {
          this.loadIntoPurifier(hold.participantId, slot.syringeId, nowMs);
        } else if (slot.kind === 'neutralizer') {
          this.loadIntoPurifier(hold.participantId, slot.neutralizerId, nowMs);
        }
        return;
      }
      case 'inspect_trash_bin':
      case 'discard_evidence': {
        const zoneId = this.zoneIdForAnchor(hold.anchorId);
        const result = interactWithTrashBin(this.world, hold.participantId, zoneId, nowMs);
        if (result.discardedEvidence) {
          this.lifecycle.setHiddenEvidence(hold.participantId, false, nowMs);
          this.reportTimeline('evidence_discarded', 'Улика сброшена в урну', nowMs);
        }
        return;
      }
      case 'contaminate_syringe': {
        const syringeId = this.syringeForContamination(player);
        if (syringeId === null) return;
        const result = contaminateSyringe(this.world, hold.participantId, syringeId, nowMs, this.config);
        if (result.ok) {
          this.lifecycle.setHiddenEvidence(hold.participantId, true, nowMs);
          this.lifecycle.reportSyringeContaminated(nowMs);
        }
        return;
      }
      case 'fake_task': {
        // Имитация работы: публично выглядит как задача, прогресса нет.
        return;
      }
      case 'generic_task': {
        const manifest = this.getCurrentManifest();
        if (manifest === null || hold.taskId === null) return;
        const task = findTask(manifest, hold.taskId);
        if (task === null) return;
        startTaskHold(this.world, hold.participantId, task);
        completeTask(this.world, task, nowMs);
        this.appendTerminal('floor_task_completed', `Задача ${task.taskId} выполнена`, nowMs, hold.anchorId);
        this.checkFloorTasksCompleted(nowMs);
        return;
      }
    }
  }

  /** Проверка допустимости удержания (серверные правила). */
  private validateHold(
    player: V1MechanicsPlayer,
    anchorId: string,
    holdKind: V1HoldKind,
    manifest: FloorManifest,
    nowMs: number,
  ): { readonly accepted: boolean; readonly reason?: string; readonly taskId?: string } {
    // Точка расширения A4: искажение Носителя может принять удержание,
    // которое штатные правила отклонили бы (ложная подпись в UI).
    const custom = this.holdValidator?.({ participantId: player.participantId, anchorId, holdKind, nowMs });
    if (custom !== undefined && custom !== null) return custom;

    const anchor = manifest.anchors.find((candidate) => candidate.anchorId === anchorId);
    switch (holdKind) {
      case 'repair_generator': {
        if (anchor === undefined || anchor.kind !== 'generator') {
          return { accepted: false, reason: 'not_a_generator_anchor' };
        }
        if (this.world.generator.status === 'online') {
          return { accepted: false, reason: 'generator_is_online' };
        }
        if (player.inventory.activeSlot.kind === 'syringe') {
          return { accepted: false, reason: 'active_slot_occupied' };
        }
        return { accepted: true };
      }
      case 'sabotage_generator': {
        if (anchor === undefined || anchor.kind !== 'generator') {
          return { accepted: false, reason: 'not_a_generator_anchor' };
        }
        if (player.role !== 'traitor') return { accepted: false, reason: 'not_a_traitor' };
        if (this.world.generator.status === 'sabotaged') {
          return { accepted: false, reason: 'already_sabotaged' };
        }
        if (this.world.generator.sabotageCooldownRemainingMs > 0) {
          return { accepted: false, reason: 'sabotage_cooldown' };
        }
        return { accepted: true };
      }
      case 'purify_syringe': {
        if (anchor === undefined || anchor.kind !== 'purifier') {
          return { accepted: false, reason: 'not_a_purifier_anchor' };
        }
        // Игрок должен **держать** шприц или нейтрализатор: активный слот один.
        const slot = player.inventory.activeSlot;
        if (slot.kind !== 'syringe' && slot.kind !== 'neutralizer') {
          return { accepted: false, reason: 'item_not_accepted' };
        }
        return { accepted: true };
      }
      case 'inspect_trash_bin':
      case 'discard_evidence': {
        if (anchor === undefined || anchor.kind !== 'trash_bin') {
          return { accepted: false, reason: 'not_a_trash_bin_anchor' };
        }
        return { accepted: true };
      }
      case 'contaminate_syringe': {
        if (player.role !== 'traitor') return { accepted: false, reason: 'not_a_traitor' };
        if (this.world.currentFloorIndex < 2) return { accepted: false, reason: 'floor_too_early' };
        if (this.world.contaminationsThisFloor >= this.config.maxContaminationsPerFloor) {
          return { accepted: false, reason: 'contamination_limit_reached' };
        }
        if (this.syringeForContamination(player) === null) {
          return { accepted: false, reason: 'syringe_not_available' };
        }
        return { accepted: true };
      }
      case 'fake_task': {
        if (player.role !== 'traitor') return { accepted: false, reason: 'not_a_traitor' };
        return { accepted: true };
      }
      case 'generic_task': {
        const task = manifest.tasks.find((candidate) => candidate.anchorId === anchorId);
        if (task === undefined) return { accepted: false, reason: 'unknown_task' };
        const availability = checkTaskAvailability(this.world, player.participantId, task, this.powerAvailable());
        if (!availability.ok) {
          return availability.reason === undefined
            ? { accepted: false }
            : { accepted: false, reason: availability.reason };
        }
        return { accepted: true, taskId: task.taskId };
      }
    }
  }

  /** Длительность удержания по виду действия (внутренние правила). */
  private holdDuration(anchorId: string, holdKind: V1HoldKind, manifest: FloorManifest): number {
    switch (holdKind) {
      case 'repair_generator':
        return this.config.generatorRepairHoldMs;
      case 'sabotage_generator':
        return this.config.generatorSabotageHoldMs;
      case 'purify_syringe':
        return this.config.purifierDurationMs;
      case 'inspect_trash_bin':
      case 'discard_evidence':
        return this.config.trashBinHoldMs;
      case 'contaminate_syringe':
        return this.config.contaminateHoldMs;
      case 'fake_task':
      case 'generic_task': {
        const task = manifest.tasks.find((candidate) => candidate.anchorId === anchorId);
        if (task !== undefined && task.primitive === 'hold') return task.durationMs;
        return 5_000;
      }
    }
  }

  /** Шприц, доступный предателю для заражения: в руках или в установке. */
  private syringeForContamination(player: V1MechanicsPlayer): string | null {
    const slot = player.inventory.activeSlot;
    if (slot.kind === 'syringe') return slot.syringeId;
    const purifier = this.world.purifier;
    if (purifier.loadedSyringeId !== null && purifier.status !== 'completed') return purifier.loadedSyringeId;
    return null;
  }

  /** Зона, в которой находится якорь (для безличных записей журнала). */
  private zoneIdForAnchor(anchorId: string): string {
    const manifest = this.getCurrentManifest();
    if (manifest === null) return anchorId;
    const anchor = manifest.anchors.find((candidate) => candidate.anchorId === anchorId);
    if (anchor === undefined) return anchorId;
    const zone = manifest.zones.find((candidate) =>
      candidate.cells.some((cell) => cell.gx === anchor.cell.gx && cell.gy === anchor.cell.gy),
    );
    return zone?.zoneId ?? anchorId;
  }

  private appendTerminal(eventKind: V1TerminalEventKind, summary: string, nowMs: number, anchorId?: string): void {
    const manifest = this.getCurrentManifest();
    const zoneId = anchorId !== undefined ? this.zoneIdForAnchor(anchorId) : (manifest?.zones[0]?.zoneId ?? 'unknown');
    appendTerminalEvent(this.world, eventKind, zoneId, summary, nowMs);
  }

  /** Синхронизирует статус участников (active/observer) с автоматом цикла матча. */
  private syncParticipantStatuses(): void {
    const matchParticipants = this.lifecycle.getState().participants;
    for (const participant of matchParticipants) {
      const player = this.world.players.get(participant.participantId);
      if (player === undefined || player.status === participant.status) continue;
      player.status = participant.status;
      if (participant.status === 'observer') {
        this.world.holds.delete(participant.participantId);
        for (const scan of this.world.scans.values()) {
          if (
            scan.detectiveParticipantId === participant.participantId ||
            scan.targetParticipantId === participant.participantId
          ) {
            scan.cancelled = true;
          }
        }
      }
    }
  }

  /** Если все задачи текущего этажа выполнены — переводит матч в эвакуацию. */
  private checkFloorTasksCompleted(nowMs: number): void {
    const manifest = this.getCurrentManifest();
    if (manifest === null || manifest.tasks.length === 0) return;
    if (this.lifecycle.getState().phase !== 'floor_active') return;
    const allDone = manifest.tasks.every((task) => this.world.completedTaskIds.has(task.taskId));
    if (allDone) {
      this.lifecycle.completeFloor(nowMs);
    }
  }

  /** Событие хронологии матча (публично раскрывается только в postgame_reveal). */
  private reportTimeline(kind: V1TimelineEventKind, summary: string, nowMs: number): void {
    if (this.lifecycle.getState().result !== null) return;
    this.lifecycle.reportTimelineEvent(kind, summary, nowMs);
  }
}
