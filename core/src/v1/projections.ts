import {
  V1ActiveSlotSchema,
  V1DetectiveScanResultSchema,
  V1HiddenSlotSchema,
  V1TerminalSummarySchema,
  type ParticipantId,
  type V1ActiveSlot,
  type V1DetectiveScanResult,
  type V1HiddenSlot,
  type V1MatchPhase,
  type V1MatchResult,
  type V1Role,
  type V1TerminalSummary,
  type V1TimelineEvent,
} from '@mnemosin/contracts';

import type { V1MatchState } from '../match/types.js';
import type { V1MechanicsWorldState, V1ScanCompletion } from './types.js';

/**
 * Проекции для получателей — `docs/GAME_DESIGN_V1.md` §1, §10–§11,
 * `docs/IMPLEMENTATION_ROADMAP.md` (Шаг A4).
 *
 * ГЛАВНЫЙ ИНВАРИАНТ ПРИВАТНОСТИ. Ни один прибор, предмет или механика не
 * дают стопроцентного вывода «кто виноват». Поэтому проекции разделены на
 * три слоя:
 *
 *  - **публичный** — общий для всех: кто в партии (жив или наблюдатель),
 *    удержания (без вида действия), состояние приборов, безличная сводка
 *    терминала. Ни ролей, ни заражения, ни скрытых слотов, ни флагов
 *    искажений;
 *  - **приватный игрока** — только своё: роль (с учётом асимметричной
 *    амнезии), свои слоты инвентаря, свой статус симптомов, свои флаги
 *    искажений, свои результаты проверок Детектива;
 *  - **наблюдателя** — публичный слой + собственная роль; чужие приватные
 *    сведения не раскрываются.
 *
 * ПРИВАТНОСТЬ ДО СЕРИАЛИЗАЦИИ. Поля, которых нет в DTO, нельзя утечь
 * случайно: чужие роли, чужие скрытые слоты и чужие флаги искажений просто
 * не имеют куда попасть. Privacy-тесты проверяют это на реальном
 * `JSON.stringify(view)`.
 *
 * ЧИСТОТА ЯДРА (D296/D297). Только чистые функции и Zod-валидация уже
 * готовых контрактов `shared/contracts/src/v1/`; ни часов, ни случайности.
 */

/** Публичный статус участника: игровой участник или наблюдатель. */
export interface V1PublicParticipantView {
  readonly participantId: ParticipantId;
  readonly status: 'active' | 'observer';
}

/**
 * Публичное удержание.
 *
 * НЕ содержит вида действия (`holdKind`) и не содержит подписи: ремонт и
 * саботаж генератора, проверка урны и сброс улики, реальная задача и Fake
 * Task выгляд снаружи одинаково.
 */
export interface V1PublicHoldView {
  readonly participantId: ParticipantId;
  readonly anchorId: string;
  readonly progress01: number;
  readonly remainingMs: number;
}

/** Публичное состояние приборов этажа. */
export interface V1PublicDeviceView {
  /** `null` — на этаже нет генератора (системы питания нет вовсе). */
  readonly generator: { readonly anchorId: string; readonly status: 'online' | 'sabotaged' } | null;
  readonly purifier: {
    readonly anchorId: string;
    readonly status: 'idle' | 'purifying' | 'paused_no_power' | 'completed';
    readonly progressMs: number;
  };
}

/** Публичная проекция состояния этажа. */
export interface V1PublicView {
  readonly phase: V1MatchPhase;
  readonly currentFloorIndex: number;
  readonly totalFloors: number;
  /** Состав участников: кто жив, а кто стал наблюдателем. Роли не раскрываются. */
  readonly participants: readonly V1PublicParticipantView[];
  readonly holds: readonly V1PublicHoldView[];
  readonly devices: V1PublicDeviceView;
  /** Безличная сводка информационного терминала; `null` — терминал недоступен. */
  readonly terminal: V1TerminalSummary | null;
  /** Исход матча; известен только после его определения сервером. */
  readonly result: V1MatchResult | null;
  /** Хронология публикуется только в `postgame_reveal`. */
  readonly timeline: readonly V1TimelineEvent[];
}

/** Приватная проекция живого игрока. */
export interface V1PlayerView {
  readonly participantId: ParticipantId;
  readonly phase: V1MatchPhase;
  /** `null`, пока роль не осознана (асимметричная амнезия). */
  readonly role: V1Role | null;
  readonly roleKnown: boolean;
  /** Свой активный слот. */
  readonly activeSlot: V1ActiveSlot;
  /** Свой скрытый слот улики. */
  readonly hiddenSlot: V1HiddenSlot;
  /** Свой статус симптомов (проявляются только после задержки). */
  readonly symptomsActive: boolean;
  /** Готовые подписи якорей для UI игрока (без раскрытия скрытых серверных флагов). */
  readonly anchorLabels: Readonly<Record<string, string>>;
  /** Свои приватные результаты проверок Детектива. */
  readonly scanResults: readonly V1DetectiveScanResult[];
}

/** Проекция наблюдателя (выбывшего или изгнанного игрока). */
export interface V1ObserverView {
  readonly participantId: ParticipantId;
  readonly phase: V1MatchPhase;
  /** Собственная роль; чужие роли не раскрываются. */
  readonly role: V1Role | null;
  readonly roleKnown: boolean;
  /** Публичный слой состояния. */
  readonly public: V1PublicView;
}

/** Опции построения публичной проекции. */
export interface V1PublicViewOptions {
  /** Безличная сводка терминала (если терминал доступен). */
  readonly terminal?: V1TerminalSummary | null;
  /** Есть ли на этаже генератор; `false` — системы питания нет. */
  readonly hasGenerator?: boolean;
}

/** Опции построения приватной проекции игрока. */
export interface V1PlayerViewOptions {
  /** Готовые подписи якорей для UI игрока (например, подмена подписи генератора Носителю). */
  readonly anchorLabels?: Readonly<Record<string, string>>;
  /** Приватные результаты проверок Детектива. */
  readonly scanResults?: readonly V1ScanCompletion[];
}

/**
 * Публичная проекция состояния.
 *
 * Кто стал наблюдателем — видно всем (это факт участия), но **его роль не
 * раскрывается**: в проекции нет ни одного поля с ролью.
 */
export function buildPublicView(
  world: V1MechanicsWorldState,
  matchState: V1MatchState,
  options?: V1PublicViewOptions,
): V1PublicView {
  const hasGenerator = options?.hasGenerator ?? true;
  const terminal = options?.terminal ?? null;
  const holds: V1PublicHoldView[] = [...world.holds.values()].map((hold) => ({
    participantId: hold.participantId,
    anchorId: hold.anchorId,
    progress01: Math.min(1, hold.elapsedMs / hold.durationMs),
    remainingMs: Math.max(0, hold.durationMs - hold.elapsedMs),
  }));
  const participants: V1PublicParticipantView[] = matchState.participants.map((participant) => ({
    participantId: participant.participantId,
    status: participant.status,
  }));

  return {
    phase: matchState.phase,
    currentFloorIndex: matchState.currentFloorIndex,
    totalFloors: matchState.totalFloors,
    participants,
    holds,
    devices: {
      generator: hasGenerator ? { anchorId: world.generator.anchorId, status: world.generator.status } : null,
      purifier: {
        anchorId: world.purifier.anchorId,
        status: world.purifier.status,
        progressMs: world.purifier.progressMs,
      },
    },
    terminal: terminal === null ? null : V1TerminalSummarySchema.parse(terminal),
    result: matchState.result,
    timeline: matchState.phase === 'postgame_reveal' ? matchState.timeline.slice(-6) : [],
  };
}

/**
 * Приватная проекция живого игрока.
 *
 * Роль отдаётся **только когда игрок её осознал** (амнезия): Носитель до
 * 2-го этажа не знает, что он Носитель, и не должен получать спойлер.
 * В `postgame_reveal` роли раскрываются публично — тогда роль известна всем.
 */
export function buildPlayerView(
  world: V1MechanicsWorldState,
  matchState: V1MatchState,
  participantId: ParticipantId,
  options?: V1PlayerViewOptions,
): V1PlayerView {
  const player = world.players.get(participantId);
  if (player === undefined) throw new Error(`buildPlayerView: неизвестный участник ${participantId}`);

  const revealed = matchState.phase === 'postgame_reveal';
  const roleKnown = player.roleKnown || revealed;
  const anchorLabels: Record<string, string> = {};
  if (options?.anchorLabels !== undefined) {
    for (const [anchorId, label] of Object.entries(options.anchorLabels)) {
      anchorLabels[anchorId] = label;
    }
  }
  const scanResults = (options?.scanResults ?? [])
    .filter((completion) => completion.detectiveParticipantId === participantId)
    .map((completion) => V1DetectiveScanResultSchema.parse(completion.result));

  return {
    participantId,
    phase: matchState.phase,
    role: roleKnown ? player.role : null,
    roleKnown,
    activeSlot: V1ActiveSlotSchema.parse(player.inventory.activeSlot),
    hiddenSlot: V1HiddenSlotSchema.parse(player.inventory.hiddenSlot),
    symptomsActive: player.symptomsActive,
    anchorLabels,
    scanResults,
  };
}

/**
 * Проекция наблюдателя.
 *
 * Наблюдатель видит публичный слой и **свою** роль; чужие роли, слоты,
 * симптомы и флаги искажений не раскрываются.
 */
export function buildObserverView(
  world: V1MechanicsWorldState,
  matchState: V1MatchState,
  participantId: ParticipantId,
  options?: V1PublicViewOptions,
): V1ObserverView {
  const participant = matchState.participants.find((candidate) => candidate.participantId === participantId);
  if (participant === undefined) {
    throw new Error(`buildObserverView: неизвестный участник ${participantId}`);
  }
  if (participant.status !== 'observer') {
    throw new Error(`buildObserverView: участник ${participantId} не является наблюдателем`);
  }
  const player = world.players.get(participantId);
  const revealed = matchState.phase === 'postgame_reveal';
  const roleKnown = (player?.roleKnown ?? false) || revealed;
  return {
    participantId,
    phase: matchState.phase,
    role: roleKnown && player !== undefined ? player.role : null,
    roleKnown,
    public: buildPublicView(world, matchState, options),
  };
}
