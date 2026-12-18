import { describe, expect, it } from 'vitest';

import { ClientPrediction, KeyboardInputController, normalizeDirection, directionFromKeys } from '@mnemosin/client';

const config = {
  speedCellsPerSecond: 2,
  playerRadius: 0.3,
  fixedDtSeconds: 0.05,
  accelerationSeconds: 0.12,
  decelerationSeconds: 0.08,
};
const start = { x: 0.5, y: 2.5 };

/**
 * Инерция движения: после первого фиксированного шага скорость равна
 * maxSpeed · dt / accelerationSeconds, после второго — удвоенная.
 */
const FIRST_TICK_SPEED = (config.speedCellsPerSecond * config.fixedDtSeconds) / config.accelerationSeconds;
const FIRST_TICK_STEP = FIRST_TICK_SPEED * config.fixedDtSeconds;

describe('normalizeDirection / directionFromKeys (G1)', () => {
  it('ось: единичный вектор', () => {
    expect(normalizeDirection(1, 0)).toEqual({ directionX: 1, directionY: 0 });
    expect(normalizeDirection(0, -1)).toEqual({ directionX: 0, directionY: -1 });
  });

  it('диагональ нормализуется (длина 1, не быстрее оси)', () => {
    const diagonal = normalizeDirection(1, 1);
    expect(diagonal.directionX).toBeCloseTo(Math.SQRT1_2, 10);
    expect(diagonal.directionY).toBeCloseTo(Math.SQRT1_2, 10);
  });

  it('(0,0) останавливает движение', () => {
    expect(normalizeDirection(0, 0)).toEqual({ directionX: 0, directionY: 0 });
  });

  it('масштаб не влияет на направление (3,4) → (0.6, 0.8)', () => {
    const normalized = normalizeDirection(3, 4);
    expect(normalized.directionX).toBeCloseTo(0.6, 10);
    expect(normalized.directionY).toBeCloseTo(0.8, 10);
  });

  it('directionFromKeys: WASD/стрелки и диагональ', () => {
    expect(directionFromKeys({ up: false, down: false, left: false, right: true })).toEqual({
      directionX: 1,
      directionY: 0,
    });
    const diagonal = directionFromKeys({ up: false, down: true, left: false, right: true });
    expect(diagonal.directionX).toBeCloseTo(Math.SQRT1_2, 10);
    expect(diagonal.directionY).toBeCloseTo(Math.SQRT1_2, 10);
    expect(directionFromKeys({ up: false, down: false, left: false, right: false })).toEqual({
      directionX: 0,
      directionY: 0,
    });
  });
});

describe('ClientPrediction (NETWORK_PROTOCOL.md §8.2–8.3)', () => {
  it('advance интегрирует по направлению со скоростью speed', () => {
    const prediction = new ClientPrediction(start, config);
    prediction.onInput({ directionX: 1, directionY: 0 });
    const position = prediction.advance(0.05);
    // Первый шаг — разгон: скорость ещё не максимальная.
    expect(position.x).toBeCloseTo(0.5 + FIRST_TICK_STEP, 10);
    expect(position.y).toBeCloseTo(2.5, 10);
    expect(prediction.snapshot().velocity.x).toBeCloseTo(FIRST_TICK_SPEED, 10);

    // Разгон выходит на максимальную скорость.
    prediction.advance(0.05);
    prediction.advance(0.05);
    expect(prediction.snapshot().velocity.x).toBeCloseTo(config.speedCellsPerSecond, 10);
  });

  it('advance выполняет только целые фиксированные шаги (кадровое время копится)', () => {
    const prediction = new ClientPrediction(start, config);
    prediction.onInput({ directionX: 1, directionY: 0 });
    prediction.advance(0.02);
    expect(prediction.snapshot().predicted.x).toBeCloseTo(0.5, 10);
    prediction.advance(0.03);
    expect(prediction.snapshot().predicted.x).toBeCloseTo(0.5 + FIRST_TICK_STEP, 10);
  });

  it('reconcile удаляет подтверждённые inputs и переигрывает неподтверждённые', () => {
    const prediction = new ClientPrediction(start, config);
    const first = prediction.onInput({ directionX: 1, directionY: 0 });
    prediction.onInput({ directionX: 0, directionY: -1 });
    expect(first).toBe(1);
    // Сервер подтвердил первый input: baseline = (0.6, 2.5); остался один неподтверждённый.
    prediction.reconcile({
      lastProcessedInputSequence: 1,
      authoritativePosition: { x: 0.6, y: 2.5 },
    });
    const snap = prediction.snapshot();
    expect(snap.pendingCount).toBe(1);
    expect(snap.predicted.x).toBeCloseTo(0.6, 10);
    expect(snap.predicted.y).toBeCloseTo(2.5 - FIRST_TICK_STEP, 10);
    expect(snap.authoritative).toEqual({ x: 0.6, y: 2.5 });
  });

  it('клиентское сообщение не меняет authoritative позицию (authority на сервере)', () => {
    const prediction = new ClientPrediction(start, config);
    prediction.onInput({ directionX: 1, directionY: 0 });
    prediction.advance(0.5);
    // predicted сдвинулся, но authoritative остался на серверной позиции.
    expect(prediction.snapshot().authoritative).toEqual(start);
  });

  it('детерминизм: одинаковая последовательность inputs и acks → одинаковый predicted', () => {
    const run = (): { x: number; y: number } => {
      const prediction = new ClientPrediction(start, config);
      prediction.onInput({ directionX: 1, directionY: 0 });
      prediction.advance(0.03);
      prediction.onInput({ directionX: 1, directionY: 0 });
      prediction.reconcile({ lastProcessedInputSequence: 1, authoritativePosition: { x: 0.6, y: 2.5 } });
      prediction.advance(0.02);
      return prediction.snapshot().predicted;
    };
    expect(run()).toEqual(run());
  });

  it('reset при reconnect сбрасывает очередь и направление', () => {
    const prediction = new ClientPrediction(start, config);
    prediction.onInput({ directionX: 1, directionY: 0 });
    prediction.advance(0.1);
    prediction.reset({ x: 3.5, y: 0.5 });
    const snap = prediction.snapshot();
    expect(snap.pendingCount).toBe(0);
    expect(snap.predicted).toEqual({ x: 3.5, y: 0.5 });
    expect(snap.authoritative).toEqual({ x: 3.5, y: 0.5 });
  });

  it('renderPosition плавно интерполирует позицию между фиксированными шагами 20 Гц', () => {
    const prediction = new ClientPrediction(start, config);
    prediction.onInput({ directionX: 1, directionY: 0 });
    prediction.advance(0.05);
    expect(prediction.renderPosition().x).toBeCloseTo(0.5, 10);
    // Половина следующего шага: дискретный predicted ещё на первом шаге, а renderPosition — посередине.
    prediction.advance(0.025);
    expect(prediction.snapshot().predicted.x).toBeCloseTo(0.5 + FIRST_TICK_STEP, 10);
    expect(prediction.renderPosition().x).toBeCloseTo(0.5 + FIRST_TICK_STEP * 0.5, 10);
  });

  it('reconcile() в середине тика не вызывает резкого скачка renderPosition и плавно сглаживается', () => {
    const prediction = new ClientPrediction(start, config);
    const seq = prediction.onInput({ directionX: 1, directionY: 0 });
    prediction.advance(0.075);
    const beforeAck = prediction.renderPosition().x;
    // Серверный ACK пришёл со сдвигом на +0.12 клетки в середине кадрового тика.
    prediction.reconcile({
      lastProcessedInputSequence: seq,
      authoritativePosition: { x: prediction.snapshot().predicted.x + 0.12, y: start.y },
      authoritativeVelocity: prediction.snapshot().velocity,
    });
    // Сразу после ACK визуальная позиция не телепортируется.
    expect(prediction.renderPosition().x).toBeCloseTo(beforeAck, 6);
    // Через ~80 мс визуальная поправка заметно затухает в сторону новой позиции.
    const targetAfterAck = prediction.snapshot().predicted.x;
    prediction.setLocalDirection({ directionX: 0, directionY: 0 });
    prediction.advance(0.08);
    expect(Math.abs(prediction.renderPosition().x - targetAfterAck)).toBeLessThan(0.12);
  });
});

describe('KeyboardInputController: защита от залипания клавиш', () => {
  function makeController() {
    const listeners = new Map<string, Set<(event?: unknown) => void>>();
    const add = (type: string, fn: (event?: unknown) => void): void => {
      let set = listeners.get(type);
      if (set === undefined) {
        set = new Set();
        listeners.set(type, set);
      }
      set.add(fn);
    };
    const remove = (type: string, fn: (event?: unknown) => void): void => {
      listeners.get(type)?.delete(fn);
    };
    const emit = (type: string, event?: unknown): void => {
      for (const fn of listeners.get(type) ?? []) fn(event);
    };
    const target = { addEventListener: add, removeEventListener: remove };
    const controller = new KeyboardInputController();
    controller.attach(target, target, target);
    return { controller, emit };
  }

  it('сбрасывает движение при нажатии системного модификатора (Alt/Ctrl/Meta) и contextmenu', () => {
    const { controller, emit } = makeController();
    emit('keydown', { code: 'KeyW' });
    expect(controller.current()).toEqual({ directionX: 0, directionY: -1 });

    // Симуляция Alt+Shift (смена раскладки на Windows) — keyup для KeyW не приходит.
    emit('keydown', { code: 'ShiftLeft', altKey: true });
    expect(controller.current()).toEqual({ directionX: 0, directionY: 0 });

    emit('keydown', { code: 'KeyD' });
    expect(controller.current()).toEqual({ directionX: 1, directionY: 0 });
    emit('contextmenu');
    expect(controller.current()).toEqual({ directionX: 0, directionY: 0 });
  });

  it('отслеживает KeyW и ArrowUp независимо (отпускание одной не гасит другую)', () => {
    const { controller, emit } = makeController();
    emit('keydown', { code: 'KeyW' });
    emit('keydown', { code: 'ArrowUp' });
    emit('keyup', { code: 'KeyW' });
    expect(controller.current()).toEqual({ directionX: 0, directionY: -1 });
    emit('keyup', { code: 'ArrowUp' });
    expect(controller.current()).toEqual({ directionX: 0, directionY: 0 });
  });
});
