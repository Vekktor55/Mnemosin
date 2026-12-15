import { describe, expect, it } from 'vitest';

import {
  CHARACTER_VISUAL_CONFIG,
  computeCharacterLightResponse,
  effectiveLightIntensity,
  isDynamicLight,
  isLightVisibleInViewport,
  partitionSceneLights,
  screenRectToLocal,
  tintWithLight,
  type ShadowLight,
  type ShadowRoom,
} from '../../client/src/index.js';

/**
 * Отклик персонажа на освещение комнаты.
 *
 * Атласы normal/AO персонажа устарели, поэтому отклик считается по лампам
 * комнаты. Модуль проверяет три свойства: изоляцию по комнатам, плавную
 * зависимость от расстояния до лампы и общий с полом характер мерцания.
 */
const ROOMS: readonly ShadowRoom[] = [
  {
    roomId: 'room_a',
    cells: [
      { gx: 0, gy: 0 },
      { gx: 1, gy: 0 },
      { gx: 2, gy: 0 },
      { gx: 3, gy: 0 },
      { gx: 4, gy: 0 },
    ],
  },
  {
    roomId: 'room_b',
    cells: [
      { gx: 10, gy: 0 },
      { gx: 11, gy: 0 },
      { gx: 12, gy: 0 },
    ],
  },
  {
    // Комната без ламп — эталон темноты.
    roomId: 'room_c',
    cells: [
      { gx: 20, gy: 0 },
      { gx: 21, gy: 0 },
      { gx: 22, gy: 0 },
    ],
  },
];

const LIGHTS: readonly ShadowLight[] = [
  {
    lightId: 'warm',
    x: 1.5,
    y: 0.5,
    radius: 4,
    roomId: 'room_a',
    color: [1, 0.9, 0.7],
    intensity: 1.6,
  },
  {
    lightId: 'cold',
    x: 11.5,
    y: 0.5,
    radius: 4,
    roomId: 'room_b',
    color: [0.7, 0.8, 1],
    intensity: 1.6,
  },
];

const AMBIENT: readonly [number, number, number] = [0.12, 0.14, 0.2];

function responseAt(x: number, y: number, timeSec = 0) {
  return computeCharacterLightResponse({
    player: { x, y },
    lights: LIGHTS,
    rooms: ROOMS,
    ambient: AMBIENT,
    config: CHARACTER_VISUAL_CONFIG,
    timeSec,
  });
}

describe('отклик персонажа на освещение комнаты', () => {
  it('в комнате с лампой персонаж светлее, чем в комнате без ламп', () => {
    const lit = responseAt(1.5, 0.5);
    const dark = responseAt(21.5, 0.5);
    expect(lit.brightness).toBeGreaterThan(dark.brightness);
    expect(lit.brightness).toBeCloseTo(1, 5);
    expect(dark.brightness).toBeCloseTo(CHARACTER_VISUAL_CONFIG.lightResponseMinBrightness, 5);
  });

  it('яркость падает с расстоянием до лампы и не опускается ниже минимума', () => {
    const near = responseAt(1.5, 0.5).brightness;
    const far = responseAt(3.5, 0.5).brightness;
    const outside = responseAt(21.5, 0.5).brightness;
    expect(far).toBeLessThan(near);
    expect(outside).toBeCloseTo(CHARACTER_VISUAL_CONFIG.lightResponseMinBrightness, 5);
  });

  it('свет соседней комнаты не влияет на персонажа', () => {
    // Персонаж в room_b: лампа room_a (тёплая) не должна его освещать.
    const inB = responseAt(11.5, 0.5);
    expect(inB.brightness).toBeCloseTo(1, 5);
    // Цвет отклика — от холодной лампы своей комнаты, а не от тёплой соседней.
    expect(inB.color[2]).toBeGreaterThan(inB.color[0]);

    // Персонаж в room_a: холодная лампа room_b не должна просачиваться.
    const inA = responseAt(1.5, 0.5);
    expect(inA.color[0]).toBeGreaterThan(inA.color[2]);
  });

  it('вне зон персонаж получает только ambient', () => {
    const outside = responseAt(50.5, 50.5);
    expect(outside.brightness).toBeCloseTo(CHARACTER_VISUAL_CONFIG.lightResponseMinBrightness, 5);
  });

  it('мерцающая лампа меняет яркость во времени', () => {
    const flickering: readonly ShadowLight[] = [
      {
        lightId: 'flicker',
        x: 1.5,
        y: 0.5,
        radius: 4,
        roomId: 'room_a',
        color: [1, 0.3, 0.2],
        intensity: 2,
        flicker: { speed: 5, amount: 0.4, seed: 1 },
      },
    ];
    const sample = (timeSec: number): number =>
      computeCharacterLightResponse({
        // 2 клетки от лампы: отклик не упирается в верхнюю границу яркости.
        player: { x: 3.5, y: 0.5 },
        lights: flickering,
        rooms: ROOMS,
        ambient: AMBIENT,
        config: CHARACTER_VISUAL_CONFIG,
        timeSec,
      }).brightness;
    const values = [0, 0.2, 0.4, 0.6, 0.8].map(sample);
    expect(new Set(values.map((value) => value.toFixed(4))).size).toBeGreaterThan(1);
  });

  it('tint сохраняет различие «свой/чужой» и темнеет при слабом свете', () => {
    const own = tintWithLight(0xffffff, [1, 1, 1]);
    const remote = tintWithLight(0xff9d9d, [1, 1, 1]);
    const dim = tintWithLight(0xffffff, [0.5, 0.5, 0.5]);
    expect(own).toBe(0xffffff);
    expect(remote).toBe(0xff9d9d);
    expect(dim).toBe(0x808080);
  });
});

describe('мерцание лампы', () => {
  it('не превышает исходную интенсивность и не уходит в ноль', () => {
    const light = { intensity: 2, flicker: { speed: 5, amount: 0.4, seed: 1 } };
    for (let time = 0; time < 4; time += 0.05) {
      const value = effectiveLightIntensity(light, time);
      expect(value).toBeLessThanOrEqual(2);
      expect(value).toBeGreaterThan(0);
    }
  });

  it('без мерцания интенсивность постоянна', () => {
    expect(effectiveLightIntensity({ intensity: 1.25 }, 3.7)).toBe(1.25);
  });
});

/**
 * Отсечение невидимых ламп на CPU.
 *
 * Лампы вне кадра не должны попадать в uniform `uLightPosRad`: в шейдере они
 * всё равно дают по итерации на каждый пиксель кадра.
 */
const VIEWPORT = { x: 0, y: 0, width: 1920, height: 1080 };
const PROJECTION = {
  tileWidth: 64,
  tileDepth: 40,
  elevationStep: 24,
  scaleX: 1,
  scaleY: 1,
};

function visible(light: { radius: number; z: number }, screenX: number, screenY: number): boolean {
  return isLightVisibleInViewport({
    light,
    screenX,
    screenY,
    viewport: VIEWPORT,
    projection: PROJECTION,
  });
}

describe('отсечение ламп вне кадра', () => {
  it('лампа в кадре остаётся видимой', () => {
    expect(visible({ radius: 3, z: 1.85 }, 960, 540)).toBe(true);
  });

  it('лампа далеко за кадром отсекается', () => {
    expect(visible({ radius: 3, z: 1.85 }, 5000, 540)).toBe(false);
    expect(visible({ radius: 3, z: 1.85 }, 960, -5000)).toBe(false);
  });

  it('лампа, чьё пятно касается края экрана, остаётся видимой', () => {
    // Радиус 3 клетки = 192 px по X: пятно ещё заходит на экран.
    expect(visible({ radius: 3, z: 1.85 }, VIEWPORT.width + 100, 540)).toBe(true);
    expect(visible({ radius: 3, z: 1.85 }, VIEWPORT.width + 300, 540)).toBe(false);
  });

  it('высота лампы над полом учитывается в запасе по вертикали', () => {
    // Пятно на 200 px выше кадра, но лампа висит на 10 клетках — пятно достаёт.
    expect(visible({ radius: 1, z: 10 }, 960, -200)).toBe(true);
    // Без высоты лампы то же пятно было бы за кадром.
    expect(visible({ radius: 1, z: 0 }, 960, -200)).toBe(false);
  });

  it('лампа без радиуса не считается видимой', () => {
    expect(visible({ radius: 0, z: 0 }, 960, 540)).toBe(false);
  });
});

describe('область фильтра в локальных координатах спрайта', () => {
  it('переводит экран в координаты спрайта с учётом смещения камеры', () => {
    const area = screenRectToLocal({
      screen: VIEWPORT,
      origin: { x: -100, y: -50 },
      scale: { x: 1, y: 1 },
    });
    expect(area.x).toBeCloseTo(100, 6);
    expect(area.y).toBeCloseTo(50, 6);
    expect(area.width).toBeCloseTo(1920, 6);
    expect(area.height).toBeCloseTo(1080, 6);
  });

  it('учитывает масштаб контейнера', () => {
    const area = screenRectToLocal({
      screen: VIEWPORT,
      origin: { x: 0, y: 0 },
      scale: { x: 2, y: 2 },
    });
    expect(area.width).toBeCloseTo(960, 6);
    expect(area.height).toBeCloseTo(540, 6);
  });

  it('зеркальный scale даёт прямоугольник положительного размера', () => {
    const area = screenRectToLocal({
      screen: VIEWPORT,
      origin: { x: 500, y: 300 },
      scale: { x: -1, y: 1 },
    });
    expect(area.width).toBeCloseTo(1920, 6);
    expect(area.height).toBeCloseTo(1080, 6);
    expect(area.x).toBeLessThanOrEqual(area.x + area.width);
  });
});

describe('разделение статических и динамических ламп для кэша фона', () => {
  it('считает динамической только лампу с ненулевой глубиной и скоростью мерцания', () => {
    expect(isDynamicLight({})).toBe(false);
    expect(isDynamicLight({ flicker: { speed: 6, amount: 0 } })).toBe(false);
    expect(isDynamicLight({ flicker: { speed: 0, amount: 0.4 } })).toBe(false);
    expect(isDynamicLight({ flicker: { speed: 6.5, amount: 0.35, seed: 1.4 } })).toBe(true);
  });

  it('разделяет набор ламп на статические (в RenderTexture) и динамические (в кадре)', () => {
    const lights = [
      { id: 'ceiling_1', intensity: 1.5 },
      { id: 'ceiling_2', intensity: 1.4, flicker: { speed: 4, amount: 0 } },
      { id: 'airlock_emergency', intensity: 2.1, flicker: { speed: 6.5, amount: 0.35, seed: 1.4 } },
      { id: 'ceiling_3', intensity: 1.2 },
    ];
    const { staticLights, dynamicLights } = partitionSceneLights(lights);
    expect(staticLights.map((light) => light.id)).toEqual(['ceiling_1', 'ceiling_2', 'ceiling_3']);
    expect(dynamicLights.map((light) => light.id)).toEqual(['airlock_emergency']);
  });
});
