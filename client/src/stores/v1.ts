import { writable } from 'svelte/store';

import type {
  V1FloorGeometryEvent,
  V1MatchStateEvent,
  V1ProtocolCardEvent,
  V1ServerEnvelope,
  V1TerminalSummaryEvent,
} from '@mnemosin/contracts';

/** Только данные, уже отфильтрованные сервером для текущего participantId. */
export interface V1ClientState {
  readonly state: V1MatchStateEvent | null;
  readonly floor: V1FloorGeometryEvent | null;
  readonly terminal: V1TerminalSummaryEvent | null;
  readonly protocolCard: V1ProtocolCardEvent | null;
  readonly error: string | null;
  readonly notice: string | null;
}

export const EMPTY_V1_STATE: V1ClientState = Object.freeze({
  state: null,
  floor: null,
  terminal: null,
  protocolCard: null,
  error: null,
  notice: null,
});

export const v1Store = writable<V1ClientState>(EMPTY_V1_STATE);

export function handleV1Message(message: V1ServerEnvelope): void {
  switch (message.type) {
    case 'match:v1:state':
      v1Store.update((current) => ({ ...current, state: message.payload }));
      return;
    case 'match:v1:floor':
      v1Store.update((current) => ({ ...current, floor: message.payload }));
      return;
    case 'scene:terminal:summary':
      v1Store.update((current) => ({ ...current, terminal: message.payload, protocolCard: null }));
      return;
    case 'scene:protocol:card':
      v1Store.update((current) => ({ ...current, protocolCard: message.payload, terminal: null }));
      return;
    case 'match:v1:error': {
      const reason = message.payload.details?.reason;
      v1Store.update((current) => ({
        ...current,
        error: typeof reason === 'string' ? reason : message.payload.messageKey,
      }));
      return;
    }
    case 'scene:hold:result':
      v1Store.update((current) => ({ ...current, notice: holdResultLabel(message.payload.outcome) }));
      return;
    case 'scene:syringe:result':
      v1Store.update((current) => ({
        ...current,
        notice: message.payload.outcome === 'injected' ? 'Шприц применён' : 'Применение шприца отклонено',
      }));
      return;
    case 'match:airlock:result':
      v1Store.update((current) => ({ ...current, notice: 'Голосование в шлюзе завершено' }));
      return;
    case 'match:postgame:guess:ack':
      v1Store.update((current) => ({
        ...current,
        notice: message.payload.accepted ? 'Догадка принята' : 'Догадка отклонена',
      }));
      return;
    case 'scene:hold:state':
    case 'scene:item:ack':
    case 'scene:item:state':
    case 'scene:scan:state':
    case 'scene:scan:result':
    case 'scene:perception:distort':
    case 'match:airlock:state':
    case 'match:postgame:reveal':
      return;
  }
}

export function closeV1Modals(): void {
  v1Store.update((current) => ({ ...current, terminal: null, protocolCard: null }));
}

export function clearV1Feedback(): void {
  v1Store.update((current) => ({ ...current, error: null, notice: null }));
}

export function setV1Error(error: string): void {
  v1Store.update((current) => ({ ...current, error }));
}

export function resetV1State(): void {
  v1Store.set(EMPTY_V1_STATE);
}

function holdResultLabel(outcome: 'completed' | 'cancelled' | 'rejected'): string {
  switch (outcome) {
    case 'completed':
      return 'Действие завершено';
    case 'cancelled':
      return 'Действие отменено';
    case 'rejected':
      return 'Действие отклонено';
  }
}
