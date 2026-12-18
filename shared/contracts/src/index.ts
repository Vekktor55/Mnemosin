/**
 * @mnemosin/contracts — единственный источник истины о типах, сообщениях и ошибках
 * (D112). Ни один другой пакет не объявляет доменные схемы у себя.
 *
 * Версия повышается при любом изменении схем (docs/CONTRACTS_CHANGELOG.md):
 *   0.1.0 — каркас (промпт 1.1)
 *   0.2.0 — промпт 1.2: полный набор схем + поправки K1–K16 по данным мира v1
 *   0.2.1 — 14-й ключ narrative_guidance (conditionNote, D191); env-идентификаторы
 *           провайдеров как строки вместо enum (D192, критерий A1.14)
 *   0.5.0 — промпт 1.8: JournalKind += 'ending_reached' (D237);
 *           промпт 1.9: CommandName += sendPublicMessage/sendPrivateMessage/
 *           sendSystemMessage/sendGMMessage/addNote/grantKnowledge (D246),
 *           EVENT_SUBSCRIBERS.TURN_COMMITTED += 'gm' (D245, F-3.8)
 *   0.6.0 — P02: общие идентификаторы v4, message envelope, пространственные
 *           примитивы (G1/G2/G3), Player/Observer/Developer projections
 *   0.7.0 — Zod 4.6.7: prefault/record/type API и общий формат ошибок HTTP/WS
 *   1.0.0 — P06: strict scene:durable-event envelope, revisioned COLD journal,
 *           durable command idempotency и COLD-backed scene object facts
 *   1.1.0 — Трек A / Шаг A1: FloorManifest + FloorTaskDefinition (D302) —
 *           data-driven граница этажа между серверными механиками и графикой
 *   1.2.0 — Трек A / Шаг A1.2: доменные контракты прототипа v1 (роли,
 *           инвентарь, шприцы, приборы, искажения Носителя, цикл матча,
 *           планируемые v1-сообщения) — аддитивно, без изменения активных
 *           схем P04–P06
 *   1.3.0 — Трек A / Шаг A2: V1TimelineEventKind += жизненные события цикла
 *           (match_started/floor_started/evacuation_started/
 *           deactivation_detected/clean_syringes_issued/match_ended) —
 *           аддитивное расширение enum, прежние значения не менялись
 *   1.4.0 — Трек B / 1-й этаж: FloorManifest.floorId принимает контентный слаг
 *           (Blender-экспорт), tasks допускает пустой список (этаж в наполнении),
 *           visuals.occlusionWalls — конфиг прозрачности южных стен; все
 *           изменения обратно совместимы с прежними манифестами
 *   1.5.0 — Трек A / Шаг A5: персональный match:v1:state и Zod DTO проекций
 *           A4, ответ на передачу, применение шприца, карточка протокола и
 *           структурированная match:v1:error — аддитивно к v1-каталогу
 */
export const CONTRACTS_VERSION = '1.6.0';

// --- базовые
export * from './ids.js';
export * from './time.js';
export * from './errors.js';
export * from './capability.js';
export * from './module.js';

// --- домен
export * from './domain/session.js';
export * from './domain/player.js';
export * from './domain/turn.js';
export * from './domain/action.js';
export * from './domain/state.js';
export * from './domain/location.js';
export * from './domain/visual.js';
export * from './domain/guidance.js';
export * from './domain/resolution.js';
export * from './domain/gm.js';
export * from './domain/jobs.js';
export * from './domain/journal.js';
export * from './domain/chat.js';
export * from './domain/snapshot.js';

// --- DSL
export * from './dsl/state-path.js';
export * from './dsl/conditions.js';
export * from './dsl/triggers.js';
export * from './dsl/effects.js';
export * from './dsl/events.js';
export * from './dsl/rules.js';

// --- события
export * from './events/payloads.js';
export * from './events/subscribers.js';

// --- AI / транспорт
export * from './ai.js';
export * from './transport/views.js';
export * from './transport/http.js';
export * from './transport/envelope.js';
export * from './transport/hot-event.js';
export * from './transport/spatial.js';
export * from './transport/scene.js';
export * from './transport/realtime.js';

// --- World Pack (P03)
export * from './worldpack.js';

// --- Floor Manifest (Трек A / Шаг A1, D302): data-driven граница этажа
export * from './floor-manifest.js';

// --- Доменные контракты прототипа v1 (Трек A / Шаг A1.2): роли, инвентарь,
//     шприцы, приборы, искажения Носителя, цикл матча, планируемые v1-сообщения
export * from './v1/index.js';

// --- конфигурация (D162): доменные понятия CapabilitySchema и ProviderPolicySchema
//     определены в ./capability.js; env-схема и limits.yaml остаются в
//     @mnemosin/config, который ИМПОРТИРУЕТ их отсюда (contracts — leaf).

// --- Единый пространственный движок коллизий (клиент + сервер)
export * from './spatial/collision-engine.js';
