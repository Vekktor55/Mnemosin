import {
  PerceptionDistortionFlagSchema,
  type ParticipantId,
  type PerceptionDistortionFlag,
  type V1HoldKind,
  type V1TerminalSummary,
} from '@mnemosin/contracts';

import type {
  V1HoldLabelFilter,
  V1HoldOutcomeResolver,
  V1HoldValidator,
  V1MechanicsWorldState,
  V1PerceptionShift,
} from './types.js';

import type { V1Mechanics } from './mechanics.js';

/**
 * Искажения восприятия Носителя («Неофрон») — `docs/GAME_DESIGN_V1.md` §8,
 * `docs/WORLD_SIMULATION.md` §21.9, `docs/NETWORK_PROTOCOL.md` §27.
 *
 * ДВА РЕЖИМА (СОГЛАСОВАНО владельцем):
 *  - 1-й этаж — `terminal_data_shift`: мягкий сдвиг данных в сводке и журнале
 *    информационного терминала (счётчик зоны, таймкод, пропущенная строка);
 *  - 2-й этаж и выше — `action_label_substitution`: подмена смысла действия в
 *    UI оборудования (например, «Сброс перегрузки генератора» при реальном
 *    отключении питания на сервере).
 *
 * АДРЕСАТ. Искажения получает **только Носитель** (`carrier`). Мирные,
 * Детектив, Предатель и наблюдатели видят неискажённые данные.
 *
 * АВТОРИТЕТНОСТЬ (СОГЛАСОВАНО). Искажение меняет только представление:
 * авторитетное действие определяет сервер. Поэтому «сброс перегрузки» в UI
 * Носителя приводит к **настоящему** отключению питания на сервере, а публичная
 * проекция удержания не раскрывает ни реальный вид действия, ни факт подмены.
 *
 * ЧИСТОТА ЯДРА (D296/D297). Здесь нет ни часов, ни `Math.random()`, ни сетевых
 * зависимостей: время приходит аргументом, а источник случайности инжектируется.
 */

/** Конфигурация движка искажений. Все числа — PROTOTYPE-ONLY (V1-05). */
export interface V1PerceptionConfig {
  /** Детерминированный источник случайности (не `Math.random`). */
  readonly rng: () => number;
  /** Максимальный сдвиг счётчика силуэтов зоны. */
  readonly terminalCountShiftMax: number;
  /** Максимальный сдвиг таймкодов журнала терминала (мс). */
  readonly terminalTimestampShiftMaxMs: number;
  /** Вероятность (0..1) пропустить строку журнала для Носителя. */
  readonly terminalOmitEntryChance: number;
  /** Подпись, которую Носитель видит вместо авторного действия у генератора. */
  readonly generatorResetLabel: string;
}

/** Контекст текущего этажа для движка искажений. */
export interface V1PerceptionContext {
  readonly world: V1MechanicsWorldState;
  readonly floorIndex: number;
  /** Якорь генератора на текущем этаже; `null` — генератора на этаже нет. */
  readonly generatorAnchorId: string | null;
}

/** Накопленные приватные флаги искажений по участникам. */
export interface V1PerceptionState {
  readonly flagsByParticipant: Map<ParticipantId, readonly PerceptionDistortionFlag[]>;
}

/** Создать пустое состояние движка искажений. */
export function createPerceptionState(): V1PerceptionState {
  return { flagsByParticipant: new Map() };
}

/**
 * Сброс флагов при смене этажа.
 *
 * Флаги относятся к конкретному этажу: на следующем этаже режим может
 * измениться (1-й → 2-й), поэтому старые флаги не должны «протекать».
 */
export function resetPerceptionFlags(state: V1PerceptionState): void {
  state.flagsByParticipant.clear();
}

/** Приватные флаги искажений участника (только его собственные). */
export function getDistortionFlags(
  state: V1PerceptionState,
  participantId: ParticipantId,
): readonly PerceptionDistortionFlag[] {
  return state.flagsByParticipant.get(participantId) ?? [];
}

/**
 * Сдвиг данных терминала.
 *
 * ЧИСТО ФУНКЦИЯ: на входе безличная сводка, на выходе — тоже безличная.
 * Счётчики не могут стать отрицательными, таймкоды не уходят в отрицательные.
 */
export function shiftTerminalSummary(
  summary: V1TerminalSummary,
  shift: V1PerceptionShift,
  omitEntries: boolean,
): V1TerminalSummary {
  const silhouetteCounts = summary.silhouetteCounts.map((zone) => ({
    zoneId: zone.zoneId,
    silhouetteCount: Math.max(0, zone.silhouetteCount + shift.zoneCountOffset),
  }));
  const entries =
    shift.timestampShiftMs === 0
      ? [...summary.entries]
      : summary.entries.map((entry) => ({
          ...entry,
          timestampMs: Math.max(0, entry.timestampMs + shift.timestampShiftMs),
        }));
  return {
    zoneId: summary.zoneId,
    silhouetteCounts,
    entries: omitEntries ? entries.slice(0, Math.max(0, entries.length - 1)) : entries,
    powered: summary.powered,
  };
}

/**
 * Детерминированный расчёт сдвига.
 *
 * Сдвиг одинаков для одного и того же состояния RNG: один seed — один и тот же
 * «сбитый» терминал. Значения — PROTOTYPE-ONLY (V1-05).
 */
export function computePerceptionShift(config: V1PerceptionConfig): V1PerceptionShift {
  const countRange = Math.max(0, config.terminalCountShiftMax);
  const timeRange = Math.max(0, config.terminalTimestampShiftMaxMs);
  const zoneCountOffset = countRange === 0 ? 0 : Math.round((config.rng() * 2 - 1) * countRange);
  const timestampShiftMs = timeRange === 0 ? 0 : Math.round((config.rng() * 2 - 1) * timeRange);
  const omitEntries = config.rng() < config.terminalOmitEntryChance;
  return { zoneCountOffset, timestampShiftMs, omitEntries };
}

/**
 * Фильтр выдачи информационного терминала.
 *
 * Сдвиг применяется **только к Носителю на 1-м этаже**. Для всех остальных
 * (и для Носителя на 2+ этажах) сводка возвращается без изменений.
 */
export function createTerminalFilter(
  state: V1PerceptionState,
  context: () => V1PerceptionContext,
  config: V1PerceptionConfig,
  idGenerator: () => string,
): (summary: V1TerminalSummary, participantId: ParticipantId) => V1TerminalSummary {
  return (summary, participantId) => {
    const ctx = context();
    const player = ctx.world.players.get(participantId);
    if (player === undefined) return summary;
    if (player.role !== 'carrier') return summary;
    if (ctx.floorIndex !== 1) return summary;

    const shift = computePerceptionShift(config);
    upsertFlag(state, {
      distortionId: idGenerator(),
      kind: 'terminal_data_shift',
      targetParticipantId: participantId,
      floorIndex: ctx.floorIndex,
      payload: {
        zoneCountOffset: shift.zoneCountOffset,
        timestampShiftMs: shift.timestampShiftMs,
        ...(shift.omitEntries ? { omitEntries: true } : {}),
      },
      expiresAtTick: null,
    });
    return shiftTerminalSummary(summary, shift, shift.omitEntries);
  };
}

/**
 * Подмена подписи действия в UI оборудования.
 *
 * Работает **только** для Носителя, **только** с 2-го этажа и **только**
 * если на этаже есть генератор (иначе искажения оборудования не активируются).
 */
export function createHoldLabelFilter(
  _state: V1PerceptionState,
  context: () => V1PerceptionContext,
  config: V1PerceptionConfig,
  _idGenerator: () => string,
): V1HoldLabelFilter {
  return (holdKind, participantId, anchorId) => {
    const ctx = context();
    const generatorAnchorId = ctx.generatorAnchorId;
    if (generatorAnchorId === null) return null;
    if (!isCarrierGeneratorHold(ctx, participantId, holdKind, anchorId)) return null;
    return config.generatorResetLabel;
  };
}

/**
 * Валидатор удержания: разрешает Носителю начать «ремонт» генератора на
 * 2+ этаже, даже когда генератор исправен.
 *
 * Стандартные правила A3 ремонт при исправном генераторе отклоняют — здесь
 * Носитель получает другую (ложную) подпись, но авторитетное действие
 * определяется сервером.
 */
export function createHoldValidator(
  state: V1PerceptionState,
  context: () => V1PerceptionContext,
  config: V1PerceptionConfig,
  idGenerator: () => string,
): V1HoldValidator {
  return (input) => {
    const ctx = context();
    const generatorAnchorId = ctx.generatorAnchorId;
    if (generatorAnchorId === null) return null;
    if (!isCarrierGeneratorHold(ctx, input.participantId, input.holdKind, input.anchorId)) return null;
    if (ctx.world.generator.status !== 'online') return null;
    upsertFlag(state, {
      distortionId: idGenerator(),
      kind: 'action_label_substitution',
      targetParticipantId: input.participantId,
      floorIndex: ctx.floorIndex,
      payload: {
        anchorId: generatorAnchorId,
        displayedLabel: config.generatorResetLabel,
        actualAction: 'power_cut',
      },
      expiresAtTick: null,
    });
    return { accepted: true };
  };
}

/**
 * Авторитетное разрешение искажённого удержания Носителя.
 *
 * Если Носитель на 2+ этаже «обслуживает» генератор, сервер **реально**
 * отключает питание (а не восстанавливает его), и UI показывает ложную
 * подпись. Публичная проекция удержания при этом не меняется.
 */
export function createHoldOutcomeResolver(context: () => V1PerceptionContext): V1HoldOutcomeResolver {
  return (input) => {
    const ctx = context();
    if (!isCarrierGeneratorHold(ctx, input.participantId, input.holdKind, input.anchorId)) {
      return { handled: false };
    }
    if (ctx.world.generator.status !== 'online') return { handled: false };
    ctx.world.generator.status = 'sabotaged';
    ctx.world.generator.sabotagedAtFloorIndex = ctx.floorIndex;
    return {
      handled: true,
      terminalEventKind: 'generator_sabotage',
      terminalSummary: 'Отключено питание генератора',
      timelineKind: 'generator_sabotaged',
      timelineSummary: 'Отключено питание генератора',
    };
  };
}

/**
 * Общий признак «искажённого действия Носителя у генератора».
 *
 * Проверки: адресат — Носитель; этаж ≥ 2; на этаже есть генератор; якорь —
 * генератор; действие — ремонт/саботаж генератора.
 */
function isCarrierGeneratorHold(
  ctx: V1PerceptionContext,
  participantId: ParticipantId,
  holdKind: V1HoldKind,
  anchorId: string | undefined,
): boolean {
  const player = ctx.world.players.get(participantId);
  if (player === undefined) return false;
  if (player.role !== 'carrier') return false;
  if (ctx.floorIndex < 2) return false;
  if (ctx.generatorAnchorId === null) return false;
  if (anchorId !== undefined && anchorId !== ctx.generatorAnchorId) return false;
  return holdKind === 'repair_generator' || holdKind === 'sabotage_generator';
}

/**
 * Добавить или обновить флаг искажения.
 *
 * Один и тот же флаг (вид + этаж + адресат) не дублируется: UI может
 * запрашивать подпись многократно, а игрок должен получить один флаг.
 */
function upsertFlag(state: V1PerceptionState, flag: PerceptionDistortionFlag): void {
  const validated = PerceptionDistortionFlagSchema.parse(flag);
  const existing = state.flagsByParticipant.get(validated.targetParticipantId) ?? [];
  const duplicate = existing.some((candidate) => isSameDistortion(candidate, validated));
  if (duplicate) return;
  state.flagsByParticipant.set(validated.targetParticipantId, [...existing, validated]);
}

/**
 * Совпадают ли два флага искажения.
 *
 * Один и тот же флаг (вид + этаж + адресат) не дублируется: UI может
 * запрашивать подпись многократно, а игрок должен получить один флаг.
 * Флаги разных видов и разных этажей — разные флаги и сохраняются вместе.
 */
function isSameDistortion(a: PerceptionDistortionFlag, b: PerceptionDistortionFlag): boolean {
  if (a.floorIndex !== b.floorIndex) return false;
  if (a.kind === 'terminal_data_shift' && b.kind === 'terminal_data_shift') return true;
  if (a.kind === 'action_label_substitution' && b.kind === 'action_label_substitution') {
    return a.payload.anchorId === b.payload.anchorId;
  }
  return false;
}

/** Зависимости фасада искажений. */
export interface V1PerceptionDeps {
  /** Фасад механик A3, в который устанавливаются фильтры и хуки. */
  readonly mechanics: V1Mechanics;
  readonly config: V1PerceptionConfig;
  /** Детерминированный источник идентификаторов флагов. */
  readonly idGenerator: () => string;
}

/**
 * Фасад искажений восприятия Носителя.
 *
 * Подключает к механикам A3 точки расширения:
 *  - фильтр выдачи терминала (1-й этаж);
 *  - подмену подписи действия и авторитетное разрешение удержания (2+ этаж).
 */
export class V1Perception {
  readonly state: V1PerceptionState;
  private readonly mechanics: V1Mechanics;
  private readonly config: V1PerceptionConfig;
  private readonly idGenerator: () => string;

  constructor(deps: V1PerceptionDeps) {
    this.mechanics = deps.mechanics;
    this.config = deps.config;
    this.idGenerator = deps.idGenerator;
    this.state = createPerceptionState();
  }

  /** Текущий контекст этажа для движка искажений. */
  context(): V1PerceptionContext {
    const world = this.mechanics.getWorldState();
    const hasGenerator = this.mechanics.currentFloorHasGenerator();
    return {
      world,
      floorIndex: world.currentFloorIndex,
      generatorAnchorId: hasGenerator ? world.generator.anchorId : null,
    };
  }

  /** Установить фильтры и хуки в механики. */
  install(): void {
    const context = () => this.context();
    this.mechanics.setTerminalOutputFilter(createTerminalFilter(this.state, context, this.config, this.idGenerator));
    this.mechanics.setHoldLabelFilter(createHoldLabelFilter(this.state, context, this.config, this.idGenerator));
    this.mechanics.setHoldValidator(createHoldValidator(this.state, context, this.config, this.idGenerator));
    this.mechanics.setHoldOutcomeResolver(createHoldOutcomeResolver(context));
  }

  /** Сбросить флаги (смена этажа). */
  onFloorChanged(): void {
    resetPerceptionFlags(this.state);
  }

  /** Приватные серверные флаги искажений участника (не отправляются клиенту). */
  getFlags(participantId: ParticipantId): readonly PerceptionDistortionFlag[] {
    return getDistortionFlags(this.state, participantId);
  }

  /**
   * Готовые подписи якорей для UI конкретного участника (без утечки роли).
   *
   * Для Носителя на 2+ этаже с генератором подменяет подпись якоря генератора;
   * для остальных участников возвращает пустую карту (используются штатные подписи).
   */
  getAnchorLabels(participantId: ParticipantId): Readonly<Record<string, string>> {
    const ctx = this.context();
    const generatorAnchorId = ctx.generatorAnchorId;
    if (generatorAnchorId === null) return {};
    const player = ctx.world.players.get(participantId);
    if (player === undefined || player.role !== 'carrier' || ctx.floorIndex < 2) return {};
    return { [generatorAnchorId]: this.config.generatorResetLabel };
  }
}
