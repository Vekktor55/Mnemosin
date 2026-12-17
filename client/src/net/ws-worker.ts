/**
 * Dedicated Web Worker для WebSocket-транспорта Mnemosin.
 *
 * Выносит с main thread (144 Hz requestAnimationFrame):
 *  - сетевой I/O WebSocket;
 *  - `JSON.stringify` исходящих и `JSON.parse` входящих кадров;
 *  - Zod-валидацию (`WsServerEnvelopeSchema` / `V1ServerEnvelopeSchema`),
 *    чтобы сетевые всплески и GC-паузы парсинга не влияли на стабильность FPS.
 *
 * Инвариант 15: импорты строго из `@mnemosin/contracts`.
 */
import {
  V1ServerEnvelopeSchema,
  WsServerEnvelopeSchema,
  type V1ClientEnvelope,
  type V1ServerEnvelope,
  type WsClientEnvelope,
  type WsServerEnvelope,
} from '@mnemosin/contracts';

export type WsWorkerCommand =
  | { readonly kind: 'connect'; readonly url: string; readonly subprotocol: string }
  | { readonly kind: 'send'; readonly envelope: WsClientEnvelope | V1ClientEnvelope }
  | { readonly kind: 'close'; readonly code: number; readonly reason: string };

export type WsWorkerEvent =
  | { readonly kind: 'open' }
  | { readonly kind: 'ws-message'; readonly message: WsServerEnvelope }
  | { readonly kind: 'v1-message'; readonly message: V1ServerEnvelope }
  | { readonly kind: 'warn'; readonly reason: string }
  | { readonly kind: 'close'; readonly code: number; readonly reason: string; readonly wasClean: boolean }
  | { readonly kind: 'connect-error'; readonly message: string };

let socket: WebSocket | null = null;

function post(event: WsWorkerEvent): void {
  self.postMessage(event);
}

function teardownSocket(code = 1000, reason = 'client teardown'): void {
  const current = socket;
  socket = null;
  if (current === null) return;
  current.onopen = null;
  current.onmessage = null;
  current.onerror = null;
  current.onclose = null;
  try {
    if (current.readyState === WebSocket.OPEN || current.readyState === WebSocket.CONNECTING) {
      current.close(code, reason);
    }
  } catch {
    /* сокет уже закрыт */
  }
}

function handleRawMessage(raw: string): void {
  if (raw.length === 0) return;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    post({ kind: 'warn', reason: 'ws-client: не-JSON кадр игнорирован' });
    return;
  }

  const parsed = WsServerEnvelopeSchema.safeParse(json);
  if (parsed.success) {
    post({ kind: 'ws-message', message: parsed.data });
    return;
  }

  const v1Parsed = V1ServerEnvelopeSchema.safeParse(json);
  if (v1Parsed.success) {
    post({ kind: 'v1-message', message: v1Parsed.data });
    return;
  }

  post({ kind: 'warn', reason: 'ws-client: кадр не прошёл WS envelope schema — игнорирован' });
}

self.onmessage = (event: MessageEvent<WsWorkerCommand>): void => {
  const command = event.data;
  if (command === null || typeof command !== 'object') return;

  switch (command.kind) {
    case 'connect': {
      teardownSocket();
      let ws: WebSocket;
      try {
        ws = new WebSocket(command.url, [command.subprotocol]);
      } catch (cause) {
        post({
          kind: 'connect-error',
          message: cause instanceof Error ? cause.message : 'не удалось создать WebSocket',
        });
        return;
      }
      socket = ws;
      ws.onopen = () => {
        post({ kind: 'open' });
      };
      ws.onmessage = (msgEvent: MessageEvent) => {
        const raw = typeof msgEvent.data === 'string' ? msgEvent.data : '';
        handleRawMessage(raw);
      };
      ws.onerror = () => {
        /* onclose следует сразу за onerror */
      };
      ws.onclose = (closeEvent: CloseEvent) => {
        if (socket === ws) socket = null;
        post({
          kind: 'close',
          code: closeEvent.code,
          reason: closeEvent.reason,
          wasClean: closeEvent.wasClean,
        });
      };
      break;
    }
    case 'send': {
      if (socket === null || socket.readyState !== WebSocket.OPEN) return;
      try {
        socket.send(JSON.stringify(command.envelope));
      } catch {
        /* сокет закрылся между проверкой и send */
      }
      break;
    }
    case 'close': {
      teardownSocket(command.code, command.reason);
      break;
    }
  }
};
