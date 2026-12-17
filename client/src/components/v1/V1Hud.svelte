<script lang="ts">
  import { onMount } from 'svelte';
  import { ParticipantId } from '@mnemosin/contracts';
  import type {
    FloorAnchor,
    FloorZone,
    V1HoldKind,
    V1MatchPhase,
    V1MatchStateEvent,
    V1RealtimePlayerView,
    V1Role,
  } from '@mnemosin/contracts';

  import { sendV1Command } from '../../app-context.js';
  import { clearV1Feedback, closeV1Modals, playerPositionStore, v1Store } from '../../stores/index.js';
  import V1AirlockPanel from './V1AirlockPanel.svelte';
  import V1Modal from './V1Modal.svelte';

  const ROLE_LABELS: Readonly<Record<V1Role, string>> = {
    civilian: 'Мирный',
    detective: 'Детектив',
    carrier: 'Носитель',
    traitor: 'Предатель',
  };
  const PHASE_LABELS: Readonly<Record<V1MatchPhase, string>> = {
    lobby: 'Подготовка',
    floor_active: 'Этаж активен',
    evacuation: 'Эвакуация',
    airlock: 'Шлюз',
    postgame_guess: 'Финальная догадка',
    postgame_reveal: 'Раскрытие',
  };
  const ANCHOR_LABELS: Readonly<Record<FloorAnchor['kind'], string>> = {
    generator: 'Работа с генератором',
    info_terminal: 'Прочитать терминал',
    purifier: 'Установка очистки',
    trash_bin: 'Осмотреть урну',
    protocol_stand: 'Прочитать протокол',
    airlock_door: 'Подтвердить готовность',
    evacuation_zone: 'Зона эвакуации',
    task: 'Выполнить задачу',
  };

  const v1 = $derived($v1Store);
  const playerPos = $derived($playerPositionStore);
  const snapshot = $derived(v1.state);
  const player = $derived(snapshot?.playerView ?? null);
  const observer = $derived(snapshot?.observerView ?? null);
  const publicView = $derived(snapshot?.publicView ?? null);
  const nearest = $derived(findNearestAnchor(snapshot, playerPos.ownX, playerPos.ownY));
  const targets = $derived(
    (publicView?.participants ?? []).filter(
      (participant) => participant.status === 'active' && participant.participantId !== player?.participantId,
    ),
  );
  const ownParticipantId = $derived(player?.participantId ?? observer?.participantId ?? '');
  const visibleRole = $derived(player ?? observer);
  const holdLabel = $derived(player?.hold === null || player?.hold === undefined ? '' : substitutedLabel(player, player.hold.anchorId, player.hold.actionLabel));
  const activeItemId = $derived(activeSlotItemId(player));

  let selectedTargetId = $state<ParticipantId | ''>('');
  let heldAnchorId = $state<string | null>(null);

  $effect(() => {
    if (!targets.some((participant) => participant.participantId === selectedTargetId)) {
      selectedTargetId = targets[0]?.participantId ?? '';
    }
  });

  $effect(() => {
    // Сервер завершил удержание или отменил его (отход от якоря, обрыв связи):
    // клиент больше не считает, что держит якорь, и не шлёт лишний `hold:cancel`.
    if ((player?.hold ?? null) === null) heldAnchorId = null;
  });

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.code !== 'KeyE' || event.repeat || isEditableTarget(event.target)) return;
      if (v1.terminal !== null || v1.protocolCard !== null) return;
      event.preventDefault();
      beginNearestInteraction();
    };
    const onKeyUp = (event: KeyboardEvent): void => {
      if (event.code !== 'KeyE') return;
      endHold();
    };
    const onBlur = (): void => endHold();
    window.addEventListener('keydown', onKeyDown);
    window.addEventListener('keyup', onKeyUp);
    window.addEventListener('blur', onBlur);
    return () => {
      window.removeEventListener('keydown', onKeyDown);
      window.removeEventListener('keyup', onKeyUp);
      window.removeEventListener('blur', onBlur);
    };
  });

  function findNearestAnchor(
    state: V1MatchStateEvent | null,
    x: number,
    y: number,
  ): { readonly anchor: FloorAnchor; readonly distance: number } | null {
    if (state === null) return null;
    let result: { anchor: FloorAnchor; distance: number } | null = null;
    for (const anchor of state.anchors) {
      const distance = Math.hypot(anchor.cell.gx + 0.5 - x, anchor.cell.gy + 0.5 - y);
      if (result === null || distance < result.distance) result = { anchor, distance };
    }
    return result;
  }

  function isEditableTarget(target: EventTarget | null): boolean {
    return target instanceof HTMLInputElement || target instanceof HTMLTextAreaElement || target instanceof HTMLSelectElement;
  }

  function activeSlotItemId(view: V1RealtimePlayerView | null): string | null {
    switch (view?.activeSlot.kind) {
      case 'syringe':
        return view.activeSlot.syringeId;
      case 'task_item':
        return view.activeSlot.itemId;
      case 'neutralizer':
        return view.activeSlot.neutralizerId;
      default:
        return null;
    }
  }

  function activeSlotLabel(view: V1RealtimePlayerView | null): string {
    switch (view?.activeSlot.kind) {
      case 'syringe':
        return `Шприц · ${view.activeSlot.syringeId.slice(0, 8)}`;
      case 'task_item':
        return `Предмет · ${view.activeSlot.itemId.slice(0, 8)}`;
      case 'neutralizer':
        return `Нейтрализатор · ${view.activeSlot.neutralizerId.slice(0, 8)}`;
      default:
        return 'Пусто';
    }
  }

  function visibleRoleLabel(): string {
    if (visibleRole === null || !visibleRole.roleKnown || visibleRole.role === null) return 'Роль не раскрыта';
    return ROLE_LABELS[visibleRole.role];
  }

  function substitutedLabel(view: V1RealtimePlayerView, anchorId: string, fallback: string): string {
    const distortion = view.distortions.find(
      (flag) => flag.kind === 'action_label_substitution' && flag.payload.anchorId === anchorId,
    );
    return distortion?.kind === 'action_label_substitution' ? distortion.payload.displayedLabel : fallback;
  }

  function nearestActionLabel(): string {
    if (nearest === null) return 'Нет якоря поблизости';
    const fallback = nearest.anchor.label ?? ANCHOR_LABELS[nearest.anchor.kind];
    return player === null ? fallback : substitutedLabel(player, nearest.anchor.anchorId, fallback);
  }

  function zoneForAnchor(state: V1MatchStateEvent, anchor: FloorAnchor): FloorZone | null {
    return (
      state.zones.find((zone) => zone.cells.some((cell) => cell.gx === anchor.cell.gx && cell.gy === anchor.cell.gy)) ??
      state.zones[0] ??
      null
    );
  }

  function beginNearestInteraction(): void {
    if (nearest === null || player === null || heldAnchorId !== null) return;
    const anchor = nearest.anchor;
    const currentSnapshot = snapshot;
    if (currentSnapshot === null) return;

    if (anchor.kind === 'info_terminal') {
      const zone = zoneForAnchor(currentSnapshot, anchor);
      if (zone !== null) sendV1Command('scene:terminal:read', { zoneId: zone.zoneId });
      return;
    }
    if (anchor.kind === 'airlock_door') {
      sendV1Command('match:airlock:ready', { matchId: currentSnapshot.matchId });
      return;
    }
    if (anchor.kind === 'evacuation_zone') return;
    if (anchor.kind === 'purifier' && activeItemId !== null) {
      sendV1Command('scene:item:insert', { anchorId: anchor.anchorId, itemId: activeItemId });
      return;
    }

    let holdKind: V1HoldKind;
    switch (anchor.kind) {
      case 'generator':
        holdKind =
          player.roleKnown && player.role === 'traitor' && publicView?.devices.generator?.status !== 'sabotaged'
            ? 'sabotage_generator'
            : 'repair_generator';
        break;
      case 'purifier':
        holdKind = 'purify_syringe';
        break;
      case 'trash_bin':
        holdKind = player.hiddenSlot.kind === 'evidence_capsule' ? 'discard_evidence' : 'inspect_trash_bin';
        break;
      case 'task':
      case 'protocol_stand':
        holdKind = player.roleKnown && player.role === 'traitor' ? 'fake_task' : 'generic_task';
        break;
      default:
        return;
    }
    const sent = sendV1Command('scene:hold:start', {
      anchorId: anchor.anchorId,
      holdKind,
      clientSentAtMs: Date.now(),
    });
    if (sent) heldAnchorId = anchor.anchorId;
  }

  function endHold(): void {
    const anchorId = heldAnchorId;
    heldAnchorId = null;
    if (anchorId === null) return;
    // Удержание уже завершено или отменено сервером — лишний `hold:cancel` вернул бы
    // красную ошибку `hold_not_active`, поэтому отправляем его только для активного hold.
    if (player?.hold?.anchorId !== anchorId) return;
    sendV1Command('scene:hold:cancel', { anchorId, reason: 'released' });
  }

  function transferActiveItem(): void {
    if (activeItemId === null || selectedTargetId === '') return;
    sendV1Command('scene:item:transfer', { targetParticipantId: selectedTargetId, itemId: activeItemId });
  }

  function injectSyringe(): void {
    if (player?.activeSlot.kind !== 'syringe' || selectedTargetId === '') return;
    sendV1Command('scene:syringe:inject', {
      targetParticipantId: selectedTargetId,
      syringeId: player.activeSlot.syringeId,
    });
  }

  function startScan(): void {
    if (nearest === null || selectedTargetId === '') return;
    sendV1Command('scene:scan:start', { targetParticipantId: selectedTargetId, anchorId: nearest.anchor.anchorId });
  }

  function respondToTransfer(accept: boolean): void {
    const transfer = player?.incomingTransfer;
    if (transfer === null || transfer === undefined) return;
    sendV1Command('scene:item:transfer:respond', { transferId: transfer.transferId, accept });
  }

  function vote(action: 'skip' | 'eject', targetParticipantId?: ParticipantId): void {
    if (snapshot === null) return;
    sendV1Command('match:airlock:vote', {
      matchId: snapshot.matchId,
      action,
      ...(targetParticipantId === undefined ? {} : { targetParticipantId }),
    });
  }

  function ready(): void {
    if (snapshot !== null) sendV1Command('match:airlock:ready', { matchId: snapshot.matchId });
  }
</script>

{#if snapshot !== null && publicView !== null}
  <div class="v1-hud" data-testid="v1-hud">
    <section class="role-card" data-testid="v1-role-card">
      <div class="role-title">{visibleRoleLabel()}</div>
      <div>Этаж {publicView.currentFloorIndex}/{publicView.totalFloors} · {PHASE_LABELS[publicView.phase]}</div>
      {#if observer !== null}<div class="observer-status">Наблюдатель</div>{/if}
    </section>

    {#if publicView.phase === 'airlock' && snapshot.airlock !== null}
      <div class="airlock-position">
        <V1AirlockPanel
          airlock={snapshot.airlock}
          participants={publicView.participants}
          {ownParticipantId}
          isObserver={observer !== null}
          onReady={ready}
          onVote={vote}
        />
      </div>
    {/if}

    <div class="bottom-hud">
      {#if player?.hold !== null && player?.hold !== undefined}
        <section class="hold-progress" data-testid="v1-hold-progress">
          <div><span>{holdLabel}</span><span>{Math.ceil(player.hold.remainingMs / 1000)} с</span></div>
          <progress max="1" value={player.hold.progress01}></progress>
        </section>
      {:else if player?.scan !== null && player?.scan !== undefined}
        <section class="hold-progress" data-testid="v1-scan-progress">
          <div><span>Контактная проверка</span><span>{Math.ceil(player.scan.remainingMs / 1000)} с</span></div>
          <progress max="1" value={player.scan.progress01}></progress>
        </section>
      {/if}

      {#if player?.incomingTransfer !== null && player?.incomingTransfer !== undefined}
        <section class="incoming-transfer">
          <span>Предложение предмета от {player.incomingTransfer.fromParticipantId.slice(0, 8)}</span>
          <button type="button" onclick={() => respondToTransfer(true)}>Принять</button>
          <button type="button" onclick={() => respondToTransfer(false)}>Отказаться</button>
        </section>
      {/if}

      {#if player !== null}
        <section class="inventory-bar" data-testid="v1-inventory">
          <div class="slot"><small>Активный</small><strong>{activeSlotLabel(player)}</strong></div>
          <div class="slot">
            <small>Скрытый</small>
            <strong>{player.hiddenSlot.kind === 'empty' ? 'Пусто' : 'Остаточная улика'}</strong>
          </div>
          {#if player.symptomsActive}<div class="symptoms" data-testid="v1-symptoms">Симптомы заражения</div>{/if}
          <button
            type="button"
            class="interact-button"
            data-testid="v1-interact"
            onpointerdown={(event) => {
              event.preventDefault();
              beginNearestInteraction();
            }}
            onpointerup={endHold}
            onpointercancel={endHold}
            onpointerleave={endHold}
            disabled={nearest === null || nearest.anchor.kind === 'evacuation_zone'}
          >
            <kbd>E</kbd> {nearestActionLabel()}
          </button>
        </section>

        {#if targets.length > 0}
          <section class="target-actions">
            <select aria-label="Цель взаимодействия" bind:value={selectedTargetId}>
              {#each targets as participant (participant.participantId)}
                <option value={participant.participantId}>Игрок {participant.participantId.slice(0, 8)}</option>
              {/each}
            </select>
            <button type="button" onclick={transferActiveItem} disabled={activeItemId === null}>Передать</button>
            <button type="button" onclick={injectSyringe} disabled={player.activeSlot.kind !== 'syringe'}>Шприц</button>
            {#if player.roleKnown && player.role === 'detective'}
              <button type="button" onclick={startScan} disabled={nearest === null}>Проверить</button>
            {/if}
          </section>
        {/if}
      {/if}
    </div>

    {#if nearest !== null}
      <div class="nearest-distance">{nearest.anchor.label ?? nearest.anchor.kind} · {nearest.distance.toFixed(1)} кл.</div>
    {/if}

    <div class="v1-feedback" aria-live="polite">
      {#if v1.error !== null}<button type="button" class="error" onclick={clearV1Feedback}>{v1.error}</button>{/if}
      {#if v1.notice !== null}<button type="button" class="notice" onclick={clearV1Feedback}>{v1.notice}</button>{/if}
    </div>

    <V1Modal terminal={v1.terminal} card={v1.protocolCard} onClose={closeV1Modals} />
  </div>
{/if}

<style>
  .v1-hud {
    position: absolute;
    inset: 0;
    z-index: 5;
    overflow: hidden;
    color: #dce5ee;
    font: 12px/1.35 system-ui, sans-serif;
    pointer-events: none;
  }
  .role-card {
    position: absolute;
    top: 12px;
    left: 12px;
    display: grid;
    gap: 3px;
    min-width: 180px;
    padding: 10px 12px;
    border: 1px solid #405168;
    border-radius: 6px;
    background: rgb(13 21 31 / 88%);
  }
  .role-title {
    color: #f0f5fa;
    font-size: 15px;
    font-weight: 700;
  }
  .observer-status {
    color: #c4b5e9;
  }
  .airlock-position {
    position: absolute;
    top: 12px;
    right: 12px;
  }
  .bottom-hud {
    position: absolute;
    right: 12px;
    bottom: 12px;
    left: 12px;
    display: grid;
    justify-items: center;
    gap: 7px;
  }
  .hold-progress {
    width: min(460px, calc(100vw - 32px));
    padding: 8px 10px;
    border: 1px solid #48627b;
    border-radius: 5px;
    background: rgb(12 22 33 / 92%);
  }
  .hold-progress > div {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 5px;
  }
  progress {
    display: block;
    width: 100%;
    height: 8px;
    accent-color: #83b7d9;
  }
  .inventory-bar,
  .target-actions,
  .incoming-transfer {
    display: flex;
    flex-wrap: wrap;
    align-items: stretch;
    justify-content: center;
    gap: 6px;
    pointer-events: auto;
  }
  .slot {
    display: grid;
    min-width: 120px;
    padding: 6px 9px;
    border: 1px solid #3c4b5e;
    border-radius: 5px;
    background: rgb(14 21 31 / 92%);
  }
  .slot small {
    color: #8294a8;
  }
  .symptoms {
    align-self: center;
    padding: 6px 9px;
    border: 1px solid #9b664f;
    border-radius: 5px;
    color: #ffc09c;
    background: rgb(55 27 22 / 92%);
  }
  button,
  select {
    min-height: 32px;
    padding: 5px 9px;
    border: 1px solid #4d6075;
    border-radius: 4px;
    color: #e2ebf3;
    background: #1b2a3a;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .interact-button {
    max-width: min(440px, 100%);
  }
  kbd {
    padding: 1px 5px;
    border: 1px solid #70849a;
    border-radius: 3px;
    background: #26394c;
  }
  .incoming-transfer {
    align-items: center;
    padding: 7px 9px;
    border: 1px solid #617a91;
    border-radius: 5px;
    background: rgb(17 29 42 / 94%);
  }
  .nearest-distance {
    position: absolute;
    right: 12px;
    bottom: 116px;
    color: #a6b7c7;
    text-shadow: 0 1px 2px #000;
  }
  .v1-feedback {
    position: absolute;
    top: 12px;
    left: 50%;
    display: grid;
    gap: 5px;
    width: min(440px, calc(100vw - 420px));
    transform: translateX(-50%);
    pointer-events: auto;
  }
  .v1-feedback button {
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
  }
  .v1-feedback .error {
    border-color: #965d5d;
    color: #ffc0c0;
    background: rgb(57 25 29 / 94%);
  }
  .v1-feedback .notice {
    color: #c9e7d4;
    background: rgb(22 45 36 / 94%);
  }
  @media (max-width: 760px) {
    .v1-feedback {
      top: 100px;
      width: calc(100vw - 24px);
    }
    .slot {
      min-width: 96px;
    }
    .nearest-distance {
      display: none;
    }
  }
</style>
