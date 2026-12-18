/**
 * Пулированная система взвешенной пыли в воздухе помещений комплекса.
 *
 * - Только тонкие, спокойные микропылинки в освещённых зонах (без светлячков и искр).
 * - Единый `blendMode = 'add'` (без лишних переключений состояния WebGL).
 * - Компактный пул на 40 спрайтов: ноль аллокаций в `update()`.
 * - Привязка к видимым активным лампам (отсечение по viewport).
 */
import { Container, Sprite, Texture } from 'pixi.js';

import type { VisibleAtmosphereLight } from './atmosphere-layer.js';
import type { RenderStyleConfig } from './render-style-config.js';
import { rgbTupleToHex } from './render-style-config.js';

interface ParticleSlot {
  active: boolean;
  x: number;
  y: number;
  vx: number;
  vy: number;
  age: number;
  life: number;
  baseScale: number;
  phase: number;
  tint: number;
  sprite: Sprite;
}

const DEFAULT_POOL_SIZE = 40;

export class AtmosphericParticles {
  readonly container: Container;
  readonly poolSize: number;
  activeCount = 0;

  private readonly texture: Texture;
  private readonly slots: ParticleSlot[] = [];
  private rngState = 0x51a7c3d9;
  private spawnAccumulator = 0;

  constructor(poolSize = DEFAULT_POOL_SIZE) {
    this.poolSize = poolSize;
    this.texture = createDustMoteTexture();

    const container = new Container();
    container.zIndex = 4600;
    container.eventMode = 'none';
    container.interactiveChildren = false;
    this.container = container;

    for (let i = 0; i < poolSize; i += 1) {
      const sprite = new Sprite(this.texture);
      sprite.anchor.set(0.5, 0.5);
      sprite.blendMode = 'add';
      sprite.visible = false;
      sprite.eventMode = 'none';
      container.addChild(sprite);
      this.slots.push({
        active: false,
        x: 0,
        y: 0,
        vx: 0,
        vy: 0,
        age: 0,
        life: 1,
        baseScale: 1,
        phase: 0,
        tint: 0xffffff,
        sprite,
      });
    }
  }

  /** Скрывает и деактивирует все пылинки (например, при выключении стиля). */
  clear(): void {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!;
      slot.active = false;
      slot.sprite.visible = false;
    }
    this.activeCount = 0;
    this.spawnAccumulator = 0;
  }

  /**
   * Обновляет спокойный дрейф пылинок в освещённом воздухе помещений.
   * Ноль аллокаций на кадр.
   */
  update(
    dtSec: number,
    visibleLights: readonly VisibleAtmosphereLight[],
    visibleCount: number,
    lightEnabled: boolean,
    style: RenderStyleConfig,
    timeSec: number,
  ): void {
    const enabled = lightEnabled && style.particlesEnabled && style.particleDensity > 0.01 && visibleCount > 0;
    this.container.visible = enabled;
    if (!enabled) {
      if (this.activeCount > 0) this.clear();
      return;
    }

    const targetMax = Math.max(8, Math.round(this.poolSize * Math.min(1, style.particleDensity)));
    const dustHex = rgbTupleToHex(style.particleDustTint);

    let alive = 0;
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!;
      if (!slot.active) continue;

      slot.age += dtSec;
      if (slot.age >= slot.life) {
        slot.active = false;
        slot.sprite.visible = false;
        continue;
      }

      const driftX = Math.sin(timeSec * 0.65 + slot.phase) * 2.2;
      const driftY = Math.cos(timeSec * 0.45 + slot.phase * 1.3) * 1.1;
      slot.x += (slot.vx + driftX) * dtSec;
      slot.y += (slot.vy + driftY) * dtSec;

      const t = slot.age / slot.life;
      const fadeIn = Math.min(1, t / 0.24);
      const fadeOut = Math.min(1, (1 - t) / 0.28);
      const gentleBreath = 0.8 + 0.2 * Math.sin(timeSec * 1.1 + slot.phase);
      const alpha = fadeIn * fadeOut * gentleBreath * 0.24;

      slot.sprite.position.set(
        style.pixelSnap ? Math.round(slot.x) : slot.x,
        style.pixelSnap ? Math.round(slot.y) : slot.y,
      );
      slot.sprite.scale.set(slot.baseScale, slot.baseScale);
      slot.sprite.alpha = alpha;
      slot.sprite.tint = slot.tint;
      slot.sprite.visible = alpha > 0.01;
      alive += 1;
    }

    const spawnRatePerSec = 8 * style.particleDensity;
    this.spawnAccumulator += dtSec * spawnRatePerSec;
    while (this.spawnAccumulator >= 1 && alive < targetMax) {
      this.spawnAccumulator -= 1;
      const slot = this.findInactiveSlot();
      if (slot === null) break;

      const lightIdx = Math.floor(this.nextRand() * visibleCount);
      const light = visibleLights[lightIdx];
      if (light === undefined || light.intensity <= 0.05) continue;

      const spreadX = Math.max(48, light.radiusPxX * 0.85);
      const lampTopY = light.floorWorldY - light.heightPx;
      const spawnX = light.worldX + (this.nextRand() - 0.5) * 2 * spreadX;
      const spawnY = lampTopY + this.nextRand() * (light.heightPx + light.radiusPxY * 0.65);

      slot.active = true;
      slot.x = spawnX;
      slot.y = spawnY;
      slot.vx = 2.5 + (this.nextRand() - 0.35) * 5.0;
      slot.vy = (this.nextRand() - 0.5) * 3.0;
      slot.age = 0;
      slot.life = 3.8 + this.nextRand() * 4.2;
      slot.baseScale = 0.22 + this.nextRand() * 0.22;
      slot.phase = this.nextRand() * Math.PI * 2;
      slot.tint = dustHex;
      slot.sprite.position.set(
        style.pixelSnap ? Math.round(spawnX) : spawnX,
        style.pixelSnap ? Math.round(spawnY) : spawnY,
      );
      slot.sprite.alpha = 0;
      slot.sprite.visible = true;
      alive += 1;
    }

    if (this.spawnAccumulator > 4) this.spawnAccumulator = 4;
    this.activeCount = alive;
  }

  destroy(): void {
    this.container.destroy({ children: true });
    this.texture.destroy(true);
    this.slots.length = 0;
    this.activeCount = 0;
  }

  private findInactiveSlot(): ParticleSlot | null {
    for (let i = 0; i < this.slots.length; i += 1) {
      const slot = this.slots[i]!;
      if (!slot.active) return slot;
    }
    return null;
  }

  /** Быстрый детерминированный xorshift32 (без Math.random и аллокаций). */
  private nextRand(): number {
    let x = this.rngState | 0;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.rngState = x;
    return ((x >>> 0) % 100000) / 100000;
  }
}

/** Мягкая микротекстура пылинки в воздухе (без яркой звёздочки/светлячка). */
function createDustMoteTexture(): Texture {
  if (typeof document === 'undefined') return Texture.WHITE;
  const size = 12;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx !== null) {
    const c = size / 2;
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.85)');
    grad.addColorStop(0.4, 'rgba(255, 255, 255, 0.32)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return Texture.from(canvas);
}
