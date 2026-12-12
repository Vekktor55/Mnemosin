<script lang="ts">
  import type { ParticipantId, V1AirlockState, V1PublicParticipantView } from '@mnemosin/contracts';

  interface Props {
    airlock: V1AirlockState;
    participants: readonly V1PublicParticipantView[];
    ownParticipantId: string;
    /** Наблюдатель не голосует и не подтверждает готовность: только следит за шлюзом. */
    isObserver: boolean;
    onReady: () => void;
    onVote: (action: 'skip' | 'eject', targetParticipantId?: ParticipantId) => void;
  }

  let { airlock, participants, ownParticipantId, isObserver, onReady, onVote }: Props = $props();

  const active = $derived(participants.filter((participant) => participant.status === 'active'));
  const observers = $derived(participants.filter((participant) => participant.status === 'observer'));
</script>

<section class="airlock-panel" data-testid="v1-airlock">
  <header>
    <strong>Шлюз · голосование</strong>
    <span>{Math.ceil(airlock.remainingMs / 1000)} с</span>
  </header>
  <div class="vote-meta">
    Голоса: {airlock.vote.votesFor} за / {airlock.vote.votesAgainst} против · порог {airlock.vote.threshold}
  </div>
  {#if airlock.deactivationSensor.evidenceDetected}
    <div class="sensor-warning">Датчик: обнаружена остаточная улика</div>
  {/if}
  {#if !isObserver}
    <div class="vote-actions">
      <button type="button" onclick={() => onVote('skip')} disabled={airlock.vote.status === 'resolved'}>Пропустить</button>
      {#each active as participant (participant.participantId)}
        {#if participant.participantId !== ownParticipantId}
          <button
            type="button"
            onclick={() => onVote('eject', participant.participantId)}
            disabled={airlock.vote.status === 'resolved'}
          >
            Изгнать {participant.participantId.slice(0, 8)}
          </button>
        {/if}
      {/each}
    </div>
    {#if !airlock.earlyReadyRequested}
      <button type="button" class="ready-button" onclick={onReady}>Готов продолжить</button>
    {/if}
  {/if}
  <div class="observers">
    Наблюдатели: {observers.length === 0 ? 'нет' : observers.map((participant) => participant.participantId.slice(0, 8)).join(', ')}
  </div>
</section>

<style>
  .airlock-panel {
    width: min(360px, calc(100vw - 24px));
    padding: 12px;
    border: 1px solid #8a7045;
    border-radius: 7px;
    color: #e8e0cf;
    background: rgb(28 25 22 / 94%);
    pointer-events: auto;
  }
  header {
    display: flex;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 8px;
  }
  .vote-meta,
  .observers {
    color: #b9ad99;
    font-size: 11px;
  }
  .sensor-warning {
    margin-top: 8px;
    color: #ffba83;
    font-size: 12px;
  }
  .vote-actions {
    display: flex;
    flex-wrap: wrap;
    gap: 6px;
    margin: 10px 0;
  }
  button {
    padding: 6px 9px;
    border: 1px solid #75664e;
    border-radius: 4px;
    color: inherit;
    background: #393126;
    cursor: pointer;
  }
  button:disabled {
    opacity: 0.45;
    cursor: default;
  }
  .ready-button {
    width: 100%;
    margin-bottom: 9px;
  }
</style>
