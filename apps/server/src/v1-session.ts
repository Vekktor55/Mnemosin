import { randomUUID } from 'node:crypto';

import {
  AppError,
  MessageId,
  V1ServerEnvelopeSchema,
  type FloorAnchor,
  type FloorManifest,
  type FloorZone,
  type MatchId,
  type ParticipantId,
  type V1ActiveSlot,
  type V1ClientEnvelope,
  type V1HiddenSlot,
  type V1HoldKind,
  type V1Role,
  type V1ServerEnvelope,
  type V1ServerMessageType,
  type WsErrorCode,
} from '@mnemosin/contracts';
import {
  V1MatchLifecycle,
  V1Mechanics,
  V1Perception,
  assignV1Roles,
  buildObserverView,
  buildPlayerView,
  buildPublicView,
  type V1ItemOperationResult,
  type V1ScanCompletion,
  type V1WorldPosition,
} from '@mnemosin/core';
import type { WsHotPlayerState, WsV1Attachment, WsV1MatchPort } from '@mnemosin/gateway-ws';

import { V1RuntimeConfigSchema, type V1RuntimeConfig } from './v1-config.js';

const HOLD_LABELS: Readonly<Record<V1HoldKind, string>> = Object.freeze({
  repair_generator: 'Ремонт генератора',
  sabotage_generator: 'Обслуживание генератора',
  purify_syringe: 'Установка очистки',
  inspect_trash_bin: 'Осмотр урны',
  discard_evidence: 'Осмотр урны',
  fake_task: 'Работа с оборудованием',
  contaminate_syringe: 'Обработка шприца',
  generic_task: 'Выполнение задачи',
});

const ROLE_LABELS: Readonly<Record<V1Role, string>> = Object.freeze({
  civilian: 'Мирный',
  detective: 'Детектив',
  carrier: 'Носитель',
  traitor: 'Предатель',
});

export interface V1SessionPlayer {
  readonly participantId: ParticipantId;
  readonly position: V1WorldPosition;
}

export interface V1SessionOptions {
  readonly matchId: MatchId;
  readonly manifests: readonly FloorManifest[];
  readonly players: readonly V1SessionPlayer[];
  readonly config: V1RuntimeConfig;
  /** Тестовая/сценарная расстановка; без неё используется seeded A3 assignment. */
  readonly roles?: readonly V1Role[];
  readonly idGenerator?: () => string;
  readonly onError?: (error: unknown) => void;
}

interface PendingProtocolRead {
  readonly taskId: string;
  readonly title: string;
  readonly contentRef: string;
}

class V1CommandRejected extends Error {}

/**
 * A5 application coordinator: HOT positions + A2/A3/A4 domain + per-socket DTO.
 * Не владеет таймерами и WebSocket API, поэтому unit-тесты управляют nowMs явно.
 */
export class V1Session implements WsV1MatchPort {
  readonly lifecycle: V1MatchLifecycle;
  readonly mechanics: V1Mechanics;
  readonly perception: V1Perception;

  private readonly matchId: MatchId;
  private readonly manifests: readonly FloorManifest[];
  private readonly config: V1RuntimeConfig;
  private readonly idGenerator: () => string;
  private readonly onError: ((error: unknown) => void) | undefined;
  private readonly publishThrottleMs: number;
  private readonly attachments = new Map<ParticipantId, WsV1Attachment>();
  private readonly pendingProtocolReads = new Map<ParticipantId, PendingProtocolRead>();
  private readonly scanCompletions: V1ScanCompletion[] = [];
  private scanSeq = 0;
  private started = false;
  private lastNowMs: number | null = null;
  private currentFloorIndex = 1;
  /** Индексы и сериализуемые данные текущего этажа: пересобираются только при смене этажа. */
  private cachedFloorIndex: number | null = null;
  private cachedManifest: FloorManifest | null = null;
  private cachedAnchors: readonly FloorAnchor[] = [];
  private cachedZones: readonly FloorZone[] = [];
  private anchorsById = new Map<string, FloorAnchor>();
  private tasksByAnchorId = new Map<string, FloorManifest['tasks'][number]>();
  private evacuationAnchors: readonly FloorAnchor[] = [];
  private terminalAnchors: readonly FloorAnchor[] = [];
  private zoneIds = new Set<string>();
  private cachedFloorPayloadJson = '';
  private readonly cachedMatchIdJson: string;
  /** Хеш опубликованного состояния (без аллокаций строк на каждый тик). */
  private hasPublishedState = false;
  private lastPublishedHashA = 0;
  private lastPublishedHashB = 0;
  private lastPublishedAtMs = 0;

  constructor(options: V1SessionOptions) {
    this.matchId = options.matchId;
    this.cachedMatchIdJson = JSON.stringify(options.matchId);
    this.config = V1RuntimeConfigSchema.parse(options.config);
    this.manifests = prototypeFloorManifests(options.manifests, this.config.match.totalFloors);
    this.idGenerator = options.idGenerator ?? randomUUID;
    this.onError = options.onError;
    this.publishThrottleMs = this.config.realtime.publishThrottleMs;
    const participantIds = options.players.map((player) => player.participantId);
    const rng = createSeededRng(this.config.roleSeed);
    const assigned = options.roles === undefined ? assignV1Roles(participantIds, rng).roles : null;
    const participants = options.players.map((player, index) => ({
      participantId: player.participantId,
      role: options.roles?.[index] ?? assigned?.get(player.participantId) ?? 'civilian',
      status: 'active' as const,
    }));
    this.lifecycle = new V1MatchLifecycle({
      matchId: options.matchId,
      config: this.config.match,
      participants,
      floors: this.manifests.map((manifest) => ({ floorIndex: manifest.floorIndex, floorId: manifest.floorId })),
      minPlayers: 1,
      idGenerator: this.idGenerator,
    });
    this.mechanics = new V1Mechanics({
      lifecycle: this.lifecycle,
      floors: this.manifests,
      players: options.players.map((player, index) => ({
        participantId: player.participantId,
        role: participants[index]?.role ?? 'civilian',
        position: player.position,
      })),
      config: this.config.mechanics,
      idGenerator: this.idGenerator,
    });
    this.perception = new V1Perception({
      mechanics: this.mechanics,
      config: { ...this.config.perception, rng },
      idGenerator: this.idGenerator,
    });
    this.perception.install();
  }

  attach(attachment: WsV1Attachment, nowMs: number): void {
    // Чужая сессия или неизвестный участник не попадают в рассылку: иначе такой
    // сокет получал бы проекции матча, к которому не принадлежит.
    if (attachment.matchId !== this.matchId || !this.isKnownParticipant(attachment.participantId)) {
      this.sendErrorTo(attachment, 'MATCH_MEMBERSHIP_REQUIRED', 'v1.membership_required', false);
      return;
    }
    this.attachments.set(attachment.participantId, attachment);
    const now = this.ensureStarted(nowMs);
    this.sendFloorGeometry(attachment);
    this.publishParticipant(attachment, now);
    if (!this.hasPublishedState) {
      this.markPublished(now);
    }
  }

  detach(participantId: ParticipantId, connectionId: string): void {
    const attachment = this.attachments.get(participantId);
    if (attachment?.connectionId !== connectionId) return;
    this.attachments.delete(participantId);
    // Обрыв связи не должен «дотягивать» удержание до 100%: активный hold отменяется сразу.
    if (this.mechanics.getWorldState().holds.has(participantId)) {
      this.mechanics.cancelHold(participantId);
      this.pendingProtocolReads.delete(participantId);
    }
    // Публичный список удержаний изменился — остальным участникам нужно обновление.
    this.publishAll(this.lastNowMs ?? Date.now());
  }

  receive(participantId: ParticipantId, message: V1ClientEnvelope, nowMs: number): void {
    const now = this.ensureStarted(nowMs);
    try {
      this.requireKnownParticipant(participantId);
      this.routeCommand(participantId, message, now);
      this.publishAll(now);
    } catch (error) {
      if (error instanceof V1CommandRejected) {
        this.sendError(participantId, 'INPUT_INVALID', 'v1.command_rejected', false, error.message);
      } else if (error instanceof AppError) {
        this.sendError(participantId, 'INPUT_INVALID', 'v1.command_rejected', false, error.message);
      } else {
        this.onError?.(error);
        this.sendError(participantId, 'INTERNAL_ERROR', 'v1.internal_error', true);
      }
    }
  }

  tick(players: readonly WsHotPlayerState[], nowMs: number): void {
    const now = this.ensureStarted(nowMs);
    const world = this.mechanics.getWorldState();
    for (const state of players) {
      const player = world.players.get(state.participantId);
      if (player !== undefined) player.position = { x: state.position.x, y: state.position.y };
    }
    this.markPlayersAtEvacuation(now);
    this.cancelDistantHolds();
    const previousFloor = this.lifecycle.getCurrentFloorIndex();
    this.lifecycle.tick(now);
    const floorIndex = this.lifecycle.getCurrentFloorIndex();
    if (floorIndex !== previousFloor || floorIndex !== this.currentFloorIndex) {
      this.currentFloorIndex = floorIndex;
      this.mechanics.startFloor(floorIndex, now);
      this.perception.onFloorChanged();
      this.pendingProtocolReads.clear();
      this.refreshFloorCache(floorIndex);
      for (const attachment of [...this.attachments.values()]) {
        this.sendFloorGeometry(attachment);
      }
    }
    this.mechanics.tick(now);
    const drainedScans = this.mechanics.drainScanCompletions();
    if (drainedScans.length > 0) {
      this.scanSeq += drainedScans.length;
      this.scanCompletions.push(...drainedScans);
    }
    if (this.scanCompletions.length > this.config.maxScanResults) {
      this.scanCompletions.splice(0, this.scanCompletions.length - this.config.maxScanResults);
    }
    this.mechanics.drainLocalAudioEvents();
    this.completeProtocolReads();

    // Шторм `match:v1:state` на каждом тике запрещён: публикуем только при реальном
    // изменении состояния либо троттлингом 5 Гц, когда идёт активный hold/scan
    // либо матч в фазе шлюза (там клиенту нужен живой таймер голосования).
    const [hashA, hashB] = this.computeStateHash();
    const changed = !this.hasPublishedState || hashA !== this.lastPublishedHashA || hashB !== this.lastPublishedHashB;
    const throttled = this.needsPeriodicPublish() && now - this.lastPublishedAtMs >= this.publishThrottleMs;
    if (changed || throttled) this.publishAll(now, [hashA, hashB]);
  }

  close(): void {
    this.attachments.clear();
    this.pendingProtocolReads.clear();
  }

  private routeCommand(participantId: ParticipantId, message: V1ClientEnvelope, nowMs: number): void {
    switch (message.type) {
      case 'scene:hold:start':
        this.startHold(participantId, message.payload.anchorId, message.payload.holdKind, nowMs);
        return;
      case 'scene:hold:cancel':
        this.cancelRequestedHold(participantId, message.payload.anchorId);
        return;
      case 'scene:item:pickup':
        this.pickupItem(participantId, message.payload.objectId, nowMs);
        return;
      case 'scene:item:transfer':
        this.requestTransfer(participantId, message.payload.targetParticipantId, message.payload.itemId, nowMs);
        return;
      case 'scene:item:transfer:respond':
        this.respondToTransfer(participantId, message.payload.transferId, message.payload.accept, nowMs);
        return;
      case 'scene:syringe:inject':
        this.injectSyringe(participantId, message.payload.targetParticipantId, message.payload.syringeId, nowMs);
        return;
      case 'scene:item:insert':
        this.insertItem(participantId, message.payload.anchorId, message.payload.itemId, nowMs);
        return;
      case 'scene:scan:start':
        this.startScan(participantId, message.payload.targetParticipantId, message.payload.anchorId, nowMs);
        return;
      case 'scene:terminal:read':
        this.readTerminal(participantId, message.payload.zoneId, nowMs);
        return;
      case 'match:airlock:ready':
        this.requireMatch(message.payload.matchId);
        this.lifecycle.setAirlockReady(participantId, nowMs);
        return;
      case 'match:airlock:vote':
        this.requireMatch(message.payload.matchId);
        this.lifecycle.submitAirlockVote(
          participantId,
          {
            action: message.payload.action,
            ...(message.payload.targetParticipantId === undefined
              ? {}
              : { targetParticipantId: message.payload.targetParticipantId }),
          },
          nowMs,
        );
        return;
      case 'match:postgame:guess': {
        const result = this.lifecycle.submitGuess(participantId, message.payload.guess, nowMs);
        this.sendEvent(participantId, 'match:postgame:guess:ack', { accepted: result.submitted > 0 });
        if (
          result.submitted >= this.lifecycle.getParticipantCount() &&
          this.lifecycle.getPhase() === 'postgame_guess'
        ) {
          const revealPayload = this.lifecycle.reveal(nowMs);
          for (const attachment of [...this.attachments.values()]) {
            this.sendEvent(attachment.participantId, 'match:postgame:reveal', revealPayload);
          }
        }
        return;
      }
    }
  }

  private startHold(participantId: ParticipantId, anchorId: string, holdKind: V1HoldKind, nowMs: number): void {
    this.requirePlayableParticipant(participantId);
    this.requireAnchorProximity(participantId, anchorId);
    const result = this.mechanics.startHold(participantId, anchorId, holdKind, nowMs);
    if (!result.accepted) throw new V1CommandRejected(result.reason ?? 'hold_rejected');
    if (holdKind === 'generic_task') {
      const task = this.currentManifest().tasks.find(
        (candidate) => candidate.primitive === 'read' && candidate.anchorId === anchorId,
      );
      if (task?.primitive === 'read') {
        this.pendingProtocolReads.set(participantId, {
          taskId: task.taskId,
          title: task.title,
          contentRef: task.contentRef,
        });
      }
    }
    const hold = this.mechanics.getWorldState().holds.get(participantId);
    if (hold !== undefined) {
      this.sendEvent(participantId, 'scene:hold:state', {
        anchorId,
        progress01: 0,
        remainingMs: hold.durationMs,
        accepted: true,
      });
    }
  }

  private cancelRequestedHold(participantId: ParticipantId, anchorId: string): void {
    const hold = this.mechanics.getWorldState().holds.get(participantId);
    if (hold === undefined || hold.anchorId !== anchorId) throw new V1CommandRejected('hold_not_active');
    this.cancelHold(participantId, 'cancelled');
  }

  private pickupItem(participantId: ParticipantId, itemId: string, nowMs: number): void {
    this.requirePlayableParticipant(participantId);
    const world = this.mechanics.getWorldState();
    const kind = world.syringes.has(itemId) ? 'syringe' : world.neutralizers.has(itemId) ? 'neutralizer' : 'task_item';
    const task = this.currentManifest().tasks.find(
      (candidate) => candidate.primitive === 'pickup_insert' && candidate.itemId === itemId,
    );
    const anchorId =
      kind === 'task_item'
        ? task?.primitive === 'pickup_insert'
          ? task.sourceAnchorId
          : undefined
        : world.purifier.anchorId;
    if (anchorId === undefined) throw new V1CommandRejected('unknown_item');
    this.requireAnchorProximity(participantId, anchorId);
    const result = this.mechanics.pickupItem(participantId, kind, itemId, nowMs);
    this.requireItemResult(result, 'picked_up');
    this.sendItemAck(participantId, result);
  }

  private requestTransfer(
    participantId: ParticipantId,
    targetParticipantId: ParticipantId,
    itemId: string,
    nowMs: number,
  ): void {
    this.requirePlayableParticipant(participantId);
    this.requirePlayableParticipant(targetParticipantId);
    const result = this.mechanics.requestTransfer(participantId, targetParticipantId, itemId, nowMs);
    // A3 использует rejected+transfer_requested как результат создания pending-запроса.
    if (result.outcome !== 'rejected' || result.reason !== 'transfer_requested') {
      throw new V1CommandRejected(result.reason ?? 'transfer_rejected');
    }
    this.sendItemAck(participantId, { ...result, outcome: 'transferred' });
  }

  private respondToTransfer(participantId: ParticipantId, transferId: string, accept: boolean, nowMs: number): void {
    this.requirePlayableParticipant(participantId);
    const transfer = this.mechanics.getWorldState().transfers.get(transferId);
    if (transfer === undefined || transfer.toParticipantId !== participantId || transfer.status !== 'pending') {
      throw new V1CommandRejected('transfer_not_pending');
    }
    const result = accept
      ? this.mechanics.acceptTransfer(transferId, nowMs)
      : this.mechanics.rejectTransfer(transferId);
    if (accept) this.requireItemResult(result, 'transferred');
    this.sendItemAck(participantId, result);
  }

  private injectSyringe(
    participantId: ParticipantId,
    targetParticipantId: ParticipantId,
    syringeId: string,
    nowMs: number,
  ): void {
    this.requirePlayableParticipant(participantId);
    this.requirePlayableParticipant(targetParticipantId);
    const player = this.mechanics.getPlayer(participantId);
    if (player?.inventory.activeSlot.kind !== 'syringe' || player.inventory.activeSlot.syringeId !== syringeId) {
      throw new V1CommandRejected('syringe_not_held');
    }
    const target = this.mechanics.getPlayer(targetParticipantId);
    if (target === undefined || distance(player.position, target.position) > this.config.syringeRadiusCells) {
      throw new V1CommandRejected('out_of_contact_range');
    }
    const result = this.mechanics.injectSyringe(targetParticipantId, syringeId, nowMs);
    // Отказ — это результат действия, а не ошибка протокола: клиент получает ровно
    // одно сообщение `scene:syringe:result` без дублирующего `match:v1:error`.
    this.sendEvent(participantId, 'scene:syringe:result', {
      outcome: result.outcome,
      ...(result.reason === undefined ? {} : { reason: result.reason }),
    });
  }

  private insertItem(participantId: ParticipantId, anchorId: string, itemId: string, nowMs: number): void {
    this.requirePlayableParticipant(participantId);
    this.requireAnchorProximity(participantId, anchorId);
    if (anchorId === this.mechanics.getWorldState().purifier.anchorId) {
      const result = this.mechanics.loadIntoPurifier(participantId, itemId, nowMs);
      this.requireItemResult(result, 'inserted');
      this.sendItemAck(participantId, result);
      return;
    }
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    const anchor = this.anchorsById.get(anchorId);
    if (anchor?.kind === 'evacuation_zone') {
      const player = this.mechanics.getPlayer(participantId);
      if (player?.inventory.activeSlot.kind !== 'syringe' || player.inventory.activeSlot.syringeId !== itemId) {
        throw new V1CommandRejected('syringe_not_held');
      }
      const delivery = this.mechanics.deliverCleanSyringe(itemId, nowMs);
      if (delivery.outcome !== 'delivered') {
        throw new V1CommandRejected(delivery.reason ?? 'delivery_rejected');
      }
      this.sendItemAck(participantId, { outcome: 'inserted', itemId });
      return;
    }
    const result = this.mechanics.insertTaskItem(participantId, anchorId, itemId, nowMs);
    if (!result.ok) throw new V1CommandRejected(result.reason ?? 'insert_rejected');
    this.sendItemAck(participantId, { outcome: 'inserted', itemId });
  }

  private startScan(
    participantId: ParticipantId,
    targetParticipantId: ParticipantId,
    anchorId: string,
    nowMs: number,
  ): void {
    this.requirePlayableParticipant(participantId);
    this.requirePlayableParticipant(targetParticipantId);
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    if (!this.anchorsById.has(anchorId)) {
      throw new V1CommandRejected('unknown_anchor');
    }
    const result = this.mechanics.startScan(participantId, targetParticipantId, nowMs);
    if (!result.accepted) throw new V1CommandRejected(result.reason ?? 'scan_rejected');
  }

  private readTerminal(participantId: ParticipantId, zoneId: string, nowMs: number): void {
    this.requirePlayableParticipant(participantId);
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    const terminals = this.terminalAnchors;
    const nearest = terminals
      .map((anchor) => ({ anchor, distance: distanceToAnchor(this.requirePosition(participantId), anchor) }))
      .sort((a, b) => a.distance - b.distance)[0];
    if (nearest === undefined || nearest.distance > this.config.interactionRadiusCells) {
      throw new V1CommandRejected('terminal_out_of_range');
    }
    if (!this.zoneIds.has(zoneId)) {
      throw new V1CommandRejected('unknown_zone');
    }
    const summary = this.mechanics.readTerminal(participantId, zoneId, nowMs);
    if (summary === null) throw new V1CommandRejected('terminal_unavailable');
    this.sendEvent(participantId, 'scene:terminal:summary', summary);
  }

  private completeProtocolReads(): void {
    const world = this.mechanics.getWorldState();
    for (const [participantId, pending] of this.pendingProtocolReads) {
      if (!world.completedTaskIds.has(pending.taskId)) continue;
      const player = world.players.get(participantId);
      const roleNote = player?.roleKnown === true ? ROLE_LABELS[player.role] : 'Роль пока не раскрыта';
      this.sendEvent(participantId, 'scene:protocol:card', {
        cardId: this.idGenerator(),
        protocolLines: [pending.title, pending.contentRef],
        highlightedNote: `Личная роль: ${roleNote}`,
        visibility: 'private',
      });
      this.pendingProtocolReads.delete(participantId);
    }
  }

  private markPlayersAtEvacuation(nowMs: number): void {
    if (this.lifecycle.getPhase() !== 'evacuation') return;
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    const zones = this.evacuationAnchors;
    if (zones.length === 0) return;
    for (const participantId of this.lifecycle.getActiveParticipantIds()) {
      if (this.lifecycle.hasReachedAirlock(participantId)) continue;
      const position = this.mechanics.getPlayer(participantId)?.position;
      if (position === undefined) continue;
      const reached = zones.some((anchor) => distanceToAnchor(position, anchor) <= this.config.interactionRadiusCells);
      if (!reached) continue;
      this.lifecycle.markReachedAirlock(participantId, nowMs);
      if (this.lifecycle.getPhase() !== 'evacuation') return;
    }
  }

  private cancelDistantHolds(): void {
    const holds = this.mechanics.getWorldState().holds;
    if (holds.size === 0) return;
    for (const hold of [...holds.values()]) {
      const player = this.mechanics.getPlayer(hold.participantId);
      if (player === undefined || this.lifecycle.getParticipantStatus(hold.participantId) !== 'active') {
        this.cancelHold(hold.participantId, 'cancelled');
        continue;
      }
      if (distanceToAnchor(player.position, this.requireAnchor(hold.anchorId)) > this.holdRadius(hold.anchorId)) {
        this.cancelHold(hold.participantId, 'cancelled');
      }
    }
  }

  private cancelHold(participantId: ParticipantId, outcome: 'cancelled'): void {
    const hold = this.mechanics.getWorldState().holds.get(participantId);
    if (hold === undefined) return;
    this.mechanics.cancelHold(participantId);
    this.pendingProtocolReads.delete(participantId);
    this.sendEvent(participantId, 'scene:hold:result', { anchorId: hold.anchorId, outcome });
  }

  private publishAll(nowMs: number, precomputedHash?: readonly [number, number]): void {
    if (this.attachments.size > 0) {
      const shared = this.buildSharedPublishState();
      for (const attachment of [...this.attachments.values()]) {
        this.publishParticipant(attachment, nowMs, shared);
      }
    }
    this.markPublished(nowMs, precomputedHash);
  }

  /** Отметка факта публикации: базовый хеш состояния и время последней рассылки. */
  private markPublished(nowMs: number, precomputedHash?: readonly [number, number]): void {
    const [hashA, hashB] = precomputedHash ?? this.computeStateHash();
    this.hasPublishedState = true;
    this.lastPublishedHashA = hashA;
    this.lastPublishedHashB = hashB;
    this.lastPublishedAtMs = nowMs;
  }

  /**
   * 64-битный хеш (пара 32-битных FNV-1a) значимых частей состояния без аллокаций.
   *
   * Включает только то, что меняет проекцию для клиента: фазу/этаж, статусы
   * участников, удержания и сканы, симптомы, передачи, приборы, терминал и
   * завершённые задачи. Прогресс удержания сюда не входит — он обновляется
   * троттлингом, иначе хеш менялся бы на каждом тике.
   */
  private computeStateHash(): readonly [number, number] {
    const world = this.mechanics.getWorldState();
    let hA = 0x811c9dc5;
    let hB = 0x9e3779b9;

    const mixInt = (value: number): void => {
      hA = Math.imul(hA ^ value, 0x01000193);
      hB = Math.imul(hB ^ (value + 0x517cc1b7), 0x85ebca6b);
    };
    const mixStr = (text: string): void => {
      mixInt(text.length);
      for (let i = 0; i < text.length; i += 1) {
        const code = text.charCodeAt(i);
        hA = Math.imul(hA ^ code, 0x01000193);
        hB = Math.imul(hB ^ (code + i), 0x85ebca6b);
      }
    };

    mixStr(this.lifecycle.getPhase());
    mixInt(this.lifecycle.getCurrentFloorIndex());
    mixInt(this.lifecycle.getReachedAirlockCount());

    mixInt(this.lifecycle.getParticipantCount());
    this.lifecycle.forEachParticipant((participantId, status) => {
      mixStr(participantId);
      mixStr(status);
    });

    // Удержания комбинируются коммутативно (XOR + сумма), чтобы порядок в Map не влиял на хеш.
    let holdsXor = 0;
    let holdsSum = 0;
    for (const hold of world.holds.values()) {
      const entryHash = fnv1aPair(hold.participantId, hold.anchorId);
      holdsXor ^= entryHash;
      holdsSum = (holdsSum + entryHash) | 0;
    }
    mixInt(world.holds.size);
    mixInt(holdsXor);
    mixInt(holdsSum);

    mixInt(world.scans.size);
    for (const scan of world.scans.values()) {
      mixStr(scan.scanId);
      mixInt(scan.cancelled ? 1 : 0);
    }

    mixInt(world.players.size);
    for (const player of world.players.values()) {
      mixStr(player.participantId);
      mixInt(player.roleKnown ? 1 : 0);
      mixInt(player.symptomsActive ? 1 : 0);
      mixSlot(player.inventory.activeSlot, mixStr);
      mixSlot(player.inventory.hiddenSlot, mixStr);
      const labels = this.perception.getAnchorLabels(player.participantId);
      const labelKeys = Object.keys(labels);
      mixInt(labelKeys.length);
      for (const key of labelKeys) {
        mixStr(key);
        mixStr(labels[key]!);
      }
    }

    mixInt(world.transfers.size);
    for (const transfer of world.transfers.values()) {
      mixStr(transfer.transferId);
      mixStr(transfer.status);
    }

    mixStr(world.purifier.status);
    mixStr(world.generator.status);
    mixInt(world.terminalLog.length);
    mixInt(world.completedTaskIds.size);
    mixInt(this.scanSeq);

    return [hA | 0, hB | 0];
  }

  /**
   * Нужна ли периодическая публикация с троттлингом.
   *
   * Активное удержание или контактная проверка требуют живого прогресса, а фаза
   * шлюза — живого таймера голосования (`airlock.remainingMs`): без периодической
   * рассылки клиент видел бы застывший обратный отсчёт до конца голосования.
   */
  private needsPeriodicPublish(): boolean {
    if (this.lifecycle.getPhase() === 'airlock') return true;
    const world = this.mechanics.getWorldState();
    if (world.holds.size > 0) return true;
    for (const scan of world.scans.values()) {
      if (!scan.cancelled && scan.elapsedMs < scan.durationMs) return true;
    }
    return false;
  }

  /** Кеш индексов и сериализуемой геометрии этажа: пересобирается только при смене этажа. */
  private refreshFloorCache(floorIndex: number): void {
    const manifest = this.manifests.find((candidate) => candidate.floorIndex === floorIndex) ?? this.manifests[0]!;
    this.cachedFloorIndex = floorIndex;
    this.cachedManifest = manifest;
    this.cachedAnchors = manifest.anchors.map((anchor) => ({ ...anchor, cell: { ...anchor.cell } }));
    this.cachedZones = manifest.zones.map((zone) => ({ ...zone, cells: zone.cells.map((cell) => ({ ...cell })) }));
    this.anchorsById = new Map(this.cachedAnchors.map((anchor) => [anchor.anchorId, anchor]));
    this.tasksByAnchorId = new Map(manifest.tasks.map((task) => [task.anchorId, task]));
    this.evacuationAnchors = this.cachedAnchors.filter((anchor) => anchor.kind === 'evacuation_zone');
    this.terminalAnchors = this.cachedAnchors.filter((anchor) => anchor.kind === 'info_terminal');
    this.zoneIds = new Set(this.cachedZones.map((zone) => zone.zoneId));
    this.cachedFloorPayloadJson =
      `{"matchId":${this.cachedMatchIdJson},"floorIndex":${floorIndex},` +
      `"anchors":${JSON.stringify(this.cachedAnchors)},"zones":${JSON.stringify(this.cachedZones)}}`;
  }

  private sendFloorGeometry(attachment: WsV1Attachment): void {
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    try {
      const messageId = MessageId.parse(this.idGenerator());
      attachment.send(
        `{"protocolVersion":"v1","schemaVersion":1,"messageId":${JSON.stringify(messageId)},"type":"match:v1:floor","payload":${this.cachedFloorPayloadJson}}`,
      );
    } catch (error) {
      this.onError?.(error);
    }
  }

  private ensureFloorCache(floorIndex: number): void {
    if (this.cachedFloorIndex === floorIndex) return;
    this.refreshFloorCache(floorIndex);
  }

  /**
   * Общая (публичная) часть рассылки: строится и сериализуется один раз на тик
   * до цикла по получателям, вместо N повторных `buildPublicView` + `JSON.stringify`.
   */
  /** Готовые подписи якорей этажа для участника (одинаковая форма карты у всех игроков). */
  private buildAnchorLabelsFor(participantId: ParticipantId): Readonly<Record<string, string>> {
    const labels: Record<string, string> = {};
    for (const anchor of this.cachedAnchors) {
      if (anchor.label !== undefined) labels[anchor.anchorId] = anchor.label;
    }
    const overrides = this.perception.getAnchorLabels(participantId);
    for (const [anchorId, label] of Object.entries(overrides)) {
      labels[anchorId] = label;
    }
    return labels;
  }

  private buildSharedPublishState() {
    const matchState = this.lifecycle.getState();
    const world = this.mechanics.getWorldState();
    this.ensureFloorCache(matchState.currentFloorIndex);
    const projectionOptions = { terminal: null, hasGenerator: this.mechanics.currentFloorHasGenerator() } as const;
    const publicView = buildPublicView(world, matchState, projectionOptions);
    const airlock = this.lifecycle.getPublicProjection().airlock;
    return {
      matchState,
      world,
      projectionOptions,
      publicViewJson: JSON.stringify(publicView),
      airlockJson: JSON.stringify(airlock),
    };
  }

  /** Приватность до сериализации: личный слой строится и сериализуется отдельно для каждого адресата. */
  private publishParticipant(
    attachment: WsV1Attachment,
    nowMs: number,
    shared?: ReturnType<V1Session['buildSharedPublishState']>,
  ): void {
    const participantId = attachment.participantId;
    const state = shared ?? this.buildSharedPublishState();
    const { matchState, world, projectionOptions, publicViewJson, airlockJson } = state;
    const participant = matchState.participants.find((candidate) => candidate.participantId === participantId);
    if (participant === undefined) return;
    try {
      const playerView =
        participant.status === 'active'
          ? {
              ...buildPlayerView(world, matchState, participantId, {
                anchorLabels: this.buildAnchorLabelsFor(participantId),
                scanResults: this.scanCompletions,
              }),
              hold: this.ownHold(participantId),
              scan: this.ownScan(participantId),
              incomingTransfer: this.incomingTransfer(participantId),
            }
          : null;
      const observerView =
        participant.status === 'observer'
          ? buildObserverView(world, matchState, participantId, projectionOptions)
          : null;
      const messageId = MessageId.parse(this.idGenerator());
      const serialized =
        `{"protocolVersion":"v1","schemaVersion":1,"messageId":${JSON.stringify(messageId)},"type":"match:v1:state","payload":{` +
        `"matchId":${this.cachedMatchIdJson},` +
        `"serverNowMs":${nowMs},` +
        `"publicView":${publicViewJson},` +
        `"playerView":${JSON.stringify(playerView)},` +
        `"observerView":${JSON.stringify(observerView)},` +
        `"airlock":${airlockJson}}}`;
      attachment.send(serialized);
    } catch (error) {
      this.onError?.(error);
    }
  }

  private ownHold(participantId: ParticipantId) {
    const hold = this.mechanics.getWorldState().holds.get(participantId);
    if (hold === undefined) return null;
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    const task = this.tasksByAnchorId.get(hold.anchorId);
    const actionLabel =
      this.mechanics.getHoldLabel(participantId, hold.holdKind, hold.anchorId) ??
      task?.title ??
      HOLD_LABELS[hold.holdKind];
    return {
      anchorId: hold.anchorId,
      actionLabel,
      progress01: Math.min(1, hold.elapsedMs / hold.durationMs),
      remainingMs: Math.max(0, hold.durationMs - hold.elapsedMs),
    };
  }

  private ownScan(participantId: ParticipantId) {
    for (const scan of this.mechanics.getWorldState().scans.values()) {
      if (scan.detectiveParticipantId === participantId && !scan.cancelled) {
        return {
          targetParticipantId: scan.targetParticipantId,
          progress01: Math.min(1, scan.elapsedMs / scan.durationMs),
          remainingMs: Math.max(0, scan.durationMs - scan.elapsedMs),
        };
      }
    }
    return null;
  }

  private incomingTransfer(participantId: ParticipantId) {
    for (const transfer of this.mechanics.getWorldState().transfers.values()) {
      if (transfer.toParticipantId === participantId && transfer.status === 'pending') {
        return transfer;
      }
    }
    return null;
  }

  private sendItemAck(participantId: ParticipantId, result: V1ItemOperationResult): void {
    const inventory = this.mechanics.getPlayer(participantId)?.inventory;
    if (inventory === undefined) return;
    this.sendEvent(participantId, 'scene:item:ack', {
      itemId: result.itemId,
      outcome: result.outcome,
      activeSlot: inventory.activeSlot,
      hiddenSlotPresent: inventory.hiddenSlot.kind !== 'empty',
    });
  }

  private sendError(
    participantId: ParticipantId,
    code: WsErrorCode,
    messageKey: string,
    retryable: boolean,
    reason?: string,
  ): void {
    const attachment = this.attachments.get(participantId);
    if (attachment === undefined) return;
    this.sendErrorTo(attachment, code, messageKey, retryable, reason);
  }

  /** Ошибка уходит конкретному сокету: он может не входить в рассылку (отказ по членству). */
  private sendErrorTo(
    attachment: WsV1Attachment,
    code: WsErrorCode,
    messageKey: string,
    retryable: boolean,
    reason?: string,
  ): void {
    try {
      attachment.send(
        JSON.stringify(
          this.envelope('match:v1:error', {
            code,
            messageKey,
            retryable,
            ...(reason === undefined ? {} : { details: { reason } }),
          }),
        ),
      );
    } catch (error) {
      this.onError?.(error);
    }
  }

  private sendEvent(participantId: ParticipantId, type: V1ServerMessageType, payload: unknown): void {
    const attachment = this.attachments.get(participantId);
    if (attachment === undefined) return;
    try {
      attachment.send(JSON.stringify(this.envelope(type, payload)));
    } catch (error) {
      this.onError?.(error);
    }
  }

  private envelope(type: V1ServerMessageType, payload: unknown): V1ServerEnvelope {
    return V1ServerEnvelopeSchema.parse({
      protocolVersion: 'v1',
      schemaVersion: 1,
      messageId: MessageId.parse(this.idGenerator()),
      type,
      payload,
    });
  }

  private ensureStarted(nowMs: number): number {
    const now = Math.max(this.lastNowMs ?? 0, Math.max(0, Math.trunc(nowMs)));
    if (!this.started) {
      this.started = true;
      this.lifecycle.start(now);
      this.mechanics.startFloor(1, now);
      this.currentFloorIndex = 1;
      this.refreshFloorCache(this.lifecycle.getCurrentFloorIndex());
    }
    this.lastNowMs = now;
    return now;
  }

  private currentManifest(): FloorManifest {
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    return this.cachedManifest ?? this.manifests[0]!;
  }

  private requireMatch(matchId: string): void {
    if (matchId !== this.matchId) throw new V1CommandRejected('match_mismatch');
  }

  private requireKnownParticipant(participantId: ParticipantId): void {
    if (!this.isKnownParticipant(participantId)) throw new V1CommandRejected('unknown_participant');
  }

  private isKnownParticipant(participantId: ParticipantId): boolean {
    return this.lifecycle.hasParticipant(participantId);
  }

  private requirePlayableParticipant(participantId: ParticipantId): V1SessionPlayer & { readonly role?: V1Role } {
    this.requireKnownParticipant(participantId);
    const player = this.mechanics.getPlayer(participantId);
    if (player === undefined || this.lifecycle.getParticipantStatus(participantId) !== 'active') {
      throw new V1CommandRejected('participant_not_active');
    }
    const phase = this.lifecycle.getPhase();
    if (phase !== 'floor_active' && phase !== 'evacuation' && phase !== 'airlock') {
      throw new V1CommandRejected('phase_not_playable');
    }
    return player;
  }

  private requirePosition(participantId: ParticipantId): V1WorldPosition {
    const position = this.mechanics.getPlayer(participantId)?.position;
    if (position === undefined) throw new V1CommandRejected('unknown_participant');
    return position;
  }

  private requireAnchor(anchorId: string) {
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    const anchor = this.anchorsById.get(anchorId);
    if (anchor === undefined) throw new V1CommandRejected('unknown_anchor');
    return anchor;
  }

  private requireAnchorProximity(participantId: ParticipantId, anchorId: string): void {
    const anchor = this.requireAnchor(anchorId);
    if (distanceToAnchor(this.requirePosition(participantId), anchor) > this.holdRadius(anchorId)) {
      throw new V1CommandRejected('anchor_out_of_range');
    }
  }

  private holdRadius(anchorId: string): number {
    this.ensureFloorCache(this.lifecycle.getCurrentFloorIndex());
    const task = this.tasksByAnchorId.get(anchorId);
    return task?.proximityRadius ?? this.config.interactionRadiusCells;
  }

  private requireItemResult(result: V1ItemOperationResult, expected: V1ItemOperationResult['outcome']): void {
    if (result.outcome !== expected) throw new V1CommandRejected(result.reason ?? 'item_operation_rejected');
  }
}

/** Prototype-геометрия повторяется только там, где отдельный контент этажа ещё не поставлен. */
export function prototypeFloorManifests(
  manifests: readonly FloorManifest[],
  totalFloors: number,
): readonly FloorManifest[] {
  const first = manifests[0];
  if (first === undefined) throw new Error('V1Session requires at least one floor manifest');
  return Array.from({ length: totalFloors }, (_, index) => {
    const source = manifests[index] ?? first;
    const floorIndex = index + 1;
    const floorId = manifests[index] === undefined ? `${first.floorId}-f${floorIndex}`.slice(0, 60) : source.floorId;
    return { ...source, floorIndex, floorId };
  });
}

function distance(a: V1WorldPosition, b: V1WorldPosition): number {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

/** Вмешивает приватный слот инвентаря в хеш состояния без промежуточных строк. */
function mixSlot(slot: V1ActiveSlot | V1HiddenSlot, mixStr: (text: string) => void): void {
  mixStr(slot.kind);
  switch (slot.kind) {
    case 'empty':
      return;
    case 'syringe':
      mixStr(slot.syringeId);
      return;
    case 'task_item':
      mixStr(slot.itemId);
      return;
    case 'neutralizer':
      mixStr(slot.neutralizerId);
      return;
    case 'evidence_capsule':
      mixStr(slot.evidenceId);
      return;
  }
}

function fnv1aPair(first: string, second: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < first.length; i += 1) {
    hash = Math.imul(hash ^ first.charCodeAt(i), 0x01000193);
  }
  hash = Math.imul(hash ^ 0x40, 0x01000193);
  for (let i = 0; i < second.length; i += 1) {
    hash = Math.imul(hash ^ second.charCodeAt(i), 0x01000193);
  }
  return hash | 0;
}

function distanceToAnchor(position: V1WorldPosition, anchor: FloorManifest['anchors'][number]): number {
  return distance(position, { x: anchor.cell.gx + 0.5, y: anchor.cell.gy + 0.5 });
}

function createSeededRng(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4_294_967_296;
  };
}
