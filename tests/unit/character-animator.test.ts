import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { describe, expect, it } from 'vitest';

import {
  CHARACTER_DIRECTIONS_4,
  CHARACTER_DIRECTIONS_8,
  CHARACTER_VISUAL_CONFIG,
  CharacterAnimator,
  characterAnimatorConfig,
  parseHeroSheetManifest,
  type CharacterDirection,
  type CharacterSheetDefinition,
} from '@mnemosin/client';

const MAX_SPEED = 2;
const STILL = { x: 0, y: 0 };
const FULL_TURN_MS = 250;

function animationsFor(directions: readonly CharacterDirection[]): CharacterSheetDefinition['animations'] {
  return Object.fromEntries(
    (['idle', 'walk'] as const).flatMap((state, stateIndex) =>
      directions.map((direction, directionIndex) => [
        `${state}_${direction}`,
        {
          row: stateIndex * directions.length + directionIndex,
          frames: 8,
          fps: state === 'idle' ? 8 : 12,
          loop: true,
          frameAnchors: [],
        },
      ]),
    ),
  );
}

function sheet(overrides: Partial<CharacterSheetDefinition> = {}): CharacterSheetDefinition {
  return {
    frameWidth: 128,
    frameHeight: 128,
    directions: CHARACTER_DIRECTIONS_4,
    animations: animationsFor(CHARACTER_DIRECTIONS_4),
    originAnchor: { x: 0.5, y: 0.83 },
    ...overrides,
  };
}

function eightWaySheet(overrides: Partial<CharacterSheetDefinition> = {}): CharacterSheetDefinition {
  return sheet({
    directions: CHARACTER_DIRECTIONS_8,
    animations: animationsFor(CHARACTER_DIRECTIONS_8),
    ...overrides,
  });
}

function animator(definition: CharacterSheetDefinition = sheet()): CharacterAnimator {
  return new CharacterAnimator(definition, characterAnimatorConfig(CHARACTER_VISUAL_CONFIG, MAX_SPEED));
}

describe('CharacterAnimator: 8 направлений и мировые оси', () => {
  it.each([
    [{ x: 0, y: 1 }, 'down'],
    [{ x: 1, y: 1 }, 'down_right'],
    [{ x: 1, y: 0 }, 'right'],
    [{ x: 1, y: -1 }, 'up_right'],
    [{ x: 0, y: -1 }, 'up'],
    [{ x: -1, y: -1 }, 'up_left'],
    [{ x: -1, y: 0 }, 'left'],
    [{ x: -1, y: 1 }, 'down_left'],
  ] as const)('вектор %j квантуется в %s', (velocity, direction) => {
    const state = animator(eightWaySheet());
    expect(state.update(FULL_TURN_MS, velocity).direction).toBe(direction);
  });

  it('4-way манифест сохраняет старое квантование по преобладающей оси', () => {
    const state = animator();
    expect(state.update(FULL_TURN_MS, { x: 2, y: 1 }).direction).toBe('right');
    expect(state.update(FULL_TURN_MS, { x: 1, y: 2 }).direction).toBe('down');
  });

  it('манифест без directions обратно совместим и тоже работает как 4-way', () => {
    const definition = sheet();
    delete (definition as { directions?: readonly CharacterDirection[] }).directions;
    const state = animator(definition);
    expect(state.update(FULL_TURN_MS, { x: 1, y: 1 }).direction).toBe('right');
  });
});

describe('CharacterAnimator: плавный facingAngle', () => {
  it('разворот на 180° идёт по кратчайшей дуге через промежуточные направления', () => {
    const state = animator(eightWaySheet());
    expect(state.update(16, { x: 0, y: 1 }).direction).toBe('down');
    expect(state.update(60, { x: 0, y: -1 }).direction).toBe('down_right');
    expect(state.update(60, { x: 0, y: -1 }).direction).toBe('right');
    expect(state.update(60, { x: 0, y: -1 }).direction).toBe('up_right');
    const final = state.update(70, { x: 0, y: -1 });
    expect(final.direction).toBe('up');
    expect(final.facingAngle).toBeCloseTo(Math.PI, 10);
  });

  it('поворот влево выбирает отрицательную кратчайшую дугу и нормализует угол', () => {
    const state = animator(eightWaySheet());
    const frame = state.update(FULL_TURN_MS, { x: -1, y: 0 });
    expect(frame.direction).toBe('left');
    expect(frame.facingAngle).toBeCloseTo((Math.PI * 3) / 2, 10);
  });

  it('в idle facingAngle и направление сохраняются даже при малой фактической скорости', () => {
    const state = animator(eightWaySheet());
    state.update(FULL_TURN_MS, { x: -1, y: 0 });
    state.update(40, STILL);
    const idle = state.update(40, STILL);
    expect(idle.state).toBe('idle');
    const angle = idle.facingAngle;
    const drift = state.update(100, { x: 0.05, y: 0 });
    expect(drift.state).toBe('idle');
    expect(drift.facingAngle).toBe(angle);
    expect(drift.direction).toBe('left');
  });
});

describe('CharacterAnimator: гистерезис idle ↔ walk', () => {
  it('idle → walk только при скорости выше порога', () => {
    const state = animator();
    expect(state.update(16, { x: 0.15, y: 0 }).state).toBe('idle');
    expect(state.update(16, { x: 0.16, y: 0 }).state).toBe('walk');
  });

  it('walk → idle не сразу: нужна задержка idleExitDelayMs', () => {
    const state = animator();
    state.update(16, { x: 1, y: 0 });
    expect(state.currentState).toBe('walk');
    expect(state.update(40, { x: 0.05, y: 0 }).state).toBe('walk');
    expect(state.update(40, { x: 0.05, y: 0 }).state).toBe('idle');
  });

  it('нулевая фактическая скорость у стены останавливает walk вместо шага на месте', () => {
    const state = animator(eightWaySheet());
    state.update(FULL_TURN_MS, { x: 0, y: 1 });
    expect(state.update(40, STILL).state).toBe('walk');
    const stopped = state.update(40, STILL);
    expect(stopped.state).toBe('idle');
    expect(stopped.clipKey).toBe('idle_down');
  });

  it('возврат скорости в гистерезисной зоне отменяет отложенный переход в idle', () => {
    const state = animator();
    state.update(16, { x: 1, y: 0 });
    expect(state.update(40, { x: 0.05, y: 0 }).state).toBe('walk');
    expect(state.update(40, { x: 0.12, y: 0 }).state).toBe('walk');
    expect(state.update(40, { x: 0.12, y: 0 }).state).toBe('walk');
  });

  it('темп walk масштабируется по скорости и ограничен диапазоном', () => {
    const state = animator();
    const slow = state.update(16, { x: 0.2, y: 0 });
    expect(slow.rate).toBeCloseTo(CHARACTER_VISUAL_CONFIG.minWalkRate, 10);
    const fast = state.update(16, { x: MAX_SPEED, y: 0 });
    expect(fast.rate).toBeCloseTo(1, 10);
    const over = state.update(16, { x: MAX_SPEED * 2, y: 0 });
    expect(over.rate).toBeCloseTo(CHARACTER_VISUAL_CONFIG.maxWalkRate, 10);
  });
});

describe('CharacterAnimator: фаза шага и якоря', () => {
  it('разворот на ходу не сбрасывает фазу относительно контрольного аниматора', () => {
    const turning = animator(eightWaySheet());
    const control = animator(eightWaySheet());
    turning.update(FULL_TURN_MS, { x: 0, y: 1 });
    control.update(FULL_TURN_MS, { x: 0, y: 1 });
    const before = turning.update(300, { x: 0, y: 1 });
    control.update(300, { x: 0, y: 1 });
    expect(before.frameIndex).toBeGreaterThan(0);

    const after = turning.update(60, { x: 0, y: -1 });
    const expected = control.update(60, { x: 0, y: 1 });
    expect(after.direction).toBe('down_right');
    expect(after.state).toBe('walk');
    expect(after.frameIndex).toBe(expected.frameIndex);
  });

  it('якорь кадра берётся из frameAnchors, иначе — из originAnchor', () => {
    const definition = sheet();
    const withAnchors: CharacterSheetDefinition = {
      ...definition,
      animations: {
        ...definition.animations,
        idle_down: {
          row: 0,
          frames: 2,
          fps: 8,
          loop: true,
          frameAnchors: [
            { x: 0.48, y: 0.87 },
            { x: 0.5, y: 0.9 },
          ],
        },
      },
    };
    const state = animator(withAnchors);
    const first = state.update(16, STILL);
    expect(first.anchor).toEqual({ x: 0.48, y: 0.87 });
    const second = state.update(200, STILL);
    expect(second.anchor).toEqual({ x: 0.5, y: 0.9 });

    const fallback = animator();
    expect(fallback.update(16, STILL).anchor).toEqual({ x: 0.5, y: 0.83 });
  });
});

describe('CharacterAnimator: graceful fallback клипов', () => {
  it('при отсутствии walk_<dir> проигрывается idle_<dir>', () => {
    const definition = sheet();
    const withoutWalkRight: CharacterSheetDefinition = {
      ...definition,
      animations: Object.fromEntries(Object.entries(definition.animations).filter(([key]) => key !== 'walk_right')),
    };
    const state = animator(withoutWalkRight);
    const frame = state.update(FULL_TURN_MS, { x: 1, y: 0 });
    expect(frame.state).toBe('walk');
    expect(frame.clipKey).toBe('idle_right');
  });

  it('при отсутствии idle_<dir> используется walk_<dir>', () => {
    const definition = sheet();
    const withoutIdleUp: CharacterSheetDefinition = {
      ...definition,
      animations: Object.fromEntries(Object.entries(definition.animations).filter(([key]) => key !== 'idle_up')),
    };
    const state = animator(withoutIdleUp);
    expect(state.update(FULL_TURN_MS, { x: 0, y: -1 }).clipKey).toBe('walk_up');
  });
});

describe('parseHeroSheetManifest: манифест спрайт-листа', () => {
  it('разбирает directions, сетку, клипы и якоря 8-way листа', () => {
    const raw = {
      version: 2,
      image: 'hero-sheet.png',
      frameWidth: 128,
      frameHeight: 128,
      columns: 20,
      rows: 16,
      directions: CHARACTER_DIRECTIONS_8,
      originAnchor: { x: 0.5, y: 0.83177 },
      animations: {
        idle_down: {
          state: 'idle',
          direction: 'down',
          row: 0,
          frames: 20,
          fps: 16,
          loop: true,
          frameAnchors: [{ x: 0.48438, y: 0.875, bbox: [40, 24, 87, 111] }],
        },
        walk_up: {
          state: 'walk',
          direction: 'up',
          row: 12,
          frames: 20,
          fps: 16,
          loop: true,
          frameAnchors: [],
        },
      },
    };
    const parsed = parseHeroSheetManifest(raw);
    expect(parsed.frameWidth).toBe(128);
    expect(parsed.frameHeight).toBe(128);
    expect(parsed.columns).toBe(20);
    expect(parsed.rows).toBe(16);
    expect(parsed.directions).toEqual(CHARACTER_DIRECTIONS_8);
    expect(parsed.originAnchor).toEqual({ x: 0.5, y: 0.83177 });
    expect(parsed.animations['idle_down']?.row).toBe(0);
    expect(parsed.animations['idle_down']?.frames).toBe(20);
    expect(parsed.animations['idle_down']?.fps).toBe(16);
    expect(parsed.animations['idle_down']?.loop).toBe(true);
    expect(parsed.animations['idle_down']?.frameAnchors[0]).toEqual({ x: 0.48438, y: 0.875 });
    expect(parsed.animations['walk_up']?.row).toBe(12);
  });

  it('читает фактический hero-sheet.json как 8-way атлас 64×16', () => {
    const parsed = parseHeroSheetManifest(
      JSON.parse(readFileSync(join(process.cwd(), 'client/public/characters/hero-sheet.json'), 'utf8')),
    );
    expect(parsed.directions).toEqual(CHARACTER_DIRECTIONS_8);
    expect(parsed.columns).toBe(64);
    expect(parsed.rows).toBe(16);
    expect(parsed.animations['walk_down_right']).toBeDefined();
    expect(parsed.animations['idle_up_left']).toBeDefined();
  });

  it('битый манифест и неканонический порядок directions отвергаются', () => {
    expect(() => parseHeroSheetManifest({ frameWidth: 0, animations: {} })).toThrow(/frameWidth/);
    expect(() => parseHeroSheetManifest({ frameWidth: 128, frameHeight: 128, animations: {} })).toThrow(/animations/);
    expect(() =>
      parseHeroSheetManifest({
        frameWidth: 128,
        frameHeight: 128,
        directions: ['right', 'down', 'up', 'left'],
        animations: { idle_down: { row: 0, frames: 1, fps: 8 } },
      }),
    ).toThrow(/directions/);
  });
});
