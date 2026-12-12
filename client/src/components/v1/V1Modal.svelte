<script lang="ts">
  import { onMount } from 'svelte';
  import type { V1ProtocolCard, V1TerminalSummary } from '@mnemosin/contracts';

  interface Props {
    terminal: V1TerminalSummary | null;
    card: V1ProtocolCard | null;
    onClose: () => void;
  }

  let { terminal, card, onClose }: Props = $props();

  onMount(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  });

  function formatTimestamp(timestampMs: number): string {
    return `${Math.floor(timestampMs / 1000)} с`;
  }
</script>

{#if terminal !== null || card !== null}
  <div class="v1-modal-layer" data-testid="v1-modal">
    <button class="v1-modal-backdrop" type="button" aria-label="Закрыть окно" onclick={onClose}></button>
    <div class="v1-modal" role="dialog" aria-modal="true" aria-label={card !== null ? 'Карточка протокола' : 'Информационный терминал'}>
      <header>
        <h2>{card !== null ? 'Карточка протокола' : 'Информационный терминал'}</h2>
        <button type="button" class="icon-button" aria-label="Закрыть" onclick={onClose}>×</button>
      </header>

      {#if card !== null}
        <div class="protocol-card">
          {#each card.protocolLines as line, index (index)}
            <p>{line}</p>
          {/each}
          <strong>{card.highlightedNote}</strong>
        </div>
      {:else if terminal !== null}
        <div class="terminal-status">
          Зона: {terminal.zoneId} · Питание: {terminal.powered ? 'есть' : 'нет'}
        </div>
        <div class="zone-grid">
          {#each terminal.silhouetteCounts as zone (zone.zoneId)}
            <div><span>{zone.zoneId}</span><strong>{zone.silhouetteCount}</strong></div>
          {/each}
        </div>
        <div class="terminal-log">
          {#if terminal.entries.length === 0}
            <p class="empty">Журнал пуст</p>
          {:else}
            {#each terminal.entries as entry, index (`${entry.timestampMs}-${entry.zoneId}-${index}`)}
              <div class="log-entry">
                <time>{formatTimestamp(entry.timestampMs)}</time>
                <span>{entry.summary}</span>
                <small>{entry.zoneId}</small>
              </div>
            {/each}
          {/if}
        </div>
      {/if}
      <footer>Esc — закрыть</footer>
    </div>
  </div>
{/if}

<style>
  .v1-modal-layer {
    position: absolute;
    inset: 0;
    z-index: 30;
    display: grid;
    place-items: center;
    pointer-events: auto;
  }
  .v1-modal-backdrop {
    position: absolute;
    inset: 0;
    border: 0;
    background: rgb(2 4 10 / 72%);
    cursor: default;
  }
  .v1-modal {
    position: relative;
    width: min(560px, calc(100% - 32px));
    max-height: min(70vh, 620px);
    overflow: auto;
    padding: 16px;
    border: 1px solid #55647b;
    border-radius: 8px;
    color: #dce7f2;
    background: #111a26;
    box-shadow: 0 18px 60px rgb(0 0 0 / 55%);
  }
  header {
    display: flex;
    align-items: center;
    justify-content: space-between;
    gap: 12px;
    margin-bottom: 14px;
  }
  h2 {
    margin: 0;
    font-size: 16px;
  }
  .icon-button {
    width: 32px;
    height: 32px;
    border: 1px solid #55647b;
    border-radius: 4px;
    color: inherit;
    background: #1b2938;
    cursor: pointer;
  }
  .protocol-card {
    display: grid;
    gap: 12px;
    padding: 16px;
    border-left: 3px solid #bba8ff;
    background: #192233;
    line-height: 1.45;
  }
  .protocol-card p {
    margin: 0;
  }
  .protocol-card strong {
    color: #d6c8ff;
  }
  .terminal-status,
  footer,
  .empty {
    color: #9caec0;
    font-size: 12px;
  }
  .zone-grid {
    display: grid;
    grid-template-columns: repeat(auto-fit, minmax(130px, 1fr));
    gap: 6px;
    margin: 12px 0;
  }
  .zone-grid > div {
    display: flex;
    justify-content: space-between;
    gap: 8px;
    padding: 7px 9px;
    background: #192638;
  }
  .terminal-log {
    display: grid;
    gap: 4px;
    max-height: 300px;
    overflow: auto;
  }
  .log-entry {
    display: grid;
    grid-template-columns: 56px 1fr auto;
    gap: 8px;
    padding: 6px 0;
    border-bottom: 1px solid #26364a;
    font-size: 12px;
  }
  .log-entry time,
  .log-entry small {
    color: #8ea2b7;
  }
  footer {
    margin-top: 12px;
    text-align: right;
  }
</style>
