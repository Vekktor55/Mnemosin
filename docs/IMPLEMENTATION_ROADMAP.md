# МНЕМОСИН — IMPLEMENTATION_ROADMAP.md

**Целевая архитектура v4 · Draft 0.1**  
**Дата:** 2026-11-09  
**Статус:** проектный план последовательной реализации; не является подтверждением фактической реализации этапов.  
**Целевой исполнитель:** автономный coding agent (Qwen 3.8 Max).  
**Назначение:** определить рекомендуемый порядок миграции текущего репозитория к архитектуре v4, зависимости между этапами, критерии завершения, обязательные проверки и правила работы coding agent.

> Этот документ задаёт инженерную последовательность. Он не заменяет игровые и технические спецификации, не закрывает открытые вопросы и не разрешает coding agent самостоятельно выбирать недостающие правила игры.

---

## 0. Как использовать roadmap

### 0.1. Главный принцип

Реализовывать МНЕМОСИН следует **последовательными вертикальными срезами**, каждый из которых можно проверить независимо. Не следует поручать агенту единовременно реализовать всю архитектуру v4.

Один этап roadmap — одна ограниченная задача или небольшая группа тесно связанных задач. После этапа должны существовать:

- работающий код в пределах заявленного объёма;
- тесты, подтверждающие поведение;
- обновлённые контракты и документация, если они затронуты;
- отчёт о выполнении и оставшихся вопросах;
- понятная точка, от которой можно продолжать следующую работу.

### 0.2. Что означает статус этапа

В этом документе используются следующие статусы:

- **READY** — зависимости и необходимые решения закрыты; этап можно планировать к реализации.
- **READY WITH PROVISIONAL DETAILS** — можно реализовать инфраструктуру или прототип, но временные параметры должны быть явно помечены и не должны становиться игровым каноном.
- **BLOCKED BY DECISION** — нельзя реализовывать поведение, пока пользователь не утвердит перечисленные решения.
- **DEFERRED** — функция намеренно отложена и не входит в ближайший вертикальный срез.
- **DONE** — статус может выставляться только после проверки критериев завершения и тестов; наличие кода само по себе не означает DONE.

Статус относится к этапу или отдельной задаче, а не ко всему проекту.

### 0.3. Статус технических решений

Как и в связанных спецификациях:

- **СОГЛАСОВАНО** — прямо установлено исходным документом или пользователем.
- **ПРЕДЛАГАЕТСЯ** — рекомендуемая инженерная организация; не является обязательным игровым правилом.
- **ОТКРЫТО** — требует отдельного решения или измерения.
- **PROTOTYPE-ONLY** — временная настройка для тестового среза, не переносить в production/gameplay config без согласования.

### 0.4. Документы, входящие в комплект v4

Coding agent должен использовать следующие документы как единый комплект:

| Документ                    | Ответственность                                                                                                            |
| --------------------------- | -------------------------------------------------------------------------------------------------------------------------- |
| `GAME_DESIGN_V1.md`         | **Источник истины по геймдизайну прототипа v1**: роли, инвентарь, шприцы, приборы, саботаж, границы Post-v1                |
| `SYSTEM_ARCHITECTURE.md`    | Верхнеуровневые границы, стек, слои, безопасность и архитектурные инварианты                                               |
| `HOT_COLD_DESIGN.md`        | Симуляционный tick, владение состоянием, команды и события между HOT/COLD, prediction, interpolation, snapshots и recovery |
| `WORLD_SIMULATION.md`       | Координаты, World Pack, геометрия, движение, коллизии, свет, звук, серверные механики v1 и `FloorTaskDefinition`           |
| `DOLL_AI.md`                | **DEFERRED (post-v1)**: Perception, Memory, Decision, Navigation, Action, тактические профили кукол и захват               |
| `ANDREY_AI.md`              | **DEFERRED (post-v1)**: состояние Андрея, знания, убеждения, память, диалоги, LLM Gateway, бюджет и fallback               |
| `NETWORK_PROTOCOL.md`       | WebSocket envelope, сообщения, авторизация, Player/Observer/Developer projections, reconnect и resync                      |
| `MATCH_LIFECYCLE.md`        | Фазы цикла v1, шлюз, голосование, условия окончания, двухшаговый финал                                                     |
| `IMPLEMENTATION_ROADMAP.md` | Последовательность реализации, два трека (A/B), зависимости, гейты и критерии завершения                                   |
| `в общем2.txt` / «Цикл 48»  | Исходный игровой канон и сводка решений (**исторический** источник для разделов post-v1)                                   |

Если файл в репозитории имеет другое имя или расположен в другом каталоге, агент должен сначала найти его и проверить содержимое. Нельзя создавать копию документа под вторым именем только ради совпадения с этой таблицей.

### 0.5. Приоритет источников

При реализации использовать порядок, зафиксированный в `MATCH_LIFECYCLE.md` и `NETWORK_PROTOCOL.md`:

1. Последнее явное решение пользователя.
2. Положения со статусом **СОГЛАСОВАНО** в соответствующих архитектурных документах.
3. Согласованные положения настоящего roadmap.
4. Исходный канон «Цикла 48» и исходное описание игры.
5. Положения **ПРЕДЛАГАЕТСЯ** — только как проектные варианты.
6. Текущий код — источник истины о том, что реально реализовано сейчас, но не автоматическое основание сохранять устаревшие Turn Engine/GM workflow в целевой v4.

Если две спецификации противоречат друг другу и приоритет источников не разрешает конфликт, агент должен остановиться на затронутом участке, описать конфликт и запросить решение. Нельзя молча выбирать удобный вариант.

---

## P00 Audit Results (2026-11-13)

**Branch:** `arch-v2`  
**Audited Baseline HEAD:** `eb15ccff58a49dc1854ad5b5672c5e1cca60084e` ("Выполнена доработка тестов")  
**First P00 Results Commit:** `a1491af7dbc138ec0b8087cbb09c070b78354f37` (child of `eb15ccf`; "Удалены старые тесты" + audit docs + test changes)  
**Audited Source-Tree Snapshot:** `55ddad6f6c53ae7baabc9c1f753f4c682aec51ea` (child of `a1491af`; audit/roadmap corrections only)  
**P00 Documentation Correction Commit:** `9bd1448cf1c7c411e5f8d7d3ee50840bbf5518fc` (child of `55ddad6`; "Доработка docs"; modifies only the two audit/roadmap documents; does not change the audited source tree)  
**Archive Point:** `main`@`fc62c57` (`stage1-final` tag, commit "довел проект до стадии end_stage_1") — **confirmed Git rollback point; full app restoration not tested**

### Dual-Status Matrix (Actual State / Readiness)

| Phase                      | Actual State                                                                                                                                                                                                                                                                                                                                                                                                              | Readiness                                            | Key Evidence                                                                                                                                                                                                                                                         |
| -------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| P00                        | **PARTIAL** — audit deliverables are complete, but the initial working-tree provenance was not captured and cannot be independently verified                                                                                                                                                                                                                                                                              | READY                                                | Git baseline, CI verified at audited SHA, docs validated, inventory complete, report delivered                                                                                                                                                                       |
| P01                        | **PARTIAL** — `DECISION_REGISTER.md` delivered and recounted: all 136 numbered IDs and 78 inline `ОТКРЫТО` items classified; 56 dedupe groups (3 DUPLICATE / 35 RELATED / 18 SINGLETON); slice load = 3 groups / 5 IDs before contract freeze + 23 provisional rows; awaiting owner review                                                                                                                                | READY (for owner review)                             | See `docs/implementation/DECISION_REGISTER.md`                                                                                                                                                                                                                       |
| P02                        | **PARTIAL (P02-A)** — common spatial contracts and IDs are implemented; the remaining P02 contract/migration/boundary scope is not claimed complete                                                                                                                                                                                                                                                                       | READY WITH PROVISIONAL DETAILS                       | `shared/contracts/src/transport/spatial.ts`, `shared/contracts/src/ids.ts`; spatial input/ACK contract tests in `tests/contract/hot-spatial.test.ts`                                                                                                                 |
| P03                        | **PARTIAL** — spatial World Pack schema, loader, validator and test room are implemented; navigation, doll/client/environment layers and full P03 scope remain                                                                                                                                                                                                                                                            | READY WITH PROVISIONAL DETAILS                       | `shared/contracts/src/worldpack.ts`; `core/src/worldpack/`; `tests/fixtures/worldpack.v4.test.json`; `tests/unit/worldpack.test.ts`                                                                                                                                  |
| P04                        | **DONE (prototype scope)** — isolated HOT runtime, two-player authoritative movement, swept-circle collision, input ACK and diagnostics are implemented                                                                                                                                                                                                                                                                   | READY WITH PROVISIONAL DETAILS                       | `core/src/hot/`; HOT unit/integration/contract tests; D296 in `docs/ARCHITECTURE.md`                                                                                                                                                                                 |
| P05                        | **DONE (prototype scope)** — P05-A server slice (typed WS contracts, lifecycle/auth context, legacy Turn/GM removal, HOT wiring, role projections, keyframe/delta/resync, reconnect, backpressure) and P05-B client slice (v4 WSClient, GridProjection, PixiJS room render, prediction/reconciliation, remote interpolation, Svelte shell, Playwright E2E с RTT/jitter/loss) are implemented and verified on the P03 room | READY WITH PROVISIONAL DETAILS                       | `shared/contracts/src/transport/{realtime,scene}.ts`; `gateways/ws/src/`; `apps/server/src/hot-wiring.ts`; `client/src/game-world/`; `e2e/`; real-WS P03 integration + Playwright E2E; D296/D297 in `docs/ARCHITECTURE.md`                                           |
| P06                        | **DONE (prototype scope)** — SQLite-backed idempotency across processor restart, revisioned COLD journal, real HOT snapshot/runtime recovery, fault-injection windows, strict durable WS channel and COLD-backed reconnect keyframe are implemented and tested; production crash guarantees are not claimed                                                                                                               | READY (prototype) / BLOCKED BY DECISION (production) | Durability decisions HC-06–HC-10 open                                                                                                                                                                                                                                |
| P07                        | **PARTIAL (v1 track A)** — v1 spatial mechanics are scoped in `WORLD_SIMULATION.md` §21 (generator, urn, informational terminal, protocol cards, `FloorTaskDefinition`, server perception flags); gas/filters, hideouts and doll navigation are **POST-V1 / OUT OF SCOPE**; implementation not started                                                                                                                    | READY (greybox)                                      | `docs/GAME_DESIGN_V1.md`; `docs/WORLD_SIMULATION.md` §21; `FloorManifest` (D302)                                                                                                                                                                                     |
| P08A (Doll Baseline)       | **DEFERRED (post-v1)**                                                                                                                                                                                                                                                                                                                                                                                                    | POST-V1                                              | `docs/DOLL_AI.md` — DEFERRED banner; sensor model undecided (DOLL-OPEN-01–03)                                                                                                                                                                                        |
| P08B (Capture Integration) | **DEFERRED (post-v1)**                                                                                                                                                                                                                                                                                                                                                                                                    | POST-V1 / BLOCKED BY DECISION                        | Requires P10 Captured/Stasis states                                                                                                                                                                                                                                  |
| P09                        | **DEFERRED (post-v1)**                                                                                                                                                                                                                                                                                                                                                                                                    | POST-V1                                              | `chat`, `story`, `gm-audit` modules exist as bases; chat is out of v1 scope                                                                                                                                                                                          |
| P10                        | **PARTIAL (v1 lifecycle)** — match lifecycle for v1 is defined (`lobby → floor_active → evacuation → airlock → postgame_guess → postgame_reveal`, `totalFloors: 3..5`, airock/evacuation timers, two-step finale); full match aggregate, lobby and progression systems remain open                                                                                                                                        | READY (v1 lifecycle) / BLOCKED BY DECISION (full)    | `docs/MATCH_LIFECYCLE.md`; role distribution (7–10) and progression rules ML-01–ML-20 open                                                                                                                                                                           |
| P11                        | NOT STARTED                                                                                                                                                                                                                                                                                                                                                                                                               | READY (read-only) / BLOCKED BY DECISION (actions)    | `gm-audit` partial base                                                                                                                                                                                                                                              |
| P12                        | **DEFERRED (post-v1)**                                                                                                                                                                                                                                                                                                                                                                                                    | POST-V1                                              | `docs/ANDREY_AI.md` — DEFERRED banner; scripted fallback first                                                                                                                                                                                                       |
| P13                        | **DEFERRED (post-v1)**                                                                                                                                                                                                                                                                                                                                                                                                    | DEFERRED                                             | Narrative reset/finale; requires P10/P12; ending conditions open                                                                                                                                                                                                     |
| P14 (Parallel / Track B)   | NOT STARTED                                                                                                                                                                                                                                                                                                                                                                                                               | READY WITH PROVISIONAL DETAILS                       | **Track B (author):** Blender graphics, floor themes and design, protocol-card and concrete task content — delivered **only** through `FloorManifest`; art never defines collision geometry. Formal dependencies: P03, P05, D302. Does NOT wait for P08/P10/P12/P13. |
| P15                        | NOT STARTED                                                                                                                                                                                                                                                                                                                                                                                                               | DEFERRED                                             | Requires all prior phases. First vertical slice = P03–P05.                                                                                                                                                                                                           |

### CI Baseline (Verified at Audited SHA `eb15ccf` — CI #18, PR workflow head `eb15ccf` / merge `5d263f5`)

| Run    | SHA                                      | npm ci   | lint                                                                               | typecheck                     | test:unit | test:integration            | Subsequent Steps  |
| ------ | ---------------------------------------- | -------- | ---------------------------------------------------------------------------------- | ----------------------------- | --------- | --------------------------- | ----------------- |
| CI #18 | `eb15ccf` (head)                         | **PASS** | **PASS**                                                                           | **PASS** (95 unit tests pass) | 95 PASS   | **FAIL** (classified below) | NOT RUN (blocked) |
| CI #19 | `a1491af`                                | **PASS** | **FAIL**                                                                           | NOT RUN                       | NOT RUN   | NOT RUN                     | NOT RUN           |
| CI #20 | `55ddad6` (audited source-tree snapshot) | **PASS** | **FAIL** (3 `no-unsafe-finally` in `tests/integration/outbox.test.ts`:248,255,259) | NOT RUN                       | NOT RUN   | NOT RUN                     | NOT RUN           |
| CI #21 | `9bd1448` (PR head)                      | **PASS** | **FAIL** (3 `no-unsafe-finally` in `tests/integration/outbox.test.ts`:248,255,259) | NOT RUN                       | NOT RUN   | NOT RUN                     | NOT RUN           |
| CI #22 | `5c3b6cd` (PR head)                      | **PASS** | **FAIL** (3 `no-unsafe-finally` in `tests/integration/outbox.test.ts`:248,255,259) | NOT RUN                       | NOT RUN   | NOT RUN                     | NOT RUN           |

> CI #21 (PR workflow, head SHA `9bd1448`) and CI #22 (PR workflow, head SHA `5c3b6cd`) both FAIL lint with 3 `no-unsafe-finally` errors in `tests/integration/outbox.test.ts` (lines 248, 255, 259); typecheck, tests and build were not run. Run references: https://github.com/Vekktor55/Mnemosin/actions/runs/43489582778 and https://github.com/Vekktor55/Mnemosin/actions/runs/44047334921.

**Integration Failure Classification (CI #18):**

- Missing `@mnemosin/module-turn` — **stale test dependency**
- `services.turns.submitAction is not a function` — **stale test dependency**
- `buildAIStack is not a function` — **stale test dependency**
- Missing fixtures `locations.stage1.json`, `resolution.ok.json` — **missing fixture**
- Location service: expected `Шлюз`, got `Test Start Location` — **test/fixture mismatch**
- Location service: missing expected exits — **UNKNOWN**
- Location service: `undefined` passed to DB query — **implementation defect (likely)**
- Other location service assertions — **UNKNOWN**

No `contract mismatch` failures identified.

### Critical Blockers (must resolve in P02, not P01)

1. `core/src/session/session-service.ts` calls `this.turns.openTurn()` — broken (requires P10 rewrite or P02 stub)
2. DB schema: `turns`, `actions.turn_id`, `journal_entries.turn_id`, `sessions.currentTurnId` — new migrations needed (P02/P10)
3. `shared/contracts/domain/{turn,gm,gm-review}.ts` legacy schemas still present — delete in P02
4. WS Gateway declares `WsTurnOps`, `WsGmOps`, `WsGmReviewOps` — strip legacy ops in P05
5. Client `GameShell.svelte` / `PlayerApp.svelte` reference deleted `TurnPanel` — rewrite in P05
6. No World Pack schema / loader / validator — design in P03
7. No HOT Runtime — implement in P04
8. No HOT/COLD bridge — implement in P06
9. Doll AI perception/sensor model undecided — decision for P08A production
10. Participant states (Captured/Stasis) not defined — decision in P10
11. Ending conditions / priority table not decided — decision for P13
12. Role distribution rules for 7–10 players — decision for P10 (ML-01–ML-20)

**Note:** `core/src/services.ts` at audited HEAD **receives `TurnServicePort` via DI** (does not create it); `core/src/domain/ports/turn-service.ts` **exists** as a minimal Port interface (`openTurn` only). TypeScript `typecheck` **PASSES** at audited SHA `eb15ccf`. The blocker is architectural (legacy Port still wired), not a compile error.

### Component Decisions Summary

- **KEEP:** `modules/chat`, `gm-audit`, `session`, `story` | `infrastructure/database`, `core/src/turns/journal.ts` (JournalService — standalone, no TurnEngine dep)
- **ADAPT:** `apps/server/src/app.ts`, `gateways/ws-gateway`, `client/src/net/WSClient.ts`, `shared/contracts` (v4 schemas), `core/src/services.ts` (remove TurnServicePort param in P02)
- **REPLACE:** `core/src/session/session-service.ts`, `infrastructure/database/migrations/0000_init.sql`, `client/src/shell/GameShell.svelte`, `client/src/player/PlayerApp.svelte`, `client/src/player/VisualPanel.svelte`
- **REMOVE (done):** `modules/turn`, `gm`, `gm-review`, `ai-director`
- **REMOVE (pending):** `shared/contracts/domain/{turn,gm,gm-review}.ts`, `core/src/domain/ports/turn-service.ts`

### Full Audit Report

📄 **See: `docs/implementation/REPOSITORY_AUDIT.md`** — contains complete baseline, migration table, test classification, CI failure classification, report validity check, risks, and corrected P01/P02 scope.

---

# 1. Целевой результат реализации

## 1.1. Продуктовая цель

Браузерная multiplayer-игра на 6+ игроков с непрерывным перемещением в наклонной 2D-сцене, социальными и дедуктивными системами и выживанием.

**Прототип v1 (декабрь 2026)** конкретизирует цель: социальная дедукция вокруг шприцев, ролей с асимметричной амнезией, безличных улик терминала и приватных сведений. Геймдизайн — `GAME_DESIGN_V1.md`, цикл — `MATCH_LIFECYCLE.md`. Целевой объём v1 — 5 этажей (`totalFloors: 3..5`), шлюз с голосованием и двухшаговый финал; крафт, тактические куклы, Андрей и финал на Э7 — **POST-V1 / OUT OF SCOPE** (§5.3).

Обычная партия должна полностью работать без человеческого GM и без доступности LLM. Необязательный Observer («Бог») не занимает слот игрока, видит всё скрытое игровое состояние и может иметь отдельно выданные полномочия вмешательства.

## 1.2. Целевая техническая основа

- Server: Node.js 22+ / TypeScript, Fastify.
- Transport: WebSocket.
- Contracts: TypeScript + Zod в едином `shared/contracts`.
- Persistence: SQLite + Drizzle через существующий database adapter.
- Client: Svelte 5 + Vite SPA.
- World rendering: PixiJS.
- Art pipeline: Blender → рендер ресурсов → единая палитра/пикселизация → PixiJS.
- Server simulation: HOT, фиксированный шаг 20 Гц на старте.
- Discrete game state: COLD, контролируемые mutations через существующие application/domain boundaries и `StateService`.
- Floor content: декларативный `FloorManifest` (D302) как граница между Треком A и Треком B.
- Doll AI (**post-v1**): детерминированные алгоритмы, не LLM.
- Andrew (**post-v1**): сценарно ограниченный LLM-assisted персонаж с полноценным fallback.

Этот список описывает целевое состояние, а не гарантирует, что перечисленные компоненты уже присутствуют в коде.

## 1.3. Принципы, которые нельзя нарушать ради скорости реализации

1. Сервер — единственный авторитетный источник игровых координат и канонических игровых фактов.
2. Клиент отправляет намерения/команды, но не устанавливает окончательное состояние мира.
3. Частота HOT 20 Гц не равна частоте рендеринга браузера. Клиент отображает сцену независимо, с prediction/interpolation.
4. HOT не вызывает LLM, HTTP-провайдеров и синхронную запись в БД на каждом тике.
5. COLD отвечает за значимые дискретные изменения, владение предметами, роли, заражение, симптомы, задачи этажа, улики, историю и progression (крафт — вне объёма v1).
6. У каждого изменяемого факта один владелец истины.
7. PlayerProjection не содержит скрытые роли, заражение и другие секреты.
8. ObserverProjection видит все скрытые игровые факты, но не должна включать инфраструктурные секреты, API keys или JWT.
9. Право Observer на просмотр отделено от права God Actions; вмешательства проходят через явные команды и audit trail.
10. Куклы используют алгоритмическое поведение и не обладают всеведением (**post-v1**).
11. LLM Андрея не устанавливает канонические факты, не определяет концовки и не управляет HOT (**post-v1**).
12. Недоступность LLM/media provider не должна блокировать основную партию.
13. Crash recovery не равен сюжетной перемотке «Забвение».
14. Открытые игровые правила не превращаются в неявные default constants.
15. Модульный монолит сохраняется, пока измеримая необходимость не обоснует разделение на сервисы.
16. **Ни один прибор v1 не даёт стопроцентного вывода «кто виноват»:** только безличные факты или приватные сведения (`GAME_DESIGN_V1.md` §1).
17. **Серверная логика v1 не зависит от художественных ассетов:** механики проверяются на абстрактной greybox-карте, контент приходит через `FloorManifest`.

---

# 2. Стратегия реализации

## 2.1. Не строить всё сразу

Рекомендуемая стратегия — сначала доказать технический фундамент на минимальной тестовой карте, затем расширить его до полного игрового цикла.

Первый вертикальный срез должен быть очень маленьким:

- одна тестовая комната/зона;
- два тестовых игрока;
- серверная авторитетная сетка и движение;
- препятствие и закрытая дверь;
- браузерный PixiJS renderer;
- scene snapshots;
- client-side prediction для собственного персонажа;
- interpolation удалённого персонажа;
- reconnect и resync;
- одна тестовая кукла с waypoint patrol — после готовности базовой навигации.

Этот срез не обязан содержать роли, крафт, LLM, сюжет или полную карту семи этажей.

## 2.2. Вертикальные срезы, а не только горизонтальные слои

Каждая подсистема должна подключаться к работающему тестовому сценарию. Не следует создавать десятки пустых интерфейсов и каталогов до появления первого end-to-end сценария.

Примеры:

- движение: input → server validation → HOT movement → snapshot → client render;
- открытие двери: interaction command → authorization/rule validation → COLD state commit → COLD→HOT revision → collision/navigation update → client projection;
- захват: Doll AI decision → HOT trigger/capture request → COLD validation and commit → participant state update → floor/child-room projection;
- разговор с Андреем: player request → Andrew state/context → LLM adapter or fallback → response validation → private/public audience projection → journal record.

## 2.3. Прототипы и production-контракты

Временные параметры разрешены только для изолированных прототипов:

- хранить их в централизованном `prototype` config;
- помечать `PROTOTYPE-ONLY`;
- не встраивать в игровые правила и авторские World Packs;
- записывать, какой вопрос они позволяют измерить;
- после эксперимента либо заменить утверждённым решением, либо сохранить как configurable value с явно согласованным статусом.

## 2.4. Параллельная работа

Параллелизировать можно подготовку контента, UI и отдельных доменных спецификаций, но только после согласования публичных контрактов.

Не выполнять параллельно несовместимые изменения в:

- `shared/contracts`;
- WS message catalog;
- владельцах HOT/COLD state;
- `WorldPack` schema;
- Match/Participant lifecycle state machine.

При необходимости назначить один этап/ветку владельцем соответствующей общей схемы, а другие ветки — потребителями.

---

# 3. Сводная карта этапов

Таблица задаёт рекомендуемый порядок, а не календарный график. Сроки не указываются: они зависят от фактического состояния кода, найденных зависимостей и результатов прототипов.

| ID      | Этап                                      | Главный результат                                                  | Зависимости                  | Начальный статус                                                  |
| ------- | ----------------------------------------- | ------------------------------------------------------------------ | ---------------------------- | ----------------------------------------------------------------- |
| P00     | Инвентаризация и baseline                 | Проверенная карта текущего репозитория без функциональной миграции | Нет                          | READY                                                             |
| P01     | Решения и ADR register                    | Реестр блокирующих вопросов и утверждённых временных границ        | P00                          | READY WITH PROVISIONAL DETAILS                                    |
| P02     | Контракты и архитектурные основы          | Единый Zod/WS catalog и безопасные application boundaries          | P00–P01                      | READY WITH PROVISIONAL DETAILS                                    |
| P03     | World Pack и координаты                   | Загружаемая/валидируемая тестовая карта                            | P02                          | READY WITH PROVISIONAL DETAILS                                    |
| P04     | Минимальный HOT movement                  | Серверное авторитетное перемещение и коллизии                      | P03                          | READY WITH PROVISIONAL DETAILS                                    |
| P05     | Network replication + realtime client     | Prediction, reconciliation, interpolation, PixiJS vertical slice   | P02, P04                     | READY WITH PROVISIONAL DETAILS                                    |
| P06     | HOT/COLD bridge и recovery                | Надёжные дискретные события и проверенное восстановление           | P02, P04                     | BLOCKED BY DECISION для persistence guarantees; прототип допустим |
| P07     | Environment и базовые взаимодействия      | Свет, двери, укрытия, газ/фильтры, стимулы и proximity             | P03–P06                      | Часть READY, часть BLOCKED BY DECISION                            |
| A-track | Серверные механики v1 (Трек A)            | Контракты v1, машина состояний матча, механики v1, HUD на greybox  | P02–P06                      | READY (см. §5.1)                                                  |
| B-track | Графика и наполнение этажей (Трек B)      | Blender-слои, темы этажей, карточки и конфиг задач                 | P03, P05, D302               | READY (см. §5.2)                                                  |
| P08     | Doll AI baseline                          | Патруль, восприятие, память, поиск, преследование и захват         | P03–P07                      | BLOCKED BY DECISION для полной сенсорики/захвата                  |
| P09     | COLD gameplay domains                     | Инвентарь, ресурсы, крафт, предметы, evidence, social/sabotage     | P02, P06, P07                | READY WITH PROVISIONAL DETAILS; нужны доменные спецификации       |
| P10     | Match lifecycle                           | Lobby, seed/roles, пролог, этажи, фазы, participant states         | P02, P06, P09                | BLOCKED BY DECISION для ряда правил на 7–10 игроков и progression |
| P11     | Observer и Developer tooling              | Полная Observer view, debug projections, отдельные God Actions     | P02, P05, P06, P10           | Read-only часть READY; actions BLOCKED BY DECISION                |
| P12     | Андрей без LLM и с LLM                    | Scripted lifecycle, memory/beliefs, provider, budget/fallback      | P02, P06, P09, P10           | READY WITH PROVISIONAL DETAILS; открыты диалоговые правила        |
| P13     | Finale, endings и cycle reset             | Детерминированный Ending Resolver и сюжетная перемотка             | P06, P09, P10, P12           | BLOCKED BY DECISION                                               |
| P14     | Art/content pipeline и полные World Packs | Производственный pipeline Blender/World Pack/scene assets          | P03, P05, P07                | READY WITH PROVISIONAL DETAILS                                    |
| P15     | Интеграция, нагрузка и release readiness  | Проверенный вертикальный срез и затем playable alpha               | P00–P14 в необходимом объёме | DEFERRED до готовности функций                                    |

---

# 4. Подробный план реализации

## P00. Инвентаризация текущего репозитория и baseline

**Статус:** READY.  
**Тип:** обязательный аудит без функционального изменения поведения.

### Цель

Установить фактическое состояние ветки репозитория на момент начала реализации. Предыдущие архитектурные документы описывают состояние репозитория на 2026-11-08; перед работой агент обязан проверить актуальную ветку и рабочее дерево.

### Работа агента

1. Проверить текущую ветку, `git status`, незакоммиченные изменения и последние изменения репозитория.
2. Прочитать `README`, архитектурные документы, package manifests, workspaces, scripts и CI configuration.
3. Инвентаризировать:
   - `shared/contracts` и Zod schemas;
   - Fastify routes и WebSocket gateway;
   - auth/session/membership;
   - `StateService`, persistence adapters и Drizzle schema;
   - EventBus/Outbox, idempotency и snapshots;
   - Session/Match/Location/Story/Chat/Journal/Inventory/Items (если присутствуют);
   - Turn Engine, `TURN_*`, GM workflow и старый AI Director;
   - Svelte app, WSClient и текущие views;
   - test suites, architecture tests, dependency-cruiser и lint/typecheck/build.
4. Запустить существующие проверки без изменения кода.
5. Записать фактические команды запуска/проверки и результаты. Не утверждать, что тесты пройдены, если они не запускались.
6. Составить mapping таблицу: `existing component → target v4 role → preserve/refactor/remove/unknown`.
7. Составить список зависимостей от Turn Engine/GM-only contracts.

### Выходные артефакты

- `docs/implementation/REPOSITORY_AUDIT.md` или эквивалентный документ;
- baseline test report;
- migration inventory;
- список рисков и блокеров.

Путь файлов — предложение; сначала проверить принятую структуру `docs/`.

### Критерии завершения

- Актуальная структура проекта подтверждена кодом, а не только README.
- Найдены источники истины для контрактов, state и transport.
- Понятно, какие существующие модули можно сохранить.
- Зафиксированы падающие/неработающие проверки до миграции.
- Функциональный код не изменён.

### Запреты

Не удалять Turn Engine на этом этапе. Не создавать новую реализацию HOT. Не выполнять массовый рефакторинг «для подготовки».

---

## P01. Реестр решений и уточнение архитектурных блокеров

**Статус:** **PARTIAL** — реестр подготовлен и ожидает рассмотрения владельцем проекта.

**Результат (2026-11-17):** создан [`docs/implementation/DECISION_REGISTER.md`](implementation/DECISION_REGISTER.md). Проверены все 136 пронумерованных вопросов (WS 22, HC 14, DOLL-OPEN 19, NET 20, ML 38, AND-OPEN 23) и 78 inline-положений `ОТКРЫТО`; дубли сведены в 56 групп без удаления исходных ID (3 DUPLICATE / 35 RELATED / 18 SINGLETON; 158 членств, 137 ссылок на пронумерованные ID → 136 уникальных, поскольку `ML-18` входит в G25 и G41); классификация — 71 BLOCKER / 46 PROTOTYPE / 22 CONTENT / 18 DEFERRED; для первого вертикального среза P03–P05 отделены 3 группы / 5 ID, требующие решения **до заморозки контрактов** (`WS-02`, `WS-03`/`HC-02`/`NET-02`, `HC-03`), 23 provisional-строки, помеченные `PROTOTYPE-ONLY`, и 103 ID, не требующих решения; ADR не создавались, поскольку в репозитории отсутствует структура ADR.

### Цель

Не допустить, чтобы coding agent принял решения об игровом каноне вместо владельца проекта. Создать единый реестр открытых решений с указанием, какие этапы ими блокируются.

### Работа

1. Сверить открытые вопросы в `SYSTEM_ARCHITECTURE`, `HOT_COLD_DESIGN`, `WORLD_SIMULATION`, `DOLL_AI`, `ANDREY_AI`, `NETWORK_PROTOCOL`, `MATCH_LIFECYCLE`.
2. Удалить дубли из реестра, но сохранить исходные ID документов.
3. Для каждого вопроса записать:
   - формулировку;
   - варианты, если они перечислены в исходной спецификации;
   - влияние на архитектуру/игровой процесс;
   - этапы, которые блокируются;
   - можно ли выполнить интерфейс/прототип, не выбирая правило;
   - кто и каким способом утверждает решение.
4. Разделить вопросы на:
   - **BLOCKER** — без ответа нельзя безопасно реализовать конкретную механику;
   - **PROTOTYPE** — можно измерить на тестовой карте;
   - **CONTENT** — требуется перед production-контентом;
   - **DEFERRED** — не входит в первый playable slice.
5. Подготовить ADR только для решений, которые уже подтверждены; не превращать предложение в согласованное ADR.

### Важные группы блокеров

- World Simulation: coordinate convention, input mode, collider, grid adjacency, gas/light/sound model, World Pack authoring, interaction gating и priority при конкурентных взаимодействиях (см. `WS-01…WS-22`).
- HOT/COLD: durable HOT event guarantee, snapshot interval, rollback/restore semantics, pause-on-persistence-failure, COLD serialization policy и disconnect semantics (см. `HC-01…HC-14`).
- Doll AI: сенсорная трактовка «слепые, слышат», Мнемосин ×1.5, точность локализации стимулов, этажные способности, coordination, detect/capture и перенос (см. `DOLL-OPEN-01…19`).
- Network: input mode/lease, scene update rates, resume/reconnect, private chat semantics, observer actions and visibility, rate limits, protocol compatibility (см. `NET-01…NET-20`).
- Match: room ownership/ready check/invites, role distribution at 7–10, multiple matches, disconnect/AFK/pause, voting threshold/ties, floor support/return, captured player actions/rescue, finale admission and ending precedence (см. `ML-01…38`).
- Andrew: audience and interaction rules, belief/trust semantics, allowed claims, actual provider and budget (см. `AND-OPEN-*`).

### Критерии завершения

- Все решения, требуемые для ближайшего прототипа, имеют владельца/статус.
- Coding agent может точно определить, что ему разрешено реализовывать без уточнения.
- Отложенные сюжетные правила не блокируют тестирование движения.

---

## P02. Общие контракты, application boundaries и миграционная основа

**Статус:** READY WITH PROVISIONAL DETAILS.  
**Зависимости:** P00, P01.

### Цель

Укрепить общие границы до появления параллельных реализаций протокола и состояния.

### Работа

1. Сохранить `shared/contracts` единственным источником Zod contracts для HTTP/WS.
2. Выполнить mapping старых WS-сообщений к целевому протоколу (`preserve / replace / remove / split`).
3. Определить единый message envelope и семантику разных ID согласно `NETWORK_PROTOCOL.md`.
4. Определить общие идентификаторы/типы, которые реально нужны нескольким модулям: `MatchId`, `ParticipantId`, `PlayerId`, `WorldId`, `FloorId`, `WorldEpoch`, `CommandId`, `EventId`, revisions/sequence.
5. Зафиксировать правила импорта и dependency direction. Контракты не должны импортировать runtime-классы сервера или PixiJS.
6. Сохранить Ports & Adapters и modular monolith. Не создавать микросервисы.
7. Ввести/уточнить error envelope, correlation ID, command idempotency и audit event schemas, если это согласовано контрактами.
8. Подготовить Player/Observer/Developer projection interfaces, не смешивая полномочия.
9. Установить migration policy для старых `TURN_*` и GM-only schemas: удалять только после того, как потребители перенесены и tests подтверждают отсутствие использования.
10. Не менять auth handshake/token transport без решения из `NETWORK_PROTOCOL.md`.

### Тесты

- Zod schema positive/negative tests;
- contract version/compatibility tests;
- dependency-cruiser/architecture tests;
- tests на отсутствие секретных полей в Player projection;
- idempotency unit tests для уже существующего механизма или нового wrapper.

### Критерии завершения

- Один источник схем.
- Нет параллельного неофициального WS catalog.
- Существующие полезные adapters/services найдены и переиспользуются.
- Зависимости модулей не нарушают архитектурные правила.
- Старые turn/GM элементы имеют mapping и план удаления.

---

## P03. World Pack и координатная модель

**Статус:** READY WITH PROVISIONAL DETAILS.  
**Зависимости:** P02.

### Цель

Получить независимое от PixiJS описание тестового игрового пространства, которое сервер может загрузить и проверить.

### Работа

1. Закрыть или явно пометить временными вопросы `WS-01`, `WS-02`, `WS-05`, `WS-06`, `WS-20` в пределах прототипа.
2. Определить временную coordinate convention в одном месте, если пользовательское решение ещё не требуется для прототипа.
3. Реализовать базовые value objects: world/grid/cell position и преобразования, согласованные с `WORLD_SIMULATION.md`.
4. Определить минимальный versioned World Pack schema:
   - manifest;
   - geometry;
   - navigation;
   - objects;
   - spawn points;
   - doll waypoints;
   - client assets references;
   - дополнительные слои gas/lighting/acoustics только в объёме, который нужен тестовой карте.
5. Реализовать World Pack loader и validator.
6. Подготовить одну тестовую комнату/зону с полом, стенами, проходом, дверью и точками появления.
7. Проверить совпадение серверной геометрии и данных, используемых для клиентской проекции, без зависимости от рендера.

### Тесты

- grid/world conversion;
- invalid/out-of-bounds cells;
- duplicate IDs/references;
- disconnected or invalid portals;
- malformed geometry/navigation;
- deterministic load/validation output.

### Критерии завершения

Сервер может загрузить и валидировать тестовую карту без PixiJS. World Pack errors понятны, воспроизводимы и привязаны к объектам/координатам.

---

## P04. Минимальный HOT runtime и авторитетное движение

**Статус:** READY WITH PROVISIONAL DETAILS.  
**Зависимости:** P02, P03.

### Цель

Доказать, что сервер может непрерывно симулировать перемещение игроков с фиксированным шагом, не завися от клиентской позиции.

### Работа

1. Реализовать isolated HOT runtime с фиксированным `dt=50 ms` и диагностикой длительности tick.
2. Определить стабильный порядок обработки входящих movement inputs.
3. Подключить World Pack geometry/collision queries.
4. Реализовать server-authoritative movement и базовые collision constraints.
5. Клиентские координаты использовать только как непроверенное намерение/ввод, не как окончательную позицию.
6. Обеспечить input sequence/ack semantics согласно `HOT_COLD_DESIGN.md` и `NETWORK_PROTOCOL.md`.
7. Сделать тестовую симуляцию для двух игроков на одной карте.
8. Добавить tick overrun metrics и контролируемую политику catch-up/overload по HOT/COLD spec. Не пропускать критическое игровое время молча.

### Тесты

- движение в четырёх/диагональных направлениях, если разрешено выбранной input model;
- скорость и ограничения;
- столкновение со стенами и дверями;
- движение у границ карты;
- stale/duplicate/out-of-order input;
- стабильность порядка команд при одинаковом seed/входах;
- tick duration instrumentation.

### Критерии завершения

Два игрока могут непрерывно двигаться на серверной карте, сервер не принимает присланную клиентом конечную позицию и не допускает проход через запрещённые препятствия.

---

## P05. Сетевое scene replication и первый realtime-клиент

**Статус:** DONE (prototype scope).
**Зависимости:** P02, P04.

### Цель

Доказать, что 20 Гц серверной симуляции совместимы с плавным отображением браузерной сцены.

### Работа

1. Реализовать scene keyframe/snapshot и delta semantics согласно сетевой спецификации.
2. Разделить `inputSequence`, `sceneSequence`, event sequence, command ID и world epoch.
3. Сделать Player scene projection и отдельный Observer projection channel/DTO в объёме прототипа.
4. Реализовать PixiJS canvas/application bootstrap внутри существующей Svelte SPA.
5. Реализовать camera, grid-to-screen projection и отрисовку test room.
6. Добавить local prediction собственного персонажа, authoritative reconciliation и interpolation buffer для удалённых сущностей.
7. Клиент должен рендерить независимо от server snapshots; цель визуального прототипа — 60 FPS и выше при доступном оборудовании, но измерять actual frame time.
8. Добавить искусственные RTT/jitter/loss profiles в тестовом окружении. Не считать идеальную localhost-сеть доказательством плавности.
9. Реализовать reconnect → полный актуальный keyframe/resync. Старые movement inputs не должны повторно исполняться после reconnect.
10. Проверить, что PlayerProjection не содержит скрытых ролей и состояния заражения.

### Тесты

- scene sequence/base sequence validation;
- input ACK and reconciliation;
- remote interpolation with jitter;
- dropped snapshot and resync;
- player projection privacy;
- browser test на два движущихся персонажа;
- измерение frame time и input-to-visual response.

### Критерии завершения

Два игрока видят друг друга в одной тестовой комнате; собственное движение визуально реагирует сразу, удалённое движение сглаживается; после пропуска snapshots/reconnect клиент восстанавливает актуальное состояние. Качество проверено с искусственными задержками и документировано.

**P05-A (server slice) — DONE:** typed WS contracts, server lifecycle/auth context, legacy WS Turn/GM removal, P04 HOT runtime/scheduler wiring, separate Player/Observer projections, scene keyframe/delta/resync, reconnect and backpressure/coalescing implemented and tested against the P03 room.

**P05-B (client slice) — DONE (prototype scope):** v4 `WSClient` (welcome→client-ready→keyframe→ready, RTT ping/pong, resync on gap/epoch change, reconnect без replay movement inputs), pure `GridProjection`, PixiJS v8 room renderer (60 FPS, depth-sorted, pixel-art `antialias:false`), client prediction + authoritative reconciliation, remote interpolation ring buffer с bounded extrapolation, переписанный Svelte shell (удалены TurnPanel и legacy chat/turn/GM), и Playwright E2E с искусственным RTT/jitter/loss, измеряющий FPS / frame time / input-to-visual.

**PROTOTYPE-ONLY параметры движения/сети:** `speed = 2 cells/s`, `radius = 0.2`, `epsilon = 1e-9`, `dt = 50 ms` (20 Гц), `input lease = 100 ticks`; interpolation delay ≈ 100 мс, extrapolation limit ≈ 100 мс, отправка input ≈ 20 Гц; сетевые лимиты (`wsAuthTimeoutMs`, per-IP budget, `wsMaxPayloadBytes`, `inputRatePerSecond`, heartbeat, `schedulerRecoveryIntervalMs`). Всё — конфигурация прототипа, не игровой канон; `NET-01..NET-20` остаются открытыми.

---

## P06. HOT/COLD bridge, durable events и crash recovery foundation

**Статус:** DONE (prototype scope). Production durability guarantees остаются **BLOCKED BY DECISION** до закрытия `HC-06…HC-10`.
**Зависимости:** P02, P04.

**Prototype evidence (2026-11-25):** HOT/COLD processors используют существующий `IdempotencyService`/`CommandRunner`, поэтому replay после создания нового processor не повторяет mutation/journal/outbox. `cold_to_hot_committed` хранит саму revisioned command; recovery восстанавливает реальный `HotRuntime`, применяет post-snapshot revisions на границе тика и идемпотентно replay'ит committed/pending events. Crash harness выполняет реальные commit/restart окна и возвращает `transientTicksLost`/`recoveryOrder`. `scene:durable-event` имеет строгий payload и отдельный reliable FIFO; reconnect получает свежий COLD-backed keyframe. `matchId` (матч) и `sessionId` (COLD-сессия) — разные идентификаторы (D300): processors мутируют явно переданную сессию, а проверка match-контекста живёт в recovery и HOT runtime. Это не narrative reset и не production guarantee.

**Fail-closed контур (2026-11-26, по итогам независимого аудита):** COLD-процессоры привязаны к `matchId` обслуживаемой сессии, поэтому событие/команда чужого match отклоняются **до транзакции** и не попадают в journal/GameState (D300). Recovery fail-closed на несовпадении `matchId`/`worldEpoch` у committed-записей durable-журнала — проверка идёт **до фильтрации**, иначе COLD сохранил бы mutation, который HOT никогда не применит; `targetSnapshot` обязан принадлежать целевой сессии (D301). Crash harness при ошибке recovery читает durable-журнал (обязательная зависимость: без него нельзя отличить сохранённое в COLD событие от потерянного) и не помечает уже сохранённые события потерянными; счётчики failure-ветки отражают фактическое durable-состояние. Окно отката transient state измеряется по явно заданному crash-тику либо оценивается по последнему durable-событию с явным указанием источника, а при отсутствии снапшота измерение не выполняется (`no-snapshot`). Переполнение журнального окна (5000 записей) определяется по запросу limit+1 и даёт fail-closed в recovery, в проверке ревизий COLD-команд и в crash-harness. Recovery дополнительно сверяет `matchId` recovery point с match обслуживаемого COLD-процессора до restore/мутаций. Production guarantees по `HC-06…HC-10` по-прежнему не заявляются.

### Цель

Установить надёжную границу между непрерывной симуляцией и долговременными игровыми изменениями.

### Работа

1. Реализовать типизированные `ColdToHotCommand` и `HotGameplayEventEnvelope`.
2. Ввести ревизии для COLD → HOT updates и детерминированное применение на границе tick.
3. HOT events должны содержать event ID, match/world epoch, tick/time context, actor/source refs и correlation metadata в рамках согласованной схемы.
4. COLD processor выполняет domain validation, idempotency и mutations через `StateService`.
5. ACK на durable event выдаётся только после подтверждённой фиксации COLD mutation.
6. Повторная доставка одного event не должна повторять игровой эффект.
7. Отделить ephemeral scene updates от durable gameplay events. Scene delta coalescing не должно терять durable events.
8. Реализовать очередь/Outbox или согласованный механизм доставки, опираясь на фактическую persistence architecture. Не вводить вторую независимую систему доставки без необходимости.
9. Определить snapshot versioning и consistent recovery point.
10. До принятия решения о rollback transient HOT state реализовать crash/restart harness, который показывает фактические потери и порядок восстановления.
11. Не считать crash recovery сюжетной перемоткой.

### Блокирующие решения

- `HC-06`: надёжная фиксация HOT events до потери процесса;
- `HC-07`: snapshot interval;
- `HC-08`: допустимый rollback transient state;
- `HC-09`: условия pause/stop match при проблеме persistence;
- `HC-10`: модель сериализации COLD mutations.

### Тесты

- duplicate HOT event;
- event delivered before/after commit;
- COLD processor failure and retry;
- COLD→HOT revision ordering;
- process restart between HOT event and COLD commit;
- restore from snapshot + durable events;
- no duplicate item/filter/capture result after replay.

### Критерии завершения

Команда и событие имеют определённую семантику commit/ACK/retry; тесты подтверждают, какие данные сохраняются и как восстанавливаются после crash. Production guarantees не заявляются до закрытия перечисленных вопросов.

---

## P07. Пространственная среда и базовые взаимодействия

**Статус:** READY WITH PROVISIONAL DETAILS; часть игровых правил требует решений.  
**Зависимости:** P03–P06.

### Цель

Добавить минимальные механики окружающей среды, которые непосредственно поддерживают исследование и тактику.

### Порядок внутри этапа

1. Door state + dynamic geometry revision.
2. Light switch state + gameplay illumination query + client visual overlay.
3. Hideout enter/exit + occupancy + concealment query.
4. Proximity enter/exit transitions и hysteresis.
5. Газовое поле и точечный запрос уровня загрязнения.
6. Активный фильтр и deterministic consumption.
7. Локальные WorldStimulus types и bounded propagation.
8. Связать стимулы с Perception port, но не реализовывать полноценный Doll AI до P08.

### Работа

- Сервер валидирует взаимодействие по авторитетной позиции, world/room context и permissions.
- COLD владеет долговременными состояниями объектов/команд, HOT получает runtime revision и учитывает их в пространственных запросах.
- Переходы proximity генерируются на enter/exit, а не на каждом tick.
- Укрытие не является абсолютной неуязвимостью.
- Глобальная шкала шума не вводится.
- Визуальный свет и gameplay illumination согласованы, но вычисляются разными подсистемами.
- Газ не моделируется как particles/falling-sand (**газ и фильтры — вне объёма v1**).

### Блокирующие вопросы

См. `WS-08…WS-18`, `WS-21…WS-22`, `HC-11…HC-12` и соответствующие открытые пункты `WORLD_SIMULATION.md`. Для базового прототипа допустимы `PROTOTYPE-ONLY` значения, но только в отдельной конфигурации.

### Тесты

- door open/close changes collision/navigation revision once;
- light state and gameplay illumination query;
- proximity hysteresis/no repeated enter events;
- **v1:** `hold`-прогресс, предметы и передача, заражение/очистка, урна, генератор, информационный терминал, личные карточки, саботаж и Fake Task — на greybox-карте;
- **v1:** приватность — результат проверки, скрытый слот и флаги искажений не попадают в чужие проекции;
- **v1:** журнал терминала и счётчики силуэтов безличны (газ/фильтры — вне объёма v1);
- stimulus locality, occlusion and expiry once agreed;
- simultaneous interaction/capture race scenarios once priority is decided.

### Критерии завершения

Тестовая карта поддерживает двери, переключатель света и выбранные environment queries. Все действия
проходят server validation, state ownership и event semantics соблюдены. **Для прототипа v1:** сервер
реализует механики v1 на **greybox-карте** через `FloorManifest` и 4 примитива, а художественные
ассеты не влияют на результат действий (D302).

---

## P08. Doll AI baseline и вертикальный срез захвата

> **Статус для прототипа v1: DEFERRED (Post-v1 / Out of Scope).** Куклы, захват и pathfinding для
> автономных агентов **не реализуются** в v1 (`docs/GAME_DESIGN_V1.md` §11,
> `docs/MATCH_LIFECYCLE.md` §12, `docs/DOLL_AI.md` — DEFERRED). Этап сохраняется как target vision
> и будет пересмотрен после проверки базового цикла социальной дедукции.

**Статус:** BLOCKED BY DECISION для полной сенсорики и захвата; прототип patrol допустим.  
**Зависимости:** P03–P07 и базовые participant states из P10 (можно временно использовать test harness).

### Цель

Реализовать одну куклу как алгоритмического агента — без LLM — и проверить полный цикл патруля/реакции/преследования/захвата после закрытия необходимых игровых правил.

### Последовательность

1. Doll Definition и runtime state.
2. Navigation waypoint patrol по существующему Navigation API.
3. Perception stimulus routing.
4. Ограниченная Memory с provenance и TTL.
5. FSM/Decision и стабильные transition rules.
6. Search/Investigate/Pursuit после согласования сенсорной модели.
7. Capture request → COLD validation/commit → participant `Captured/Stasis` state.
8. Перенос большой куклой в Детскую после определения роли обычной/большой куклы и условий прерывания.
9. Floor Tactical Profiles и прогрессия Э1–Э6.
10. Coordination/blackboard только после решения об информационном обмене.

### Не делать до согласования

- не выбирать самостоятельно трактовку «слепая кукла» vs световой/направленный detection;
- не применять ×1.5 к произвольно выбранному сенсорному радиусу;
- не делать куклу всеведущей;
- не добавлять открывание дверей/обыск укрытий куклой без утверждённых правил;
- не реализовывать полноценную тактическую координацию только потому, что она архитектурно предусмотрена.

### Тесты

- waypoint patrol determinism;
- stimulus provenance/locality/TTL;
- no omniscient target acquisition;
- memory expiry;
- blocked path and replan;
- multiple doll tie-breaks;
- capture idempotency;
- player remains in match and is not removed;
- replay with same inputs/seed where deterministic behavior is promised.

### Критерии завершения

Одна кукла предсказуемо патрулирует и реагирует только на разрешённые стимулы. После утверждения сенсорики и capture rules она корректно захватывает игрока через COLD, не удаляя его из партии. Этажные профили конфигурируются данными.

---

## P09. COLD gameplay domains

> **Статус для прототипа v1: DEFERRED (Post-v1 / Out of Scope)** для крафта и расширенных доменов.
> **В объёме v1** (Трек A, подэтапы A2–A3) реализуются только домены, перечисленные в
> `docs/GAME_DESIGN_V1.md`: роли, инвентарь, шприцы и нейтрализатор, урна, генератор, информационный
> терминал, личные карточки и задачи этажа. Крафт, расширенный пул ролей и вторая PvE-фаза — вне v1.

**Статус:** READY WITH PROVISIONAL DETAILS; детальная реализация требует отдельных доменных спецификаций.  
**Зависимости:** P02, P06, P07.

### Цель

Реализовать доменные правила, которые не должны находиться внутри HOT simulation или клиентского UI.

### Области

- Inventory / item ownership / transfer;
- Resources / filters / distribution journal;
- Crafting stations / recipes / components / quality resolution;
- Evidence / documents / authored true/distorted variants / authenticity;
- Social / chat / whisper / notes / contact traces;
- Infected sabotage / private objectives / item corruption;
- devices and their corruption state;
- Journal / Story integration.

### Обязательная подготовка

В текущем комплекте архитектурных документов не все перечисленные домены имеют отдельную полную реализационную спецификацию. До существенной реализации coding agent должен:

1. проверить существующие модули и tests;
2. извлечь подтверждённые правила из «Цикла 48»;
3. перечислить недостающие схемы, state transitions и permissions;
4. при необходимости предложить отдельные спецификации `ITEMS_AND_INVENTORY.md`, `CRAFTING_AND_RESOURCES.md`, `EVIDENCE_AND_SOCIAL.md`;
5. не придумывать рецепты, численные стоимость/расход, состав ролей, правила проверки и private channel policy.

### Рекомендуемый порядок

1. Item definitions and ownership.
2. Resource/filter ledger and active filter integration.
3. Device/object corruption and authenticity states.
4. Crafting pipeline with deterministic resolution.
5. Evidence/document access and true/distorted content selection.
6. Chat/whisper/note/trace privacy integration.
7. Sabotage commands, frequency limits and audit.

### Критерии завершения

Каждый домен имеет одного владельца состояния, typed command/event contracts, server-side authorization, idempotency, persistence tests, privacy tests и понятную связь с Match lifecycle.

---

## P10. Match aggregate, lobby и progression

> **Статус для прототипа v1: PARTIAL (v1 lifecycle).** Машина состояний фаз матча v1 определена в
> `docs/MATCH_LIFECYCLE.md` (`lobby → floor_active → evacuation → airlock → postgame_guess →
postgame_reveal`, `totalFloors: 3..5`, таймеры шлюза и эвакуации, двухшаговый финал) и реализуется
> в Треке A (подэтап A2). Полный match aggregate, lobby-механики, progression-правила и роли для
> 7–10 игроков остаются **BLOCKED BY DECISION**.

**Статус:** BLOCKED BY DECISION для полной реализации; базовый aggregate/state machine можно проектировать.  
**Зависимости:** P02, P06, P09; World Pack loader из P03.

### Цель

Оркестрировать полноценную партию, не перенося её progression в HOT tick и не возвращая Turn Engine.

### Последовательность

1. Match aggregate и separation of lifecycle status / progression stage / floor phase.
2. Lobby membership, invitation/ready/start preconditions после решения ML-01…ML-05.
3. Scenario Configuration: seed, version, roles, corrupted items, doll profile selection; validation before start.
4. Prologue/Shuttle start stage.
5. Five phases of floors E1–E6 as COLD progression states; HOT simulation continues while phases change.
6. Participant statuses and locations: active group, left-behind support, captured/stasis; no player elimination.
7. Floor transitions as explicit COLD command, with World Pack/world epoch lifecycle.
8. Floor milestones and authored reveal events, integrated through domain ports.
9. Recovery/resume same Match after disconnect/crash, distinct from narrative loop reset.
10. Post-match result and audit.

### Блокирующие вопросы

- ML-01…ML-07 для room/start/disconnect/pause;
- ML-04 role distribution for 7–10 players;
- ML-08…ML-15 for thresholds, ties, support/return and phase completion;
- ML-16…ML-20 for captured player and rescue behavior.

### Тесты

- valid/invalid lobby start;
- role/scenario configuration constraints;
- deterministic configuration from seed;
- legal/illegal progression transitions;
- floor phase changes do not stop HOT runtime;
- participant left-behind/captured remains a match member;
- duplicate transition commands are idempotent;
- reconnect does not silently alter participant gameplay state;
- floor/world epoch transition and resync.

### Критерии завершения

Полный тестовый lifecycle от создания комнаты до Э6 работает на явно утверждённом составе участников и конфигурации. Неутверждённые варианты игроков/голосований остаются недоступными, а не получают неявные правила.

---

## P11. Observer («Бог») и Developer tooling

**Статус:** read-only Observer projection READY; God Actions BLOCKED BY DECISION.  
**Зависимости:** P02, P05, P06, P10.

### Цель

Разделить полную видимость состояния партии, вмешательства наблюдателя и техническую диагностику разработчика.

### Observer

- необязателен и не занимает player slot;
- видит всё скрытое игровое состояние: роли, заражение, истинные состояния предметов, скрытые события, факты/убеждения Андрея и внутреннее состояние кукол в пределах gameplay state;
- получает отдельную серверную ObserverProjection;
- не получает infrastructure secrets, credentials, provider API keys или данные других матчей;
- не использует PlayerProjection как источник и не собирает секреты на клиенте из player payloads.

### God Actions

- каталог допустимых команд должен быть утверждён отдельно;
- команды проходят permission check, domain validation, idempotency и audit;
- просмотр не автоматически даёт право вмешательства;
- вопросы о видимости вмешательства игрокам и допустимых вмешательствах остаются открытыми (`ML-33…38`, `NET` observer items).

### Developer tooling

- DeveloperProjection отдельно от Observer;
- debugging может включать tick traces, Doll AI decisions, Andrew request traces и replay fixtures;
- GM Review существует только в development/test;
- Developer tools не должны входить в production player/observer permissions по умолчанию.

### Критерии завершения

Observer видит скрытую игровую картину, Player не получает скрытые поля, Developer diagnostics отделены от gameplay, God Actions доступны только после утверждения каталога и полностью журналируются.

---

## P12. Андрей: сначала scripted core, затем LLM

> **Статус для прототипа v1: DEFERRED (Post-v1 / Out of Scope).** Андрей, LLM-сервис и
> belief/relationship-память **не реализуются** в v1 (`docs/GAME_DESIGN_V1.md` §11,
> `docs/ANDREY_AI.md` — DEFERRED). Базовый цикл v1 обязан проходить без LLM.

**Статус:** READY WITH PROVISIONAL DETAILS; часть dialog/privacy rules открыта.  
**Зависимости:** P02, P06, базовые COLD/Match state из P09–P10.

### Последовательность

1. Андрей без LLM: Narrative State, Knowledge, Beliefs, Relationships (только если модель утверждена), история и StateService integration.
2. Scripted/echo/failing provider для тестов и fallback.
3. Prompt Builder с минимально необходимым контекстом и untrusted player text.
4. Structured response schema и validator; claims/belief updates — только предложения, не world mutations.
5. LLM Gateway и существующий AI_PROVIDER adapter, если он подходит после аудита.
6. Token/request budget, estimate vs actual usage, queue, timeout, rate limit, circuit breaker, cache и fallback.
7. Narrative arc по Э1–Э7 через authored triggers; LLM только формулирует разрешённую реплику.
8. Observer/Developer projections и developer-only GM Review.
9. Playtest latency/token usage и budget tuning.

### Условия безопасности

- Андрей не изменяет canon, роли, предметы и Match progression напрямую.
- Beliefs не сливаются с World Truth автоматически.
- Ошибки, устаревшие знания и доверие к ложной информации — контролируемые игровые свойства.
- Ответы не проходят обязательный человеческий review в production.
- Любая ошибка или недоступность провайдера приводит к timeout/fallback, не к зависанию партии.

### Критерии завершения

Партия и сюжетная арка Андрея работают с scripted provider при полном отключении LLM. При доступном провайдере LLM формирует валидированные реплики; бюджет/latency/fallback измеряются и видны в Developer diagnostics.

---

## P13. Finale, Ending Resolver и narrative reset

> **Статус для прототипа v1: DEFERRED (Post-v1 / Out of Scope).** Narrative reset, множественные
> концовки и Ending Resolver **не реализуются** в v1. Финал v1 — двухшаговый и без таймера:
> `postgame_guess` (догадки при скрытых ролях) → `postgame_reveal` (раскрытие ролей + хронология
> 4–6 событий) — см. `docs/MATCH_LIFECYCLE.md` §10.

**Статус:** BLOCKED BY DECISION.  
**Зависимости:** P06, P09, P10, P12.

### Цель

Реализовать финал как детерминированную проверку канонических игровых фактов, а не как решение LLM.

### Работа до закрытия правил

- определить immutable/authoritative records для syringe quality, treatment target, identity/name condition, Neofron substitution, developer's reagent validity, active/captured/left-behind participants;
- реализовать tests для хранения и доступа к финальным фактам;
- создать interface/placeholder EndingResolver без выдуманного precedence;
- разделить technical crash recovery и narrative reset abstractions.

### После закрытия ML-21…ML-32

1. Утвердить минимальное число активных участников на Э7 для всех размеров партии.
2. Утвердить ending precedence, включая конкурирующие условия Доминации и инъекции.
3. Утвердить роль имени «Алиса» в Идеальной концовке.
4. Утвердить последствия испорченного антидота для новых заражённых и условий концовок.
5. Утвердить адаптацию Забвения под 6–10 игроков.
6. Утвердить Match vs Cycle identity, reset rules и meta-memory.
7. Утвердить невозможность перемотки после Кристаллизации.
8. Реализовать EndingResolver с таблицей decision cases и regression tests.

### Критерии завершения

Для каждого набора канонических финальных фактов существует однозначный, воспроизводимый результат. LLM не выбирает и не изменяет концовку. Crash recovery не запускает новую сюжетную итерацию.

---

## P14. Production art/content pipeline и World Packs

**Статус:** READY WITH PROVISIONAL DETAILS.  
**Зависимости:** формальные — P03, P05, P07. P02 — предварительное условие для стабилизации общих contracts/schemas. Production-геометрия остаётся server-authoritative. Нет зависимости от P08/P10/P12/P13.

### Работа

1. Утвердить authoring format World Pack (см. `WS-20`).
2. Создать pipeline Blender exports → quantization/palette → nearest-neighbor upscale → atlas/background assets.
3. Ввести asset manifest и стабильные IDs, связывающие art assets с world objects.
4. Реализовать Baked Room renderer и Tile-based Area renderer.
5. Согласовать projection matrix и depth sorting на test scene.
6. Реализовать визуальный слой динамического света отдельно от gameplay illumination.
7. Подготовить одну законченную комнату и один перестраиваемый участок.
8. Ввести World Pack validation в build/test pipeline.
9. Не использовать изображения как источник коллизий, навигации или канонических фактов.

### Критерии завершения

Одна baked room и одна tile-based area используют ту же серверную геометрию, объекты совпадают с interaction/collision positions, палитра и pixel scaling проверяются автоматизированно/визуально.

---

## P15. Сквозная интеграция, нагрузочное тестирование и playable alpha

**Статус:** DEFERRED до готовности требуемых вертикальных срезов.

### Цель

Подтвердить работоспособность ключевых систем вместе, а не только по отдельности.

### Проверки

1. 6–10 игроков, если соответствующий role/lobby ruleset утверждён.
2. Один Observer с полной ObserverProjection.
3. Реалистичное число активных кукол и объектов World Pack.
4. HOT tick duration/overrun и очереди HOT↔COLD.
5. 20 Hz server simulation при браузерном render loop, prediction/interpolation.
6. RTT/jitter/loss and reconnect scenarios.
7. Database interruption/restart/crash recovery.
8. Privacy tests для Player/Observer/Developer projections.
9. LLM provider unavailable/timeout/rate limit/budget exhausted.
10. Повтор/дублирование commands and events.
11. Deterministic replay/seed fixtures в пределах обещанной семантики.
12. End-to-end scenario: исследование → локальный стимул → кукла реагирует → игрок скрывается/захвачен → COLD state updates → другие клиенты получают правильные projections.
13. End-to-end scenario: разговор с Андреем при валидном LLM response и при fallback.
14. End-to-end scenario: disconnect/reconnect в разных participant states.

### Критерии alpha

- Основной игровой срез можно пройти без обязательного GM и без LLM.
- Нет подтверждённых утечек скрытых ролей/состояний в PlayerProjection.
- HOT simulation не зависит от LLM/DB на каждом тике.
- Crash recovery поведение соответствует утверждённым гарантиям.
- Игровые действия и финальные исходы определяются сервером.
- Известные ограничения и незавершённые системы перечислены в release notes.

---

# 5. Два параллельных трека дальнейшей разработки (прототип v1)

**СОГЛАСОВАНО (декабрь 2026).** После завершения P00–P06 дальнейшая работа по прототипу v1
разделяется на **два параллельных трека**. Граница между ними — декларативный `FloorManifest`
(D302 в `docs/ARCHITECTURE.md`, §4.5 в `docs/SYSTEM_ARCHITECTURE.md`).

## 5.1. Трек A — серверные механики (агент)

Владелец: server-side разработчик (агент).

| Подэтап | Содержание                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            | Выход                                                                                                   |
| ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| A1      | **DONE (2026-12-10)** — контракты v1 в `@mnemosin/contracts`: `FloorManifest`, `FloorTaskDefinition`, 4 примитива, роли, инвентарь, шприц, приборы, флаги искажений                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | strict Zod-схемы + contract tests                                                                       |
| A1.1    | **DONE (2026-12-09)** — data-driven слой этажа: `FloorManifestSchema` + `FloorTaskDefinitionSchema` (4 закрытых примитива), загрузчик и кросс-валидация в `core/src/worldpack/floor-manifest.ts`, greybox-фикстура `tests/fixtures/floor-manifest.v1.greybox.json` (без `visuals`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | strict Zod-схемы + contract/unit tests; `CONTRACTS_VERSION` 1.1.0                                       |
| A1.2    | **DONE (2026-12-10)** — доменные контракты v1 в `shared/contracts/src/v1/`: роли (Мирный, Детектив, Носитель, Осознанный предатель) + асимметричная амнезия и приватная проверка, инвентарь (активный + скрытый слот), шприц (clean/contaminated, отложенные симптомы), нейтрализатор, приборы (генератор, урна, терминал, установка очистки), карточка протокола, `PerceptionDistortionFlag`, цикл матча/шлюз/postgame, планируемые v1-сообщения (10 клиентских + 12 серверных, отдельный конверт)                                                                                                                                                                                                                                                                                                                   | strict Zod-схемы + contract tests; `CONTRACTS_VERSION` 1.2.0                                            |
| A2      | **DONE (2026-12-10)** — серверная машина состояний матча v1 в `core/src/match/`: `V1MatchLifecycle` (граф фаз `lobby → floor_active → evacuation → airlock → postgame_guess → postgame_reveal`, разгонный 1-й этаж, выдача 2 чистых шприцов на выходе из 1-го шлюза, окно эвакуации 10–20 с → наблюдатели для опоздавших, шлюз 90–120 с + досрочная готовность + голосование с изгнанием без раскрытия роли, датчик дезактивации, все условия окончания, двухшаговый финал без таймера с хронологией 4–6 событий), публичная проекция без ролей/имён, COLD-команды с монотонной ревизией и инкрементом `worldEpoch`                                                                                                                                                                                                   | COLD-сервис + unit/integration тесты; `CONTRACTS_VERSION` 1.3.0                                         |
| A3      | **DONE (2026-12-10)** — серверная доменная логика v1 в `core/src/v1/`: `V1Mechanics` (фасад) + `roles.ts` (детерминированное распределение ролей через инжектируемый RNG, асимметричная амнезия, контактная проверка Детектива с приватным «остаточным химическим фоном»), `inventory.ts` (1 активный + 1 скрытый слот, двусторонняя передача, заражение Предателем с лимитом 1/этаж и отложенными симптомами, нейтрализатор и установка очистки с паузой при саботаже), `devices.ts` (генератор с саботажом/ремонтом и кулдауном, урна с безличной записью, информационный терминал со сводкой по зонам и журналом без имён), `tasks.ts` (движок 4 примитивов `FloorTaskDefinition` с проверкой `availability`); публичное удержание не раскрывает вид действия (ремонт/саботаж, урна/сброс улики, задача/Fake Task) | серверные правила + 49 unit/integration тестов; точки расширения A4 (фильтр терминала, подмена подписи) |
| A4      | **СЛЕДУЮЩИЙ** — проекции и приватность: Player/Observer DTO без ролей, заражения, скрытых слотов и приватных улик; искажения восприятия Носителя (Неофрон) на базе готовых точек расширения A3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        | privacy-тесты на реальном JSON                                                                          |
| A5      | Сетевой слой v1: сообщения `hold`, предметов, сканирования, терминала, голосования, догадок и хронологии (§8 `NETWORK_PROTOCOL.md`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | WS-контракты + real-WS integration                                                                      |
| A6      | Минимальный HUD клиента на **greybox-карте**: инвентарь, прогресс удержания, терминал, приватные уведомления                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          | браузерная проверка механик v1                                                                          |

**Правила Трека A:**

- не зависеть от художественных ассетов; механики проверяются на абстрактной greybox-карте;
- не хардкодить тематические задания — только примитивы и конфиг;
- геймдизайн берётся из `docs/GAME_DESIGN_V1.md`, цикл — из `docs/MATCH_LIFECYCLE.md`;
- не реализовывать Post-v1 системы (§5.3).

## 5.2. Трек B — графика и наполнение этажей (автор)

Владелец: контент-автор (внешний/параллельный поток).

| Подэтап | Содержание                                                                                     | Выход                             |
| ------- | ---------------------------------------------------------------------------------------------- | --------------------------------- |
| B1      | Графика этажей в Blender: baked room и/или tile-based 3/4 oblique area, палитра, nearest/point | Albedo + Normal + Data слои       |
| B2      | Тематика и дизайн этажей (например, 1-й этаж — приёмная/регистратура)                          | `FloorManifest` для каждого этажа |
| B3      | Наполнение карточек и конкретных задач из 4 примитивов (без новых примитивов)                  | конфиг задач этажа                |
| B4      | Визуальные проверки: соответствие серверной геометрии, силуэты в темноте, читаемость терминала | визуальный acceptance checklist   |

**Правила Трека B:**

- поставлять контент **только** через `FloorManifest` и конфиг задач;
- арт **не задаёт** collision geometry, зоны, якоря и условия задач;
- новый примитив — невозможен: набор закрыт (`hold`, `pickup_insert`, `keypad`, `read`);
- замена арта не должна требовать изменения серверного кода и контрактов.

## 5.3. Post-v1 / Out of Scope (объявлено вне объёма прототипа v1)

| Система                                               | Источник (target vision сохранён)   | Статус                            |
| ----------------------------------------------------- | ----------------------------------- | --------------------------------- |
| Куклы, захват, Детская/Стазис                         | `docs/DOLL_AI.md`                   | **POST-V1 / DEFERRED**            |
| Андрей, LLM-сервис, belief/relationship-память        | `docs/ANDREY_AI.md`                 | **POST-V1 / DEFERRED**            |
| Призраки                                              | —                                   | **OUT OF SCOPE**                  |
| Откат времени / воскрешение / narrative reset         | `docs/MATCH_LIFECYCLE.md` §12       | **OUT OF SCOPE**                  |
| Фоновый газ и фильтры масок                           | `docs/WORLD_SIMULATION.md` §8       | **OUT OF SCOPE**                  |
| Укрытия и pathfinding для автономных агентов          | `docs/WORLD_SIMULATION.md` §12, §7  | **OUT OF SCOPE**                  |
| Обмороки и перенос тел                                | —                                   | **OUT OF SCOPE**                  |
| Верстак крафта и рецепты                              | `docs/REUSE_AUDIT_v4.md` (пример)   | **OUT OF SCOPE**                  |
| Вторая PvE-фаза после победы над предателями          | —                                   | **OUT OF SCOPE**                  |
| Генерация изображений локальным ИИ в реальном времени | `docs/SYSTEM_ARCHITECTURE.md` §10.5 | **OUT OF SCOPE**                  |
| Расширенный пул ролей (Техник, Медик, Провокатор/Шут) | —                                   | **OUT OF SCOPE**                  |
| «Проявитель» (сканер-определитель роли)               | исторические `MATCH_LIFECYCLE.md`   | заменён информационным терминалом |

> **Опубликованные контракты не удаляются.** Перенос gameplay в Post-v1 не означает удаления
> `prototype.item.acquired`, `prototype.filter.depleted`, `prototype.capture.recorded` из
> `@mnemosin/contracts`; изменение публичных схем — отдельная задача со своим changelog.

## 5.4. Прежние параллельные потоки

Параллельная работа разрешается только при стабильных интерфейсах и отсутствии одновременного редактирования общих contracts.

| Поток                                 | Может идти параллельно с | Условие                                                                                          |
| ------------------------------------- | ------------------------ | ------------------------------------------------------------------------------------------------ |
| Трек B (арт и наполнение)             | Трек A                   | Asset IDs, `FloorManifest` и World Pack references согласованы; art не задаёт collision geometry |
| Svelte UI shell и интерфейсные макеты | Трек A                   | Не содержит самостоятельно реализованных игровых правил                                          |
| Domain specs для evidence/social      | Трек A                   | Сначала спецификация и решения; не менять общие контракты без согласования                       |
| Нагрузочные harnesses                 | Трек A                   | Измеряют реальные интерфейсы; не меняют production behavior                                      |
| Observer read-only UI                 | Трек A (post-v1)         | Использует отдельную ObserverProjection; не получает секреты через PlayerProjection              |

Не вести параллельно несколько реализаций `shared/contracts`, World Pack schema, event envelope или Match state machine.

---

# 6. Зависимости и блокирующие решения

## 6.1. Правило блокировки

Открытый вопрос блокирует только те функции, чьё поведение от него зависит. Он не должен останавливать весь проект, если можно безопасно продолжить независимую инфраструктуру.

Примеры:

- Неизвестная модель слуха кукол блокирует production Perception behavior, но не блокирует World Pack loader или базовый waypoint patrol.
- Неизвестные правила ролей на 7–10 игроков блокируют запуск полных матчей этих размеров, но не блокируют тест HOT на двух test entities.
- Неизвестный ending precedence блокирует production EndingResolver, но не блокирует persistence финальных фактов.
- Неизвестный God Actions catalog блокирует вмешательство Observer, но не read-only ObserverProjection.
- Неизвестный LLM provider budget блокирует production provider tuning, но не блокирует Andrew scripted core и provider interface.

## 6.2. Карта блокирующих групп

| Группа вопросов                | Источники                                             | Блокируемая работа                                    | Что можно делать до решения                                      |
| ------------------------------ | ----------------------------------------------------- | ----------------------------------------------------- | ---------------------------------------------------------------- |
| Координаты/input/collider/grid | `WS-01…WS-06`, `HC-02…HC-04`, `NET` movement items    | Production movement/physics/input UX                  | Изолированный prototype с пометкой PROTOTYPE-ONLY                |
| HOT durability/recovery        | `HC-06…HC-10`, `O-01`, `O-02`, `WS-17` where relevant | Production crash guarantees                           | Crash harness, event/command contracts, fault injection          |
| Light/vision/sound/gas         | `WS-07…WS-13`, `DOLL-OPEN-01…03`                      | Final perception and detection balance                | Query interfaces, test fixtures, prototype-only models           |
| Doll tactical behavior         | `DOLL-OPEN-04…15`                                     | Full floor profiles, coordination, capture edge rules | Patrol and internal runtime skeleton                             |
| Lobby/matchmaking              | `ML-01…ML-07`, `ML-15`                                | Public room/start flow and full party                 | Match aggregate skeleton, test harness                           |
| Progression/support/vote       | `ML-08…ML-15`                                         | Production floor transitions                          | State machine scaffolding and unit tests for agreed transitions  |
| Captured state/rescue          | `ML-16…ML-20`                                         | Full capture/rescue UX                                | COLD status model only where already agreed; no invented actions |
| Ending/cycle reset             | `ML-21…ML-32`                                         | EndingResolver, reset and meta-memory                 | Store canonical final facts and build resolver interface         |
| Observer actions               | `ML-33…ML-38`, Observer items in `NET`                | God Actions                                           | Full read-only Observer projection                               |
| Andrew privacy/LLM             | `AND-OPEN-*`, budget questions in `ANDREY_AI.md`      | Full dialogue audience/production tuning              | Scripted core, fixtures, local fake provider                     |
| Crafting/evidence/social rules | «Цикл 48» plus any gaps in current code               | Full domain behavior                                  | Existing code audit and separate specifications                  |

## 6.3. Не закрывать открытые вопросы техническими default values

Если в интерфейсе нужны временные параметры для тестового прототипа, они должны:

- быть централизованы;
- иметь маркировку `PROTOTYPE-ONLY`;
- не попадать в production content packs;
- иметь соответствующий test fixture;
- быть перечислены в отчёте этапа.

---

# 7. Сквозные quality gates

Каждый этап должен пройти применимые quality gates. Нельзя считать этап завершённым только потому, что приложение запускается на машине агента.

## 7.1. Code and architecture

- TypeScript strict checks проходят.
- Lint/build проходят по существующим scripts.
- Unit/integration tests нового поведения проходят.
- Dependency/architecture tests проходят.
- Нет циклических зависимостей или обхода Ports & Adapters.
- Серверные модули не импортируют Svelte/PixiJS/client assets.
- Клиентские модули не импортируют mutable server runtime classes.
- Zod schemas остаются единым contract source.

## 7.2. Authority and privacy

- Клиент не может назначить себе конечную позицию/роль/заражение/подлинность/исход.
- Каждый входящий command аутентифицирован, авторизован и валидирован.
- Повтор command/event не повторяет игровой эффект.
- PlayerProjection не содержит скрытых данных.
- ObserverProjection содержит все скрытые игровые факты, предусмотренные спецификацией, но не инфраструктурные секреты.
- Developer diagnostics не доступны игрокам/обычному Observer по умолчанию.
- God Actions журналируются и проверяются отдельным permission.

## 7.3. Realtime simulation

- HOT fixed-step semantics соблюдены.
- В HOT tick нет LLM/HTTP/DB calls.
- Tick duration/overrun измеряются.
- Scene replication отделена от durable events.
- Клиентский рендеринг независим от 20 Hz updates.
- Prediction/reconciliation/interpolation тестируются с jitter/loss.
- При перегрузке игровое время не теряется молча.

## 7.4. Persistence and recovery

- State mutations проходят через утверждённые COLD boundaries.
- Durable event ACK выдаётся по подтверждённой commit semantics.
- Snapshots versioned.
- Recovery test отделён от narrative reset.
- После reconnect клиент получает актуальную projection/keyframe.
- Проверены crash windows между event creation, COLD commit, snapshot и restart.

## 7.5. AI resilience

- Основная партия работает с LLM disabled.
- Андрей имеет scripted provider/fallback.
- LLM timeout/rate limit/budget exhaustion не блокируют игровой цикл.
- LLM response schema валидируется.
- LLM не может записать canonical facts или решить концовку.
- Prompt/context не содержит лишние секреты/чужую приватную переписку.
- Token usage, latency, fallback и provider error metrics доступны Developer diagnostics.

## 7.6. Browser experience

- PixiJS renders independently from server update rate.
- Input feedback for own character is immediate through the approved prediction model.
- Remote entities interpolate across snapshots.
- Scene projection matches server World Pack geometry.
- Dynamic light visual layer aligns with gameplay state.
- Browser tab background/visibility behavior is tested; client cannot advance authoritative time locally.

---

# 8. Definition of Done для одного этапа

Этап можно пометить **DONE** только при выполнении всех применимых пунктов:

1. Объём этапа не расширен незаметно.
2. Все затронутые решения имеют статус.
3. Изменённые файлы перечислены.
4. Новые/изменённые Zod contracts задокументированы и протестированы.
5. Server-side permissions and state ownership проверены.
6. Unit tests проходят.
7. Integration tests проходят для межмодульных потоков.
8. E2E/Playwright tests добавлены там, где этап затрагивает browser flow.
9. Lint/typecheck/build проходят.
10. Architecture/dependency tests проходят.
11. Нет известного нарушения privacy/authority/idempotency.
12. Открытые вопросы перечислены с привязкой к ID.
13. Временные значения помечены `PROTOTYPE-ONLY` и не просочились в production config.
14. Документация и diagrams обновлены.
15. Отчёт содержит фактический результат, а не только список сделанного.

Если обязательная проверка не проходит из-за существующего baseline failure, агент должен указать точное различие: baseline failure или регрессия. Нельзя скрывать неуспешные тесты.

---

# 9. Протокол работы автономного coding agent

Этот раздел предназначен непосредственно для Qwen 3.8 Max или другого coding agent, которому передаётся комплект документов.

## 9.1. Перед началом каждой задачи

1. Прочитать этот roadmap и связанные спецификации, указанные у этапа.
2. Проверить актуальный `git status`, branch и незакоммиченные изменения.
3. Проверить, не обновились ли документы с момента предыдущего запуска.
4. Повторно открыть относящиеся к задаче исходники, schemas, handlers и tests.
5. Найти соответствующие открытые решения и проверить, не появились ли более поздние ответы пользователя.
6. Составить узкий implementation plan только для выбранного этапа.
7. Указать файлы, которые предполагается менять, и зависимости.
8. Не начинать соседние этапы автоматически.

## 9.2. Во время реализации

- Сначала изменять минимальный вертикальный срез.
- Переиспользовать существующие модули, если их назначение и границы совместимы с v4.
- Не создавать каталоги/классы только потому, что они нарисованы в схеме; создавать их при появлении реальной ответственности.
- Не выполнять массовый rename/restructure без необходимости этапа.
- Не удалять старый код до нахождения всех consumers и тестов миграции.
- Не создавать второй WS schema catalog или второй владелец game state.
- Не использовать `any`/untyped payload на межмодульных границах.
- Не вводить неоговорённые таймеры, числа, пороги, роли или игровые эффекты.
- Не менять package/dependency versions, если это не требуется для выбранного этапа.
- Не внедрять microservices, Unity, Three.js или иной неутверждённый стек.
- Не запускать миграции production DB без явного разрешения.
- Не менять секреты, tokens, provider credentials и production settings.

## 9.3. Если обнаружено противоречие или блокер

1. Прекратить только затронутую часть работы.
2. Продолжить независимые части выбранного этапа, если это безопасно.
3. Создать краткий блокер-отчёт с точными ссылками на документы/ID.
4. Указать, какая минимальная формулировка решения требуется от пользователя.
5. Не подменять вопрос «разумным default».
6. Временное решение допускается только как `PROTOTYPE-ONLY`, если оно не влияет на каноническое игровое правило и явно разрешено спецификацией.

## 9.4. После реализации этапа

Агент обязан выдать отчёт в структуре:

```text
Этап: Pxx — <name>
Статус: DONE / PARTIAL / BLOCKED

Что реализовано:
- ...

Файлы:
- created: ...
- modified: ...
- removed: ...

Проверки:
- command: <actual command>
  result: PASS / FAIL
- ...

Решения/допущения:
- AGREED: ...
- PROTOTYPE-ONLY: ...
- OPEN: ...

Остаточные риски:
- ...

Следующий безопасный этап:
- Pxx
```

Не писать `PASS`, если проверка не запускалась. Не заявлять, что код отправлен в GitHub или развернут, если это фактически не сделано.

---

# 10. Порядок передачи задач Qwen

Рекомендуется передавать агенту не все этапы сразу, а один этап за запуск.

### Шаблон запроса на этап

```text
Работай только над этапом Pxx из IMPLEMENTATION_ROADMAP.md.

Перед изменениями:
1. Прочитай SYSTEM_ARCHITECTURE.md и все спецификации, перечисленные в зависимостях этапа.
2. Проверь актуальный репозиторий, git status и текущие тесты.
3. Проверь открытые решения, относящиеся к этапу.
4. Покажи короткий implementation plan и список предполагаемых файлов.

Во время работы:
- не выходи за scope Pxx;
- не придумывай игровые правила;
- не меняй несвязанные модули;
- сохраняй существующие совместимые реализации;
- реализуй тесты вместе с функциональностью.

После работы:
- запусти фактические проверки;
- обнови документы, если контракты/решения изменились;
- выдай отчёт по шаблону раздела 9.4;
- не начинай следующий этап автоматически.
```

### Что передавать агенту в каждом запуске

Минимум:

- `IMPLEMENTATION_ROADMAP.md`;
- `SYSTEM_ARCHITECTURE.md`;
- спецификацию, непосредственно относящуюся к выбранному этапу;
- «Цикл 48» для игровых правил, если этап их затрагивает;
- актуальный репозиторий/ветку.

Не обязательно передавать каждый специализированный документ для каждой задачи, если он не влияет на её границы. Однако agent обязан проверить связанные документы, если обнаруживает cross-module dependency.

---

# 11. Рекомендуемые первые задачи

После добавления roadmap в репозиторий не следует сразу просить Qwen «реализовать v4 целиком».

Рекомендуемая последовательность первых запусков:

1. **P00 — Repository Audit**. Без изменений кода.
2. **P01 — Decision Register**. Без закрытия игровых вопросов агентом.
3. **P02 — Contracts/Architecture Baseline**. Только после проверки P00 и согласования P01.
4. **P03 — World Pack/Coordinates prototype**. Изолированная тестовая карта.
5. **P04 — HOT Movement prototype**. Два test players.
6. **P05 — Network + Pixi realtime vertical slice**. Проверить реальную плавность 20 Hz.
7. **P06 — HOT/COLD bridge/recovery**. Закрыть durability design до production gameplay.

Далее работа разделяется на два параллельных трека (§5): **Трек A** (агент — контракты v1, серверная
машина состояний, механики v1, минимальный HUD на greybox-карте) и **Трек B** (автор — Blender-графика,
тематика этажей, карточки и конфиг задач). Этапы P07–P15 остаются в реестре, но P08/P09/P12/P13
переведены в **Post-v1 / Out of Scope** для прототипа v1. Этапы можно частично переставлять только
после явной проверки зависимостей и без обхода блокирующих решений.

---

# 12. Риски проекта и способы их контролировать

| Риск                                                     | Возможное последствие                                 | Контроль                                                                                                      |
| -------------------------------------------------------- | ----------------------------------------------------- | ------------------------------------------------------------------------------------------------------------- |
| Одновременная массовая миграция старой архитектуры       | Большой объём регрессий, трудно найти источник ошибки | P00 baseline, небольшие migration slices, старые модули удалять только после mapping/tests                    |
| Агент принимает открытые игровые решения                 | Несогласованный канон и дорогие переделки             | Status tags, Decision Register, blocking IDs                                                                  |
| HOT event теряется между RAM и COLD commit               | Расхождение мира и истории партии                     | Durable event semantics, fault injection, recovery tests                                                      |
| 20 Hz субъективно кажется дёрганым                       | Плохой realtime UX                                    | Prediction/interpolation prototype с RTT/jitter, frame-time metrics, 20/30 Hz experiment только по измерениям |
| Слишком сложный Doll AI слишком рано                     | Большая стоимость реализации и сложная отладка        | Один патрульный агент, затем perception, memory, pursuit, capture, profiles                                   |
| Куклы получают всеведущую информацию                     | Социальная дедукция теряет смысл                      | Observation provenance, TTL, knowledge boundary tests                                                         |
| LLM становится обязательной для прохождения              | Партия ломается при rate limit/timeout                | Андрей scripted core, fallback, отсутствие LLM на HOT path                                                    |
| Контекст Андрея раскрывает скрытые факты                 | Нарушение роли и канона                               | Minimal context, projection tests, response validator                                                         |
| Observer accidentally exposes Developer secrets          | Утечка credentials/diagnostics                        | Раздельные permissions/projections, security tests                                                            |
| Неопределённые 7–10 player rules                         | Некорректные партии на отдельных размерах             | Не включать непроверенные composition profiles                                                                |
| Художественная сцена не совпадает с серверной геометрией | Игроки кликают/двигаются по неверным областям         | World Pack geometry as authority, projection calibration, visual acceptance tests                             |
| Треки A и B расходятся по семантике механик              | Разные правила в сервере и в контенте                 | Единый геймдизайн (`GAME_DESIGN_V1.md`), `FloorManifest` как единственная граница, закрытый набор примитивов  |
| Арт автора тянет за собой серверные изменения            | Простой визуальной правки превращается в рефакторинг  | Сервер читает только геометрию/зоны/якоря/задачи манифеста; `visuals` опциональны для сервера                 |
| Перегрузка scope coding agent                            | Частично реализованные модули и отсутствие интеграции | Один этап за запуск, Definition of Done, отчёт                                                                |

---

# 13. Вне ближайшего объёма

Следующие задачи не должны незаметно попадать в первые этапы:

- полная реализация всех семи этажей и всех комнат;
- production art для всего комплекса;
- баланс всех сценарных вариантов;
- окончательные профили кукол для Э1–Э6 до закрытия соответствующих решений;
- полная LLM-генерация всего текста или нарратива;
- обязательный human GM/review flow в production;
- Unity/настоящий 3D;
- разрушаемая физика/falling-sand;
- микросервисное разделение backend;
- голосовой чат/WebRTC;
- горизонтальное масштабирование на несколько серверов, пока не определён требуемый concurrency target.

---

# 14. Итоговый критерий готовности архитектуры к полноценной реализации

Архитектура считается готовой к масштабной реализации, когда:

1. P00 подтвердил реальную структуру и baseline репозитория.
2. P01 отделил блокирующие решения от вопросов, которые допускают prototype.
3. Единый contract source и dependency boundaries определены.
4. World Pack может быть загружен/проверен сервером.
5. HOT movement и браузерный realtime vertical slice доказали авторитетное движение и визуальную плавность на тестовой карте.
6. HOT/COLD delivery and recovery semantics подтверждены тестами.
7. Основные правила среды и Doll Perception не противоречат канону.
8. Match lifecycle не опирается на обязательного GM и не возвращает turn-based serialization.
9. Observer, Player и Developer projections изолированы.
10. Андрей работает scripted fallback без LLM.
11. Все блокирующие для первого playable alpha решения либо утверждены, либо соответствующие функции явно исключены из alpha scope.

**Конечная цель roadmap — не максимальное количество написанного кода, а последовательное получение проверяемой игры, в которой сервер управляет миром, клиент плавно его отображает, социальная дедукция сохраняет приватность и достоверность улик, а LLM остаётся необязательным компонентом.**
