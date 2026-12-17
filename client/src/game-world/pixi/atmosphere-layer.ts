/**
 * Оптимизированный атмосферный слой поверх чёткого пиксель-арта:
 *  1. Объёмная дрейфующая дымка / туман помещений (1 композитный спрайт на лампу).
 *  2. Мягкое объёмное рассеивание света / конусы (God Rays).
 *  3. Комбинированный селективный bloom-ореол (ядро + внешнее гало в 1 текстуре).
 *  4. Экранная виньетка переднего плана (рамка по краям viewport).
 *
 * Все спрайты в `worldContainer` используют единый `blendMode = 'add'` и сгруппированы
 * по текстурам — весь атмосферный слой рендерится без разрывов батча и без
 * переключения WebGL blend-state (вместо 6 спрайтов и 2 переключений на лампу).
 */
import { Container, Sprite, Texture } from 'pixi.js';

import type { RenderStyleConfig } from './render-style-config.js';
import { rgbTupleToHex } from './render-style-config.js';

/** Предварительно рассчитанная видимая лампа в мировых (world-container) пикселях. */
export interface VisibleAtmosphereLight {
  worldX: number;
  floorWorldY: number;
  heightPx: number;
  radiusPxX: number;
  radiusPxY: number;
  r: number;
  g: number;
  b: number;
  intensity: number;
  baseIntensity: number;
  isFlickering: boolean;
  seed: number;
}

export interface AtmosphereStats {
  godRaysVisible: number;
  bloomHalosVisible: number;
  fogLayersVisible: number;
}

export class AtmosphereLayer {
  readonly worldContainer: Container;
  readonly vignetteSprite: Sprite;
  readonly stats: AtmosphereStats = { godRaysVisible: 0, bloomHalosVisible: 0, fogLayersVisible: 0 };

  private readonly maxLights: number;
  private readonly coneTexture: Texture;
  private readonly haloTexture: Texture;
  private readonly mistTexture: Texture;
  private readonly vignetteTexture: Texture;
  private readonly fogSprites: Sprite[] = [];
  private readonly coneSprites: Sprite[] = [];
  private readonly haloSprites: Sprite[] = [];

  constructor(maxLights: number) {
    this.maxLights = maxLights;

    this.mistTexture = createVolumetricMistTexture();
    this.coneTexture = createLightConeTexture();
    this.haloTexture = createCombinedHaloTexture();
    this.vignetteTexture = createVignetteTexture();

    const worldContainer = new Container();
    worldContainer.zIndex = 4500;
    worldContainer.eventMode = 'none';
    worldContainer.interactiveChildren = false;
    this.worldContainer = worldContainer;

    // Группируем по типу текстуры и единому blendMode='add' -> минимум draw calls!
    for (let i = 0; i < maxLights; i += 1) {
      const fog = new Sprite(this.mistTexture);
      fog.anchor.set(0.5, 0.5);
      fog.blendMode = 'add';
      fog.visible = false;
      fog.eventMode = 'none';
      worldContainer.addChild(fog);
      this.fogSprites.push(fog);
    }

    for (let i = 0; i < maxLights; i += 1) {
      const cone = new Sprite(this.coneTexture);
      cone.anchor.set(0.5, 0.05);
      cone.blendMode = 'add';
      cone.visible = false;
      cone.eventMode = 'none';
      worldContainer.addChild(cone);
      this.coneSprites.push(cone);
    }

    for (let i = 0; i < maxLights; i += 1) {
      const halo = new Sprite(this.haloTexture);
      halo.anchor.set(0.5, 0.5);
      halo.blendMode = 'add';
      halo.visible = false;
      halo.eventMode = 'none';
      worldContainer.addChild(halo);
      this.haloSprites.push(halo);
    }

    const vignette = new Sprite(this.vignetteTexture);
    vignette.anchor.set(0, 0);
    vignette.position.set(0, 0);
    vignette.eventMode = 'none';
    vignette.visible = false;
    this.vignetteSprite = vignette;
  }

  /**
   * Обновляет объёмную дымку, мягкие лучи, bloom-ореолы и виньетку. Ноль аллокаций на кадр.
   */
  update(
    visibleLights: readonly VisibleAtmosphereLight[],
    visibleCount: number,
    lightEnabled: boolean,
    style: RenderStyleConfig,
    screenWidth: number,
    screenHeight: number,
    timeSec: number,
  ): void {
    if (style.vignetteStrength > 0.001 && screenWidth > 0 && screenHeight > 0) {
      this.vignetteSprite.visible = true;
      if (this.vignetteSprite.width !== screenWidth) this.vignetteSprite.width = screenWidth;
      if (this.vignetteSprite.height !== screenHeight) this.vignetteSprite.height = screenHeight;
      this.vignetteSprite.tint = rgbTupleToHex(style.vignetteColor);
      this.vignetteSprite.alpha = style.vignetteStrength;
    } else {
      this.vignetteSprite.visible = false;
    }

    const activeAtmosphere = lightEnabled && (style.fogEnabled || style.godRaysEnabled || style.bloomEnabled);
    this.worldContainer.visible = activeAtmosphere;
    if (!activeAtmosphere) {
      this.stats.godRaysVisible = 0;
      this.stats.bloomHalosVisible = 0;
      this.stats.fogLayersVisible = 0;
      return;
    }

    const count = Math.min(visibleCount, this.maxLights);
    let conesDrawn = 0;
    let halosDrawn = 0;
    let fogDrawn = 0;

    for (let i = 0; i < this.maxLights; i += 1) {
      const fog = this.fogSprites[i]!;
      const cone = this.coneSprites[i]!;
      const halo = this.haloSprites[i]!;

      if (i >= count) {
        fog.visible = false;
        cone.visible = false;
        halo.visible = false;
        continue;
      }

      const light = visibleLights[i]!;
      if (light.intensity <= 0.001) {
        fog.visible = false;
        cone.visible = false;
        halo.visible = false;
        continue;
      }

      const lampY = light.floorWorldY - light.heightPx;
      const shimmer = 0.94 + 0.06 * Math.sin(timeSec * 1.15 + light.seed * 3.17);
      const energy = Math.min(2.2, light.intensity);

      const tintHex = rgbToHexFloats(
        Math.min(1, light.r * (0.85 + 0.15 * style.highlightTint[0])),
        Math.min(1, light.g * (0.85 + 0.15 * style.highlightTint[1])),
        Math.min(1, light.b * (0.85 + 0.15 * style.highlightTint[2])),
      );

      // --- Объёмная дымка / туман воздуха в помещении (1 оптимизированный слой) ---
      if (style.fogEnabled && style.fogDensity > 0.001) {
        const fogHex = rgbToHexFloats(
          Math.min(1, light.r * 0.55 + style.fogHazeTint[0] * 0.45),
          Math.min(1, light.g * 0.55 + style.fogHazeTint[1] * 0.45),
          Math.min(1, light.b * 0.55 + style.fogHazeTint[2] * 0.45),
        );
        const driftX = Math.sin(timeSec * 0.2 + light.seed * 2.3) * 22;
        const driftY = Math.cos(timeSec * 0.15 + light.seed * 1.7) * 5;
        const breathe = 0.9 + 0.1 * Math.sin(timeSec * 0.4 + light.seed);
        const midY = light.floorWorldY - light.heightPx * 0.25;

        fog.visible = true;
        fog.position.set(light.worldX + driftX, midY + driftY);
        fog.width = Math.max(light.radiusPxX * 1.45, 168);
        fog.height = Math.max(light.radiusPxY * 1.2 + light.heightPx * 0.5, 116);
        fog.tint = fogHex;
        fog.alpha = Math.min(0.16, style.fogDensity * 0.34 * Math.min(1.25, energy * 0.6) * breathe);
        fogDrawn += 1;
      } else {
        fog.visible = false;
      }

      // --- Мягкий широкий световой конус ---
      if (style.godRaysEnabled && style.godRaysStrength > 0.001) {
        cone.visible = true;
        cone.position.set(light.worldX, lampY);
        cone.width = Math.max(light.radiusPxX * 1.15, 116);
        cone.height = Math.max(light.heightPx * 1.25 + light.radiusPxY * 0.45, 104);
        cone.rotation = style.godRaysAngleRad + Math.sin(timeSec * 0.3 + light.seed) * 0.01;
        cone.tint = tintHex;
        cone.alpha = Math.min(0.28, style.godRaysStrength * Math.min(1.25, energy * 0.46) * shimmer);
        conesDrawn += 1;
      } else {
        cone.visible = false;
      }

      // --- Комбинированный селективный Bloom-ореол (ядро + гало за 1 спрайт) ---
      if (style.bloomEnabled && style.bloomStrength > 0.001) {
        const overThreshold = Math.max(0, energy - style.bloomThreshold);
        const flickerBoost = light.isFlickering ? 1.28 : 1.0;
        const bloomWeight = (0.34 + overThreshold * 0.58) * flickerBoost;

        const haloSize = Math.max(light.radiusPxX * 0.84, 84);
        halo.visible = true;
        halo.position.set(light.worldX, lampY);
        halo.width = haloSize;
        halo.height = haloSize * 0.85;
        halo.tint = tintHex;
        halo.alpha = Math.min(0.48, style.bloomStrength * bloomWeight * 0.58 * shimmer);
        halosDrawn += 1;
      } else {
        halo.visible = false;
      }
    }

    this.stats.godRaysVisible = conesDrawn;
    this.stats.bloomHalosVisible = halosDrawn;
    this.stats.fogLayersVisible = fogDrawn;
  }

  destroy(): void {
    this.worldContainer.destroy({ children: true });
    this.vignetteSprite.destroy();
    this.coneTexture.destroy(true);
    this.haloTexture.destroy(true);
    this.mistTexture.destroy(true);
    this.vignetteTexture.destroy(true);
    this.fogSprites.length = 0;
    this.coneSprites.length = 0;
    this.haloSprites.length = 0;
  }
}

function rgbToHexFloats(r: number, g: number, b: number): number {
  const rb = Math.max(0, Math.min(255, Math.round(r * 255)));
  const gb = Math.max(0, Math.min(255, Math.round(g * 255)));
  const bb = Math.max(0, Math.min(255, Math.round(b * 255)));
  return (rb << 16) | (gb << 8) | bb;
}

/** Комбинированная текстура селективного bloom-ореола (яркое мягкое ядро + широкое гало). */
function createCombinedHaloTexture(): Texture {
  if (typeof document === 'undefined') return Texture.WHITE;
  const size = 128;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx !== null) {
    const c = size / 2;
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 1.0)');
    grad.addColorStop(0.14, 'rgba(255, 255, 255, 0.72)');
    grad.addColorStop(0.32, 'rgba(255, 255, 255, 0.28)');
    grad.addColorStop(0.65, 'rgba(255, 255, 255, 0.08)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return Texture.from(canvas);
}

/**
 * Создаёт процедурную текстуру объёмной слоистой дымки (туман/пылевая взвесь)
 * из нескольких мягких перекрывающихся облачков с плавным краем.
 */
function createVolumetricMistTexture(): Texture {
  if (typeof document === 'undefined') return Texture.WHITE;
  const width = 192;
  const height = 128;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx !== null) {
    const puffs: readonly [number, number, number, number][] = [
      [0.5, 0.52, 0.44, 0.4],
      [0.3, 0.48, 0.3, 0.32],
      [0.7, 0.54, 0.32, 0.32],
      [0.44, 0.38, 0.24, 0.24],
      [0.58, 0.64, 0.26, 0.26],
    ];
    for (const [cx, cy, rFrac, peakAlpha] of puffs) {
      const px = cx * width;
      const py = cy * height;
      const r = rFrac * width;
      const grad = ctx.createRadialGradient(px, py, 0, px, py, r);
      grad.addColorStop(0.0, `rgba(255, 255, 255, ${peakAlpha})`);
      grad.addColorStop(0.48, `rgba(255, 255, 255, ${peakAlpha * 0.42})`);
      grad.addColorStop(1.0, 'rgba(255, 255, 255, 0.0)');
      ctx.fillStyle = grad;
      ctx.fillRect(0, 0, width, height);
    }
  }
  return Texture.from(canvas);
}

/** Создаёт процедурную текстуру широкого мягкого светового конуса в дымке. */
function createLightConeTexture(): Texture {
  if (typeof document === 'undefined') return Texture.WHITE;
  const width = 96;
  const height = 192;
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (ctx !== null) {
    const img = ctx.createImageData(width, height);
    const data = img.data;
    for (let y = 0; y < height; y += 1) {
      const v = y / (height - 1);
      const fadeIn = Math.min(1, v / 0.14);
      const fadeOut = (1 - v) * (1 - v);
      const halfSpan = 0.16 + v * 0.34;
      for (let x = 0; x < width; x += 1) {
        const u = x / (width - 1) - 0.5;
        const radial = Math.max(0, 1 - Math.abs(u) / halfSpan);
        const softEdge = radial * radial * (3 - 2 * radial);
        const shaft = 0.9 + 0.1 * Math.cos(u * 18.0);
        const alpha = fadeIn * fadeOut * softEdge * shaft;
        const idx = (y * width + x) * 4;
        data[idx] = 255;
        data[idx + 1] = 255;
        data[idx + 2] = 255;
        data[idx + 3] = Math.max(0, Math.min(255, Math.round(alpha * 255)));
      }
    }
    ctx.putImageData(img, 0, 0);
  }
  return Texture.from(canvas);
}

/** Создаёт процедурную текстуру виньетки переднего плана (прозрачный центр, тёмные края). */
function createVignetteTexture(): Texture {
  if (typeof document === 'undefined') return Texture.WHITE;
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (ctx !== null) {
    const c = size / 2;
    const grad = ctx.createRadialGradient(c, c, size * 0.32, c, c, size * 0.72);
    grad.addColorStop(0.0, 'rgba(255, 255, 255, 0.0)');
    grad.addColorStop(0.62, 'rgba(255, 255, 255, 0.06)');
    grad.addColorStop(0.86, 'rgba(255, 255, 255, 0.48)');
    grad.addColorStop(1.0, 'rgba(255, 255, 255, 1.0)');
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  return Texture.from(canvas);
}
