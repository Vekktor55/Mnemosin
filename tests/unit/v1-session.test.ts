import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';

import {
  FloorManifestSchema,
  MatchId,
  MessageId,
  ParticipantId,
  V1ClientEnvelopeSchema,
  V1ServerEnvelopeSchema,
  type FloorManifest,
  type V1ClientEnvelope,
  type V1ServerEnvelope,
} from '@mnemosin/contracts';
import type { WsHotPlayerState } from '@mnemosin/gateway-ws';
import { loadV1RuntimeConfig, V1Session } from '@mnemosin/server';
import { describe, expect, it } from 'vitest';

const matchId = MatchId.parse('00000000-0000-4000-8000-000000000301');
const civilian = ParticipantId.parse('00000000-0000-4000-8000-000000000302');
const carrier = ParticipantId.parse('00000000-0000-4000-8000-000000000303');
const traitor = ParticipantId.parse('00000000-0000-4000-8000-000000000304');

const NOW_MS = 1_700_000_000_000;

const manifest: FloorManifest = FloorManifestSchema.parse(
  JSON.parse(readFileSync(resolve(process.cwd(), 'tests/fixtures/floor-manifest.v1.greybox.json'), 'utf8')),
);
const runtimeConfig = loadV1RuntimeConfig(process.cwd());

interface TestSocket {
  readonly participantId: ParticipantId;
  readonly frames: string[];
}

/** Позиции игроков рядом с якорями, которые используются в сценариях. */
const PLAYER_POSITIONS = {
  [civilian]: { x: 2.5, y: 4.5 },
  [carrier]: { x: 6.5, y: 3.5 },
  [traitor]: { x: 5.5, y: 3.5 },
} as const;

function createSession(): { session: V1Session; sockets: Map<ParticipantId, TestSocket> } {
  const session = new V1Session({
    matchId,
    manifests: [manifest],
    players: [
      { participantId: civilian, position: { ...PLAYER_POSITIONS[civilian] } },
      { participantId: carrier, position: { ...PLAYER_POSITIONS[carrier] } },
      { participantId: traitor, position: { ...PLAYER_POSITIONS[traitor] } },
    ],
    config: runtimeConfig,
    roles: ['civilian', 'carrier', 'traitor'],
  });
  const sockets = new Map<ParticipantId, TestSocket>();
  for (const participantId of [civilian, carrier, traitor]) {
    const socket: TestSocket = { participantId, frames: [] };
    sockets.set(participantId, socket);
    session.attach(
      {
        participantId,
        matchId,
        connectionId: `connection-${participantId}`,
        send: (serialized) => socket.frames.push(serialized),
      },
      NOW_MS,
    );
  }
  return { session, sockets };
}

function socketOf(sockets: Map<ParticipantId, TestSocket>, participantId: ParticipantId): TestSocket {
  const socket = sockets.get(participantId);
  if (socket === undefined) throw new Error(`Нет сокета для ${participantId}`);
  return socket;
}

function parsed(socket: TestSocket): V1ServerEnvelope[] {
  return socket.frames.map((raw) => V1ServerEnvelopeSchema.parse(JSON.parse(raw)));
}

function rawText(socket: TestSocket): string {
  return socket.frames.join('\n');
}

function lastState(socket: TestSocket): Extract<V1ServerEnvelope, { type: 'match:v1:state' }> {
  const states = parsed(socket).filter(
    (message): message is Extract<V1ServerEnvelope, { type: 'match:v1:state' }> => message.type === 'match:v1:state',
  );
  const state = states.at(-1);
  if (state === undefined) throw new Error('Сокет не получил ни одного match:v1:state');
  return state;
}

/** Количество кадров `match:v1:state` в наборе сырых строк. */
function countStateFrames(frames: readonly string[]): number {
  return frames
    .map((raw) => V1ServerEnvelopeSchema.parse(JSON.parse(raw)))
    .filter((message) => message.type === 'match:v1:state').length;
}

function countStates(socket: TestSocket): number {
  return countStateFrames(socket.frames);
}

function command(type: V1ClientEnvelope['type'], payload: unknown): V1ClientEnvelope {
  return V1ClientEnvelopeSchema.parse({
    protocolVersion: 'v1',
    schemaVersion: 1,
    messageId: MessageId.parse('00000000-0000-4000-8000-0000000003ff'),
    type,
    payload,
  });
}

function hotState(participantId: ParticipantId, position: { x: number; y: number }): WsHotPlayerState {
  return {
    participantId,
    position,
    direction: { directionX: 0, directionY: 0 },
    velocity: { x: 0, y: 0 },
    activeInputStreamId: null,
    lastProcessedInputSequence: null,
    lastInputTick: null,
  };
}

describe('A5 V1Session: персональная рассылка и доменные команды', () => {
  it('рассылает каждому участнику собственный пакет состояния', () => {
    const { sockets } = createSession();

    for (const participantId of [civilian, carrier, traitor]) {
      const state = lastState(socketOf(sockets, participantId));
      expect(state.payload.matchId).toBe(matchId);
      expect(state.payload.playerView?.participantId).toBe(participantId);
      expect(state.payload.observerView).toBeNull();
    }

    const civilianState = lastState(socketOf(sockets, civilian));
    expect(civilianState.payload.publicView.participants.map((entry) => entry.participantId)).toEqual([
      civilian,
      carrier,
      traitor,
    ]);
    // Публичный слой не содержит ролей вообще.
    expect(JSON.stringify(civilianState.payload.publicView)).not.toContain('"role"');
  });

  it('учитывает асимметричную амнезию: роль известна только тому, кто её осознал', () => {
    const { sockets } = createSession();

    const civilianView = lastState(socketOf(sockets, civilian)).payload.playerView;
    const carrierView = lastState(socketOf(sockets, carrier)).payload.playerView;
    const traitorView = lastState(socketOf(sockets, traitor)).payload.playerView;

    expect(civilianView?.roleKnown).toBe(false);
    expect(civilianView?.role).toBeNull();
    // Носитель осознаёт роль только на 2-м этаже.
    expect(carrierView?.roleKnown).toBe(false);
    expect(carrierView?.role).toBeNull();
    // Предатель знает роль со старта.
    expect(traitorView?.roleKnown).toBe(true);
    expect(traitorView?.role).toBe('traitor');
  });

  it('не раскрывает чужие роли, скрытый слот и флаги искажений', () => {
    const { session, sockets } = createSession();

    // Сценарий A3: у Предателя появилась улика в скрытом слоте.
    const traitorPlayer = session.mechanics.getWorldState().players.get(traitor);
    if (traitorPlayer === undefined) throw new Error('Нет игрока-предателя');
    traitorPlayer.inventory.hiddenSlot = {
      kind: 'evidence_capsule',
      evidenceId: 'evidence-secret-42',
      acquiredAtMs: NOW_MS,
    };
    session.tick([], NOW_MS);

    const civilianRaw = rawText(socketOf(sockets, civilian));
    expect(civilianRaw).not.toContain('evidence-secret-42');
    expect(civilianRaw).not.toContain('evidence_capsule');
    expect(civilianRaw).not.toContain('"role":"traitor"');
    expect(civilianRaw).not.toContain('"role":"carrier"');
    expect(civilianRaw).not.toContain('terminal_data_shift');
    expect(civilianRaw).not.toContain('action_label_substitution');

    const traitorRaw = rawText(socketOf(sockets, traitor));
    expect(traitorRaw).toContain('evidence-secret-42');
    expect(traitorRaw).toContain('"role":"traitor"');
  });

  it('отклоняет невалидную команду структурированной ошибкой, не останавливая сессию', () => {
    const { session, sockets } = createSession();

    session.receive(
      civilian,
      command('scene:hold:start', {
        anchorId: 'anchor-unknown',
        holdKind: 'generic_task',
        clientSentAtMs: NOW_MS,
      }),
      NOW_MS,
    );

    const errors = parsed(socketOf(sockets, civilian)).filter(
      (message): message is Extract<V1ServerEnvelope, { type: 'match:v1:error' }> => message.type === 'match:v1:error',
    );
    const error = errors.at(-1);
    expect(error?.payload.code).toBe('INPUT_INVALID');
    expect(error?.payload.retryable).toBe(false);
    expect(error?.payload.details?.reason).toBe('unknown_anchor');

    // Сессия продолжает обслуживать остальных участников.
    expect(lastState(socketOf(sockets, traitor)).payload.playerView?.participantId).toBe(traitor);
  });

  it('отменяет удержание и публикует обновлённое состояние', () => {
    const { session, sockets } = createSession();

    session.receive(
      civilian,
      command('scene:hold:start', {
        anchorId: 'anchor-task-read',
        holdKind: 'generic_task',
        clientSentAtMs: NOW_MS,
      }),
      NOW_MS,
    );

    const holdState = parsed(socketOf(sockets, civilian)).filter(
      (message): message is Extract<V1ServerEnvelope, { type: 'scene:hold:state' }> =>
        message.type === 'scene:hold:state',
    );
    expect(holdState.at(-1)?.payload.accepted).toBe(true);
    expect(holdState.at(-1)?.payload.anchorId).toBe('anchor-task-read');
    expect(lastState(socketOf(sockets, civilian)).payload.playerView?.hold?.anchorId).toBe('anchor-task-read');

    // Прогресс идёт по delta time, а не по числу тиков.
    session.tick([hotState(civilian, PLAYER_POSITIONS[civilian])], NOW_MS + 1_000);
    const progressed = lastState(socketOf(sockets, civilian)).payload.playerView?.hold;
    expect(progressed?.progress01).toBeGreaterThan(0);
    expect(progressed?.progress01).toBeLessThan(1);
    expect(progressed?.remainingMs).toBeLessThan(5_000);

    session.receive(
      civilian,
      command('scene:hold:cancel', { anchorId: 'anchor-task-read', reason: 'released' }),
      NOW_MS + 1_000,
    );

    const holdResult = parsed(socketOf(sockets, civilian)).filter(
      (message): message is Extract<V1ServerEnvelope, { type: 'scene:hold:result' }> =>
        message.type === 'scene:hold:result',
    );
    expect(holdResult.at(-1)?.payload.outcome).toBe('cancelled');
    expect(lastState(socketOf(sockets, civilian)).payload.playerView?.hold).toBeNull();
    expect(lastState(socketOf(sockets, civilian)).payload.publicView.holds).toHaveLength(0);
  });

  it('автоматически отменяет удержание, когда игрок отошёл от якоря', () => {
    const { session, sockets } = createSession();

    session.receive(
      civilian,
      command('scene:hold:start', {
        anchorId: 'anchor-task-read',
        holdKind: 'generic_task',
        clientSentAtMs: NOW_MS,
      }),
      NOW_MS,
    );
    expect(lastState(socketOf(sockets, civilian)).payload.playerView?.hold).not.toBeNull();

    session.tick([hotState(civilian, { x: 7.5, y: 5.5 })], NOW_MS + 50);

    const holdResult = parsed(socketOf(sockets, civilian)).filter(
      (message): message is Extract<V1ServerEnvelope, { type: 'scene:hold:result' }> =>
        message.type === 'scene:hold:result',
    );
    expect(holdResult.at(-1)?.payload.outcome).toBe('cancelled');
    expect(lastState(socketOf(sockets, civilian)).payload.playerView?.hold).toBeNull();
  });

  it('отклоняет удержание вне радиуса взаимодействия', () => {
    const { session, sockets } = createSession();

    session.receive(
      civilian,
      command('scene:hold:start', {
        anchorId: 'anchor-info-terminal',
        holdKind: 'generic_task',
        clientSentAtMs: NOW_MS,
      }),
      NOW_MS,
    );

    const errors = parsed(socketOf(sockets, civilian)).filter(
      (message): message is Extract<V1ServerEnvelope, { type: 'match:v1:error' }> => message.type === 'match:v1:error',
    );
    expect(errors.at(-1)?.payload.details?.reason).toBe('anchor_out_of_range');
  });

  it('не публикует состояние на пустых тиках и троттлит публикации при активном hold', () => {
    const { session, sockets } = createSession();
    const civilianSocket = socketOf(sockets, civilian);

    const beforeIdle = countStates(civilianSocket);
    for (let index = 1; index <= 10; index += 1) {
      session.tick([], NOW_MS + index * 50);
    }
    // Ничего не изменилось — значит и публикаций быть не должно.
    expect(countStates(civilianSocket) - beforeIdle).toBe(0);

    session.receive(
      civilian,
      command('scene:hold:start', {
        anchorId: 'anchor-task-read',
        holdKind: 'generic_task',
        clientSentAtMs: NOW_MS,
      }),
      NOW_MS + 500,
    );
    const beforeHold = countStates(civilianSocket);
    for (let index = 1; index <= 10; index += 1) {
      session.tick([hotState(civilian, PLAYER_POSITIONS[civilian])], NOW_MS + 500 + index * 50);
    }
    // 500 мс тиков при троттлинге 200 мс → публикации только на 200-й и 400-й мс.
    expect(countStates(civilianSocket) - beforeHold).toBe(2);
  });

  it('обновляет таймер шлюза во время голосования', () => {
    const { session, sockets } = createSession();
    const civilianSocket = socketOf(sockets, civilian);

    // Доводим матч до шлюза: этаж завершён, все участники дошли до зоны эвакуации.
    session.lifecycle.completeFloor(NOW_MS);
    session.lifecycle.markReachedAirlock(civilian, NOW_MS);
    session.lifecycle.markReachedAirlock(carrier, NOW_MS);
    session.lifecycle.markReachedAirlock(traitor, NOW_MS);
    expect(session.lifecycle.getState().phase).toBe('airlock');

    // Первый тик фиксирует новую фазу и пересобирает подпись состояния.
    session.tick([], NOW_MS + 50);
    const baseline = lastState(civilianSocket).payload.airlock?.remainingMs ?? 0;
    expect(baseline).toBeGreaterThan(0);

    // Дальше состояние не меняется: публикацию обеспечивает только троттлинг фазы шлюза.
    const before = countStates(civilianSocket);
    session.tick([], NOW_MS + 50 + runtimeConfig.realtime.publishThrottleMs);

    expect(countStates(civilianSocket) - before).toBe(1);
    expect(lastState(civilianSocket).payload.airlock?.remainingMs).toBeLessThan(baseline);
  });

  it('отменяет активное удержание при отключении игрока', () => {
    const { session } = createSession();

    session.receive(
      civilian,
      command('scene:hold:start', {
        anchorId: 'anchor-task-read',
        holdKind: 'generic_task',
        clientSentAtMs: NOW_MS,
      }),
      NOW_MS,
    );
    expect(session.mechanics.getWorldState().holds.has(civilian)).toBe(true);

    session.detach(civilian, `connection-${civilian}`);

    expect(session.mechanics.getWorldState().holds.has(civilian)).toBe(false);
  });

  it('отклоняет сокет с чужим матчем или неизвестным участником и не добавляет его в рассылку', () => {
    const { session, sockets } = createSession();
    const strangerId = ParticipantId.parse('00000000-0000-4000-8000-000000000399');
    const foreignMatchId = MatchId.parse('00000000-0000-4000-8000-000000000398');
    const strangerFrames: string[] = [];
    const foreignFrames: string[] = [];

    session.attach(
      {
        participantId: strangerId,
        matchId,
        connectionId: 'connection-stranger',
        send: (serialized) => strangerFrames.push(serialized),
      },
      NOW_MS,
    );
    session.attach(
      {
        participantId: civilian,
        matchId: foreignMatchId,
        connectionId: 'connection-foreign',
        send: (serialized) => foreignFrames.push(serialized),
      },
      NOW_MS,
    );

    const strangerErrors = strangerFrames
      .map((raw) => V1ServerEnvelopeSchema.parse(JSON.parse(raw)))
      .filter(
        (message): message is Extract<V1ServerEnvelope, { type: 'match:v1:error' }> =>
          message.type === 'match:v1:error',
      );
    expect(strangerErrors).toHaveLength(1);
    expect(strangerErrors[0]?.payload.code).toBe('MATCH_MEMBERSHIP_REQUIRED');

    const foreignErrors = foreignFrames
      .map((raw) => V1ServerEnvelopeSchema.parse(JSON.parse(raw)))
      .filter(
        (message): message is Extract<V1ServerEnvelope, { type: 'match:v1:error' }> =>
          message.type === 'match:v1:error',
      );
    expect(foreignErrors).toHaveLength(1);
    expect(foreignErrors[0]?.payload.code).toBe('MATCH_MEMBERSHIP_REQUIRED');

    // Отклонённые сокеты не получают проекций матча ни при какой последующей рассылке.
    session.tick([], NOW_MS + 50);
    expect(countStateFrames(strangerFrames)).toBe(0);
    expect(countStateFrames(foreignFrames)).toBe(0);

    // Легитимный участник продолжает получать состояние.
    expect(countStates(socketOf(sockets, civilian))).toBeGreaterThan(0);
  });

  it('отправляет ровно один ответ на отказ инъекции, без дублирующей ошибки', () => {
    const { session, sockets } = createSession();
    const civilianPlayer = session.mechanics.getPlayer(civilian);
    const targetPlayer = session.mechanics.getPlayer(traitor);
    if (civilianPlayer === undefined || targetPlayer === undefined) throw new Error('Нет игроков для инъекции');

    // Цель в контакте, но сервер не знает такого шприца → отказ в исходе действия.
    targetPlayer.position = { x: 3, y: 4.5 };
    civilianPlayer.inventory.activeSlot = { kind: 'syringe', syringeId: 'syringe-ghost' };

    session.receive(
      civilian,
      command('scene:syringe:inject', {
        targetParticipantId: traitor,
        syringeId: 'syringe-ghost',
      }),
      NOW_MS,
    );

    const messages = parsed(socketOf(sockets, civilian));
    const results = messages.filter(
      (message): message is Extract<V1ServerEnvelope, { type: 'scene:syringe:result' }> =>
        message.type === 'scene:syringe:result',
    );
    const errors = messages.filter(
      (message): message is Extract<V1ServerEnvelope, { type: 'match:v1:error' }> => message.type === 'match:v1:error',
    );
    expect(results).toHaveLength(1);
    expect(results[0]?.payload.outcome).toBe('rejected');
    expect(errors).toHaveLength(0);
  });
});
