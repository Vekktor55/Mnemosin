/**
 * PixiJS renderer тестовой комнаты P03 (P05-B §3, §4.6).
 *
 * Pixel-art: antialias:false, roundPixels:true, nearest-фильтрация текстур.
 * Камера — через Container transform; depth sorting — foot point worldY (+tie-break).
 * Проекция — фронтальная ортографическая 3/4 (top-down oblique, yaw=0°):
 * прямоугольные тайлы пола, фасады стен/дверей вверх по -Y на elevationStep.
 *
 * Два визуальных слоя:
 *  1. Комната — baked-спрайт из Blender (OBLIQUE_ROOM), зеркалённый под screenX = +x·tileWidth,
 *     с динамическим многоисточниковым освещением по Albedo + Normal + Data(AO, Height Z);
 *     примитивный drawStaticRoom оставлен как A/B-fallback (USE_BAKED_ROOM).
 *  2. Персонажи — 4/8-направленный спрайт-лист (hero-sheet.png + hero-sheet.json):
 *     клипы idle/walk × направления манифеста, плавный facingAngle, якоря ног
 *     и динамические тени силуэта от ламп комнаты.
 *
 * Рендер-цикл принадлежит GameWorld (независим от WebSocket); здесь только
 * отрисовка по мировым координатам через GridProjection.
 */
import { Application, Assets, Container, Filter, Graphics, Rectangle, Sprite, Texture, UniformGroup } from 'pixi.js';

import { depthKey, depthTieBreak, GridProjection } from '../projection/GridProjection.js';
import type { WorldPoint } from '../projection/GridProjection.js';
import { OCCLUSION_FADE_MS, resolveOccludedRoomIds, stepOcclusionAlpha, computeWallSortY } from '../occlusion.js';
import { OBLIQUE_ROOM } from '../room/oblique-room.js';
import type { FloorVisualsPayload } from '../room/floor-visuals.js';
import { CHARACTER_VISUAL_CONFIG } from '../character/character-config.js';
import {
  CharacterAnimator,
  characterAnimatorConfig,
  type CharacterAnimationFrame,
  type CharacterFrameAnchor,
} from '../character/character-animator.js';
import {
  HERO_SHEET_IMAGE_URL,
  HERO_SHEET_MANIFEST_URL,
  parseHeroSheetManifest,
  type HeroSheetManifest,
} from '../character/hero-sheet.js';
import { computeShadowCasts, type FloorShadowModel } from '../character/character-shadow.js';
import { CLIENT_MOVEMENT_CONFIG } from '../movement/movement-config.js';
import type { FloorOcclusionWall, SceneObject } from '@mnemosin/contracts';

const DOOR_OPEN_COLOR = 0x3f9b5a;
const DOOR_CLOSED_COLOR = 0x9b5a3f;
const DOOR_LOCKED_COLOR = 0x7a3f9b;
const PLAYER_OWN_COLOR = 0x7fd07f;
const PLAYER_REMOTE_COLOR = 0xd07f7f;
const PLAYER_REMOTE_TINT = 0xff9d9d;
const PLAYER_SIZE = 0.5; // доля tileWidth (fallback-прямоугольник)
const PLAYER_BODY_HEIGHT_FRACTION = 0.8; // доля tileDepth (fallback-прямоугольник)
/** Сглаживание скорости персонажа для анимации (мс): гасит «ступеньки» шага симуляции. */
const PLAYER_VELOCITY_SMOOTHING_MS = 50;
/** Максимальный интервал между обновлениями игрока (мс) — защита от скачка после паузы. */
const MAX_PLAYER_UPDATE_DT_MS = 250;

// Динамическое освещение сцены (комната + персонажи)
const USE_DYNAMIC_LIGHT = true;
const SHOW_LIGHT_MARKERS = true; // отладочные маркеры ламп в сцене (клавиша M)
const MAX_LIGHTS = 8;

const DEFAULT_HERO_NORMAL_IMAGE = '/characters/hero-normal-sheet.png';
const DEFAULT_HERO_AO_IMAGE = '/characters/hero-ao-sheet.png';

/** Заглушка листа на время загрузки: аниматор не тикает, пока лист не пришёл. */
const EMPTY_SHEET = Object.freeze({
  frameWidth: 1,
  frameHeight: 1,
  animations: Object.freeze({}),
  originAnchor: Object.freeze({ x: 0.5, y: 0.5 }),
});

const ROOM_LIGHT_FILES = {
  albedo: '/rooms/room-albedo.png',
  normal: '/rooms/room-normal.png',
  data: '/rooms/room-data.png',
} as const;

// Высота стен в мировых тайлах, соответствующая G = 1.0 в room-data.png (ROOM_MAX_Z в Blender)
const ROOM_MAX_HEIGHT_TILES = 2.0;

export interface SceneLight {
  readonly id: string;
  /** Позиция лампы на сетке комнаты в мировых тайлах. */
  readonly x: number;
  readonly y: number;
  /** Высота лампы над полом в мировых тайлах (0 = пол, ~1.5–1.8 = потолок/стена). */
  readonly z: number;
  /** Цвет RGB в диапазоне 0..1. */
  readonly color: readonly [number, number, number];
  /** Яркость (обычно 0.8..2.5). */
  readonly intensity: number;
  /** Радиус затухания в мировых тайлах. */
  readonly radius: number;
  readonly enabled: boolean;
  /** Опциональное мерцание (для аварийных / неисправных ламп). */
  readonly flicker?: {
    readonly speed: number;
    readonly amount: number; // 0..1 — глубина просадки яркости
    readonly seed?: number;
  };
}

/** Стартовый набор ламп для тестовой комнаты вокруг OBLIQUE_ROOM.anchor. */
function createDefaultRoomLights(): SceneLight[] {
  const { cx, cy } = OBLIQUE_ROOM.anchor;
  return [
    {
      id: 'ceiling-main',
      x: cx - 0.6,
      y: cy - 0.4,
      z: 1.85,
      color: [0.96, 0.91, 0.8], // тёплый тусклый потолочный свет
      intensity: 1.65,
      radius: 5.5,
      enabled: true,
    },
    {
      id: 'emergency-red',
      x: cx + 2.3,
      y: cy - 1.3,
      z: 1.35,
      color: [1.0, 0.2, 0.14], // красный аварийный фонарь на стене
      intensity: 2.1,
      radius: 4.2,
      enabled: true,
      flicker: { speed: 6.5, amount: 0.35, seed: 1.4 },
    },
    {
      id: 'console-blue',
      x: cx - 2.4,
      y: cy + 1.0,
      z: 0.75,
      color: [0.28, 0.56, 1.0], // холодный свет от терминала / двери
      intensity: 1.25,
      radius: 3.4,
      enabled: true,
      flicker: { speed: 2.2, amount: 0.08, seed: 4.2 },
    },
  ];
}

const CHAR_LIGHT_VERT = `
  in vec2 aPosition;

  out vec2 vTextureCoord;
  out vec2 vLocalCoord;
  out vec2 vScreenPos;
  out float vTopY;
  out float vSpriteH;

  uniform vec4 uInputSize;
  uniform vec4 uOutputFrame;
  uniform vec4 uOutputTexture;

  vec4 filterVertexPosition(void) {
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    return vec4(position, 0.0, 1.0);
  }

  vec2 filterTextureCoord(void) {
    return aPosition * (uOutputFrame.zw * uInputSize.zw);
  }

  void main(void) {
    gl_Position = filterVertexPosition();
    vTextureCoord = filterTextureCoord();
    vLocalCoord = aPosition;
    vScreenPos = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    vTopY = uOutputFrame.y;
    vSpriteH = uOutputFrame.w;
  }
`;

const CHAR_LIGHT_FRAG = `
  precision highp float;

  const int MAX_LIGHTS = ${MAX_LIGHTS};
  const float LIGHT_WRAP = 0.45;      // мягкое огибание светом боковых граней (0 = жёсткий Ламберт)
  const float RIM_STRENGTH = 0.55;    // контровой свет по силуэту, когда лампа сзади/сбоку
  const float BOUNCE_STRENGTH = 0.18; // отражённый свет от освещённого пола рядом с лампой

  in vec2 vTextureCoord;
  in vec2 vLocalCoord;
  in vec2 vScreenPos;
  in float vTopY;
  in float vSpriteH;

  out vec4 finalColor;

  uniform sampler2D uTexture;
  uniform sampler2D uNormalMap;
  uniform sampler2D uAoMap;

  // Параметры конкретного спрайта персонажа
  uniform vec4 uFrameUV;      // (u0, v0, uWidth, vHeight) активного кадра
  uniform float uAnchorY;     // точка контакта ног с полом (0..1)
  uniform float uLightGain;   // множитель отклика тёмной одежды на свет
  uniform float uAoStrength;
  uniform float uSpecStrength;

  // Общие источники света сцены
  uniform vec3 uProjScale;    // (tileWidth, tileDepth, elevationStep) * worldScale
  uniform vec3 uAmbientColor;
  uniform float uLightCount;
  uniform vec4 uLightPosRad[MAX_LIGHTS];   // (screenX, floorScreenY, heightZPx, radiusTiles)
  uniform vec4 uLightColorInt[MAX_LIGHTS]; // (r, g, b, intensity)

  void main(void) {
    vec4 albedoSample = texture(uTexture, vTextureCoord);
    if (albedoSample.a <= 0.001) {
      finalColor = vec4(0.0);
      return;
    }

    vec3 albedo = albedoSample.rgb / albedoSample.a;
    // Лёгкий подъём для совсем чёрной одежды, чтобы цветные лампы на ней читались
    vec3 litAlbedo = max(albedo, vec3(0.05));

    vec2 mapUV = uFrameUV.xy + vLocalCoord * uFrameUV.zw;
    vec3 rawN = texture(uNormalMap, mapUV).rgb * 2.0 - 1.0;

    // Оси Blender -> экран Mnemosin (+X вправо, +Y вниз/на камеру, +Z вверх)
    vec3 nVec = vec3(-rawN.x, rawN.y, rawN.z);
    vec3 N = length(nVec) > 0.0001 ? normalize(nVec) : vec3(0.0, 0.0, 1.0);

    float ao = texture(uAoMap, mapUV).r;
    float aoFactor = pow(clamp(ao, 0.0, 1.0), uAoStrength);

    float footY = vTopY + vSpriteH * uAnchorY;
    float pixelZ = max(0.0, (uAnchorY - vLocalCoord.y) * vSpriteH);
    vec3 V = normalize(vec3(0.0, 0.78, 0.62));
    float fresnel = pow(1.0 - max(dot(N, V), 0.0), 2.0);

    vec3 direct = vec3(0.0);
    for (int i = 0; i < MAX_LIGHTS; i++) {
      if (float(i) >= uLightCount) break;

      vec4 posRad = uLightPosRad[i];
      vec4 colInt = uLightColorInt[i];
      if (colInt.a <= 0.0001 || posRad.w <= 0.0001) continue;

      vec3 toLightWorld = vec3(
        (posRad.x - vScreenPos.x) / uProjScale.x,
        (posRad.y - footY) / uProjScale.y,
        (posRad.z - pixelZ) / uProjScale.z
      );

      float dist = length(toLightWorld);
      if (dist >= posRad.w) continue;

      vec3 L = dist > 0.0001 ? (toLightWorld / dist) : vec3(0.0, 0.0, 1.0);
      float atten = 1.0 - dist / posRad.w;
      atten = atten * atten;

      float ndotl = dot(N, L);

      // 1. Wrap diffuse: свет мягко огибает боковые грани силуэта
      float wrapDiff = clamp((ndotl + LIGHT_WRAP) / (1.0 + LIGHT_WRAP), 0.0, 1.0);
      wrapDiff = wrapDiff * wrapDiff;

      // 2. Блик Blinn-Phong на освещённой стороне
      vec3 H = normalize(L + V);
      float spec = pow(max(dot(N, H), 0.0), 18.0) * uSpecStrength * smoothstep(-0.05, 0.2, ndotl);

      // 3. Контровой свет (rim light) по краю силуэта со стороны лампы
      vec2 nXZ = N.xz;
      vec2 lXZ = L.xz;
      float sideAlign = (length(nXZ) > 0.001 && length(lXZ) > 0.001)
        ? clamp(dot(normalize(nXZ), normalize(lXZ)) * 0.5 + 0.5, 0.0, 1.0)
        : 0.5;
      float rim = fresnel * sideAlign * RIM_STRENGTH;

      // 4. Отражённый свет от пола вокруг персонажа
      float bounce = BOUNCE_STRENGTH * aoFactor;

      vec3 lightEnergy = colInt.rgb * (colInt.a * uLightGain * atten);
      direct += lightEnergy * (
        litAlbedo * (wrapDiff + bounce) +
        vec3(spec + rim) * (0.25 + 0.75 * aoFactor)
      );
    }

    vec3 lit = albedo * (uAmbientColor * aoFactor) + direct;
    // Мягкая компрессия пересветов при наложении нескольких ламп
    lit = lit / (vec3(1.0) + max(lit - vec3(0.85), vec3(0.0)) * 0.65);

    finalColor = vec4(lit * albedoSample.a, albedoSample.a);
  }
`;
const ROOM_LIGHT_VERT = `
  in vec2 aPosition;

  out vec2 vTextureCoord;
  out vec2 vScreenPos;

  uniform vec4 uInputSize;
  uniform vec4 uOutputFrame;
  uniform vec4 uOutputTexture;

  vec4 filterVertexPosition(void) {
    vec2 position = aPosition * uOutputFrame.zw + uOutputFrame.xy;
    position.x = position.x * (2.0 / uOutputTexture.x) - 1.0;
    position.y = position.y * (2.0 * uOutputTexture.z / uOutputTexture.y) - uOutputTexture.z;
    return vec4(position, 0.0, 1.0);
  }

  vec2 filterTextureCoord(void) {
    return aPosition * (uOutputFrame.zw * uInputSize.zw);
  }

  void main(void) {
    gl_Position = filterVertexPosition();
    vTextureCoord = filterTextureCoord();
    vScreenPos = aPosition * uOutputFrame.zw + uOutputFrame.xy;
  }
`;

const ROOM_LIGHT_FRAG = `
  precision highp float;

  const int MAX_LIGHTS = ${MAX_LIGHTS};

  in vec2 vTextureCoord;
  in vec2 vScreenPos;

  out vec4 finalColor;

  uniform sampler2D uTexture;
  uniform sampler2D uNormalMap;
  uniform sampler2D uDataMap;

  // Параметры комнаты
  uniform vec4 uRoomBounds;   // (left, top, width, height) комнаты на экране
  uniform float uMaxHeightPx; // ROOM_MAX_HEIGHT_TILES * elevationStep * worldScaleY
  uniform float uMirrorX;     // 1.0 при room.scale.x = -1
  uniform float uLightGain;
  uniform float uAoStrength;
  uniform float uSpecStrength;

  // Общие источники света сцены
  uniform vec3 uProjScale;    // (tileWidth, tileDepth, elevationStep) * worldScale
  uniform vec3 uAmbientColor;
  uniform float uLightCount;
  uniform vec4 uLightPosRad[MAX_LIGHTS];   // (screenX, floorScreenY, heightZPx, radiusTiles)
  uniform vec4 uLightColorInt[MAX_LIGHTS]; // (r, g, b, intensity)

  void main(void) {
    vec4 albedoSample = texture(uTexture, vTextureCoord);
    if (albedoSample.a <= 0.001) {
      finalColor = vec4(0.0);
      return;
    }

    vec3 albedo = albedoSample.rgb / albedoSample.a;

    vec2 localUV = clamp((vScreenPos - uRoomBounds.xy) / uRoomBounds.zw, 0.0, 1.0);
    vec2 mapUV = vec2(mix(localUV.x, 1.0 - localUV.x, uMirrorX), localUV.y);

    vec3 rawN = texture(uNormalMap, mapUV).rgb * 2.0 - 1.0;
    float nx = mix(-rawN.x, rawN.x, uMirrorX);
    vec3 nVec = vec3(nx, rawN.y, rawN.z);
    vec3 N = length(nVec) > 0.0001 ? normalize(nVec) : vec3(0.0, 0.0, 1.0);

    vec2 data = texture(uDataMap, mapUV).rg;
    float aoFactor = pow(clamp(data.r, 0.0, 1.0), uAoStrength);

    float pixelZ = data.g * uMaxHeightPx;
    float pixelFloorY = vScreenPos.y + pixelZ;
    vec3 V = normalize(vec3(0.0, 0.78, 0.62));

    vec3 direct = vec3(0.0);
    for (int i = 0; i < MAX_LIGHTS; i++) {
      if (float(i) >= uLightCount) break;

      vec4 posRad = uLightPosRad[i];
      vec4 colInt = uLightColorInt[i];
      if (colInt.a <= 0.0001 || posRad.w <= 0.0001) continue;

      vec3 toLightWorld = vec3(
        (posRad.x - vScreenPos.x) / uProjScale.x,
        (posRad.y - pixelFloorY) / uProjScale.y,
        (posRad.z - pixelZ) / uProjScale.z
      );

      float dist = length(toLightWorld);
      if (dist >= posRad.w) continue;

      vec3 L = dist > 0.0001 ? (toLightWorld / dist) : vec3(0.0, 0.0, 1.0);
      float atten = 1.0 - dist / posRad.w;
      atten = atten * atten;

      float diff = max(dot(N, L), 0.0);
      vec3 H = normalize(L + V);
      float spec = pow(max(dot(N, H), 0.0), 16.0) * uSpecStrength * smoothstep(0.0, 0.15, diff);

      direct += colInt.rgb * (colInt.a * uLightGain * atten)
        * (albedo * diff + vec3(spec) * (0.25 + 0.75 * aoFactor));
    }

    vec3 lit = albedo * (uAmbientColor * aoFactor) + direct;
    lit = lit / (vec3(1.0) + max(lit - vec3(0.85), vec3(0.0)) * 0.65);

    finalColor = vec4(lit * albedoSample.a, albedoSample.a);
  }
`;

interface PlayerSprite {
  readonly sprite: Sprite;
  /** Контактный AO-овал прямо под подошвами. */
  readonly contactShadow: Graphics;
  /** До двух теневых силуэтов от ламп комнаты. */
  readonly shadowSprites: readonly Sprite[];
  /** Пересоздаётся после загрузки спрайт-листа. */
  animator: CharacterAnimator;
  /** Сглаженная фактическая скорость после коллизий (не входной вектор клавиш). */
  readonly velocity: { x: number; y: number };
  last: WorldPoint;
  lastUpdateAtMs: number;
  own: boolean;
  lightFilter: Filter | null;
  charUniforms: UniformGroup | null;
}

/** Готовый к отрисовке клип спрайт-листа: нарезка кадров + якоря ног. */
interface CharacterClipRuntime {
  readonly key: string;
  readonly textures: readonly Texture[];
  readonly anchors: readonly CharacterFrameAnchor[];
  readonly fps: number;
  readonly loop: boolean;
}

export class PixiRenderer {
  private projection: GridProjection;
  private app: Application | null = null;
  private world: Container | null = null;
  private readonly players = new Map<string, PlayerSprite>();
  private readonly sceneObjectSprites: Graphics[] = [];
  /** Клипы спрайт-листа персонажа (ключ → нарезка кадров). */
  private readonly clips = new Map<string, CharacterClipRuntime>();
  private sheet: HeroSheetManifest | null = null;
  /** Комнаты и лампы этажа — для динамических теней силуэта. */
  private shadowModel: FloorShadowModel = { rooms: [], lights: [] };
  private lastRenderAt = 0;
  private elapsedSec = 0;

  // Визуальные данные этажа (Трек B): фон-текстура и прозрачные южные стены.
  private floorVisuals: FloorVisualsPayload | null = null;
  private backgroundSprite: Sprite | null = null;
  private occlusionLayer: Container | null = null;
  private readonly occlusionSprites = new Map<
    string,
    { readonly sprite: Sprite; readonly wall: FloorOcclusionWall; alpha: number }
  >();
  /** Позиция ЛОКАЛЬНОГО игрока: только она делает стены прозрачными. */
  private ownPlayerPosition: WorldPoint | null = null;

  // Система освещения сцены (мировые координаты)
  private lightEnabled = USE_DYNAMIC_LIGHT;
  private showLightMarkers = SHOW_LIGHT_MARKERS;
  private blackoutMode = false;
  private ambientColor: [number, number, number] = [0.12, 0.14, 0.2];
  private lights: SceneLight[] = createDefaultRoomLights();
  private sceneLightUniforms: UniformGroup | null = null;
  private lightMarkersContainer: Container | null = null;
  private readonly lightMarkerNodes: Graphics[] = [];
  private onKeyDown: ((e: KeyboardEvent) => void) | null = null;

  // Общие атласы Normal + AO для персонажей
  private charNormalSource: Texture['source'] | null = null;
  private charAoSource: Texture['source'] | null = null;

  // Фильтр комнаты
  private roomSprite: Sprite | null = null;
  private roomLightFilter: Filter | null = null;
  private roomUniforms: UniformGroup | null = null;

  constructor(projection: GridProjection) {
    this.projection = projection;
  }

  async init(parent: HTMLElement): Promise<void> {
    const app = new Application();
    await app.init({
      antialias: false,
      background: 0x0a0a10,
      resizeTo: parent,
      roundPixels: true,
    });
    this.app = app;
    this.world = new Container();
    this.world.sortableChildren = true;
    app.stage.addChild(this.world);
    parent.appendChild(app.canvas);

    this.initSceneLighting();

    if (this.floorVisuals !== null) {
      // Этаж из контента (Трек B): фон-текстура + калибровка проекции + стены.
      await this.applyFloorVisuals();
    } else {
      // P03-fallback: baked-комната тестовой комнаты.
      await this.drawBakedRoom();
    }

    await this.loadCharacter();
    this.rebuildLightMarkers();
    this.setupLightingDebugHotkeys();

    // камера сразу в центр комнаты, не дожидаясь первого scene:keyframe
    const center = this.floorVisuals?.defaultCenter ?? { x: OBLIQUE_ROOM.anchor.cx, y: OBLIQUE_ROOM.anchor.cy };
    this.centerOn(center, { width: parent.clientWidth, height: parent.clientHeight });
    this.render();
  }

  /**
   * Визуальные данные этажа (Трек B): фон-текстура, калибровка проекции и
   * южные стены с прозрачностью.
   *
   * Вызывается ДО `init()` (данные грузятся параллельно с инициализацией
   * PixiJS) либо после — тогда применяются немедленно.
   */
  async setFloorVisuals(visuals: FloorVisualsPayload | null): Promise<void> {
    this.floorVisuals = visuals;
    // Комнаты и лампы этажа нужны для динамических теней силуэта.
    this.shadowModel = visuals?.shadowModel ?? { rooms: [], lights: [] };
    if (this.app !== null && this.world !== null) {
      await this.applyFloorVisuals();
    }
  }

  get canvas(): HTMLCanvasElement | null {
    return this.app?.canvas ?? null;
  }

  /** Обновляет список источников света в мировых координатах комнаты (до MAX_LIGHTS). */
  setLights(lights: readonly SceneLight[]): void {
    this.lights = lights.slice(0, MAX_LIGHTS);
    this.rebuildLightMarkers();
  }

  /** Задаёт общий рассеянный свет сцены (RGB 0..1). */
  setAmbient(rgb: readonly [number, number, number]): void {
    this.ambientColor = [rgb[0], rgb[1], rgb[2]];
  }

  setSceneObjects(objects: readonly SceneObject[]): void {
    const world = this.world;
    if (world === null) return;
    for (const sprite of this.sceneObjectSprites) sprite.destroy();
    this.sceneObjectSprites.length = 0;
    for (const object of objects) {
      const marker = new Graphics();
      marker.roundPixels = true;
      marker.circle(0, 0, 0.18 * this.projection.config.tileWidth);
      marker.fill(this.doorColor(object.portalState));
      marker.position.set(...this.toPositionArgs(this.projection.worldToScreen(object.position)));
      marker.zIndex = this.sortKey(object.position) + 0.5;
      world.addChild(marker);
      this.sceneObjectSprites.push(marker);
    }
  }

  setPlayer(participantId: string, position: WorldPoint, own: boolean): void {
    const { tileWidth, tileDepth } = this.projection.config;
    // Только локальный игрок влияет на прозрачность южных стен.
    if (own) this.ownPlayerPosition = position;
    let entry = this.players.get(participantId);
    if (entry === undefined) {
      entry = this.createPlayerEntry(position, own);
      this.players.set(participantId, entry);
    }

    const now = performance.now();
    const dtMs = entry.lastUpdateAtMs === 0 ? 0 : Math.min(now - entry.lastUpdateAtMs, MAX_PLAYER_UPDATE_DT_MS);
    entry.lastUpdateAtMs = now;
    this.updateEntryVelocity(entry, position, dtMs);
    entry.last = position;
    entry.own = own;

    if (this.sheet === null) {
      // Спрайт-лист не загрузился — примитивный прямоугольник вместо персонажа.
      entry.sprite.filters = null;
      entry.sprite.texture = Texture.WHITE;
      entry.sprite.width = PLAYER_SIZE * 0.5 * tileWidth;
      entry.sprite.height = PLAYER_BODY_HEIGHT_FRACTION * tileDepth;
      entry.sprite.anchor.set(0.5, 1); // нижняя кромка = точка контакта с полом
      entry.sprite.tint = own ? PLAYER_OWN_COLOR : PLAYER_REMOTE_COLOR;
    } else {
      this.ensurePlayerLightFilter(entry);
      entry.sprite.scale.set(1, 1); // сброс масштаба fallback-прямоугольника
      entry.sprite.tint = own ? 0xffffff : PLAYER_REMOTE_TINT;
      entry.sprite.filters = this.lightEnabled && entry.lightFilter !== null ? [entry.lightFilter] : null;
    }

    const screen = this.projection.worldToScreen(position);
    entry.sprite.position.set(...this.toPositionArgs(screen));
    // zIndex = worldY * 100 для корректной Y-сортировки с южными стенами
    entry.sprite.zIndex = Math.round(position.y * 100);
    // Контактный AO-овал стоит ровно под подошвами персонажа.
    entry.contactShadow.position.set(...this.toPositionArgs(screen));
    entry.contactShadow.zIndex = entry.sprite.zIndex - 1;
  }

  /** Создаёт спрайт персонажа, контактный AO-овал и тени силуэта. */
  private createPlayerEntry(position: WorldPoint, own: boolean): PlayerSprite {
    const { tileWidth, tileDepth } = this.projection.config;
    // Contact AO (ellipse under feet) — слабый, чтобы ноги не «висели» под лампой.
    const contactShadow = new Graphics();
    contactShadow.roundPixels = true;
    const shadowWidth = CHARACTER_VISUAL_CONFIG.contactShadowWidthTiles * tileWidth;
    const shadowHeight = CHARACTER_VISUAL_CONFIG.contactShadowDepthTiles * tileDepth;
    contactShadow.ellipse(0, 0, shadowWidth / 2, shadowHeight / 2);
    contactShadow.fill({ color: 0x000000, alpha: CHARACTER_VISUAL_CONFIG.contactShadowAlpha });
    this.world?.addChild(contactShadow);

    const sprite = new Sprite();
    sprite.roundPixels = true;
    this.world?.addChild(sprite);

    const shadowSprites: Sprite[] = [];
    for (let index = 0; index < CHARACTER_VISUAL_CONFIG.maxShadowSprites; index += 1) {
      const shadow = new Sprite();
      shadow.roundPixels = true;
      shadow.visible = false;
      shadow.tint = 0x000000; // силуэт: та же текстура кадра, но чёрная
      this.world?.addChild(shadow);
      shadowSprites.push(shadow);
    }

    return {
      sprite,
      contactShadow,
      shadowSprites,
      animator: this.createAnimator(),
      velocity: { x: 0, y: 0 },
      last: position,
      lastUpdateAtMs: 0,
      own,
      lightFilter: null,
      charUniforms: null,
    };
  }

  private createAnimator(): CharacterAnimator {
    return new CharacterAnimator(
      this.sheet ?? EMPTY_SHEET,
      characterAnimatorConfig(CHARACTER_VISUAL_CONFIG, CLIENT_MOVEMENT_CONFIG.speedCellsPerSecond),
    );
  }

  /**
   * Фактическая скорость перемещения: реальная дельта позиции после prediction,
   * reconcile и коллизий, делённая на dt. Входные клавиши сюда не попадают,
   * поэтому при упирании в стену animator получает нулевую скорость и входит в idle.
   */
  private updateEntryVelocity(entry: PlayerSprite, position: WorldPoint, dtMs: number): void {
    if (dtMs <= 0) return;
    const dtSeconds = dtMs / 1000;
    const instantX = (position.x - entry.last.x) / dtSeconds;
    const instantY = (position.y - entry.last.y) / dtSeconds;
    const alpha = 1 - Math.exp(-dtMs / PLAYER_VELOCITY_SMOOTHING_MS);
    entry.velocity.x += (instantX - entry.velocity.x) * alpha;
    entry.velocity.y += (instantY - entry.velocity.y) * alpha;
  }

  removePlayer(participantId: string): void {
    const entry = this.players.get(participantId);
    if (entry === undefined) return;
    entry.sprite.filters = null;
    entry.lightFilter = null;
    entry.charUniforms = null;
    for (const shadow of entry.shadowSprites) shadow.destroy();
    entry.contactShadow.destroy();
    entry.sprite.destroy();
    this.players.delete(participantId);
  }

  clearPlayers(): void {
    for (const entry of this.players.values()) {
      entry.sprite.filters = null;
      entry.lightFilter = null;
      entry.charUniforms = null;
      for (const shadow of entry.shadowSprites) shadow.destroy();
      entry.contactShadow.destroy();
      entry.sprite.destroy();
    }
    this.players.clear();
  }

  centerOn(position: WorldPoint, viewport: { width: number; height: number }): void {
    if (this.world === null) return;
    const screen = this.projection.worldToScreen(position);
    this.world.position.set(viewport.width / 2 - screen.x, viewport.height / 2 - screen.y);
  }

  render(): void {
    if (this.app === null || this.world === null) return;
    const now = performance.now();
    const dt = this.lastRenderAt === 0 ? 0 : Math.min((now - this.lastRenderAt) / 1000, 0.1);
    this.lastRenderAt = now;
    this.elapsedSec += dt;

    if (this.sheet !== null) {
      for (const entry of this.players.values()) {
        const frame = entry.animator.update(dt * 1000, entry.velocity);
        this.applyAnimationFrame(entry, frame);
        this.updatePlayerShadows(entry);
      }
    }

    this.updateSceneLightsUniforms();
    this.updateRoomLightBounds();
    // Прозрачность южных стен: шаг по реальному dt кадра (не по частоте WS).
    this.updateOcclusion(dt * 1000);
    this.app.renderer.render(this.app.stage);
  }

  destroy(): void {
    if (this.onKeyDown !== null) {
      window.removeEventListener('keydown', this.onKeyDown);
      this.onKeyDown = null;
    }
    this.clearPlayers();
    this.clearOcclusionLayer();
    this.backgroundSprite?.destroy();
    this.backgroundSprite = null;
    this.ownPlayerPosition = null;
    this.lightMarkersContainer?.destroy({ children: true });
    this.lightMarkersContainer = null;
    this.lightMarkerNodes.length = 0;
    this.roomLightFilter?.destroy();
    this.roomLightFilter = null;
    this.roomUniforms = null;
    this.roomSprite = null;
    this.sceneLightUniforms = null;
    this.clips.clear();
    this.sheet = null;
    this.shadowModel = { rooms: [], lights: [] };
    this.charNormalSource = null;
    this.charAoSource = null;
    this.lastRenderAt = 0;
    this.elapsedSec = 0;
    this.app?.destroy(true, { children: true, texture: true });
    this.app = null;
    this.world = null;
  }

  /** Составной sort key: worldY (foot point) + worldX tie-breaker. */
  private sortKey(position: WorldPoint): number {
    return depthKey(position) + depthTieBreak(position) * 1e-4;
  }

  private hasCharacterLighting(): boolean {
    return this.charNormalSource !== null && this.charAoSource !== null;
  }

  /** Применяет кадр анимации: текстура, якорь ног и uniform шейдера. */
  private applyAnimationFrame(entry: PlayerSprite, frame: CharacterAnimationFrame): void {
    const clip = this.clips.get(frame.clipKey);
    if (clip === undefined) return;
    const texture = clip.textures[frame.frameIndex];
    if (texture === undefined) return;
    entry.sprite.texture = texture;
    entry.sprite.anchor.set(frame.anchor.x, frame.anchor.y);
    this.syncPlayerFrameUV(entry, texture);
    this.syncPlayerAnchorUniform(entry, frame.anchor.y);
    // Тени силуэта используют ту же текстуру кадра и ту же точку ног.
    for (const shadow of entry.shadowSprites) {
      shadow.texture = texture;
      shadow.anchor.set(frame.anchor.x, frame.anchor.y);
    }
  }

  /** Тени силуэта от ламп комнаты игрока (без тяжёлых фильтров). */
  private updatePlayerShadows(entry: PlayerSprite): void {
    const casts = computeShadowCasts({
      player: entry.last,
      lights: this.shadowModel.lights,
      rooms: this.shadowModel.rooms,
      config: CHARACTER_VISUAL_CONFIG,
    });
    for (let index = 0; index < entry.shadowSprites.length; index += 1) {
      const sprite = entry.shadowSprites[index];
      const cast = casts[index];
      if (sprite === undefined) continue;
      if (cast === undefined) {
        sprite.visible = false;
        continue;
      }
      sprite.visible = true;
      sprite.alpha = cast.alpha;
      sprite.skew.x = cast.skewXRadians;
      sprite.scale.set(1, cast.scaleY);
      const screen = this.projection.worldToScreen({
        x: entry.last.x + cast.offsetX,
        y: entry.last.y + cast.offsetY,
      });
      sprite.position.set(...this.toPositionArgs(screen));
      sprite.zIndex = entry.sprite.zIndex - 0.5 - index * 0.01;
    }
  }

  /** Создаёт общий UniformGroup сценических источников света и контейнер маркеров. */
  private initSceneLighting(): void {
    const { tileWidth, tileDepth, elevationStep } = this.projection.config;
    this.sceneLightUniforms = new UniformGroup({
      uProjScale: {
        value: new Float32Array([tileWidth, tileDepth, elevationStep]),
        type: 'vec3<f32>',
      },
      uAmbientColor: {
        value: new Float32Array(this.ambientColor),
        type: 'vec3<f32>',
      },
      uLightCount: { value: 0, type: 'f32' },
      uLightPosRad: {
        value: new Float32Array(MAX_LIGHTS * 4),
        type: 'vec4<f32>',
        size: MAX_LIGHTS,
      },
      uLightColorInt: {
        value: new Float32Array(MAX_LIGHTS * 4),
        type: 'vec4<f32>',
        size: MAX_LIGHTS,
      },
    });

    if (this.world !== null) {
      const container = new Container();
      container.zIndex = 5000;
      container.visible = this.showLightMarkers && this.lightEnabled;
      this.world.addChild(container);
      this.lightMarkersContainer = container;
    }
  }

  /** Проецирует мировые лампы в экранные координаты и обновляет общий UniformGroup. */
  private updateSceneLightsUniforms(): void {
    if (this.world === null || this.sceneLightUniforms === null) return;
    const { tileWidth, tileDepth, elevationStep } = this.projection.config;
    const sx = this.world.scale.x;
    const sy = this.world.scale.y;

    const proj = this.sceneLightUniforms.uniforms.uProjScale as Float32Array;
    proj[0] = tileWidth * sx;
    proj[1] = tileDepth * sy;
    proj[2] = elevationStep * sy;

    const amb = this.sceneLightUniforms.uniforms.uAmbientColor as Float32Array;
    const ambMul = this.blackoutMode ? 0.35 : 1.0;
    amb[0] = this.ambientColor[0] * ambMul;
    amb[1] = this.ambientColor[1] * ambMul;
    amb[2] = this.ambientColor[2] * ambMul;

    const posRad = this.sceneLightUniforms.uniforms.uLightPosRad as Float32Array;
    const colInt = this.sceneLightUniforms.uniforms.uLightColorInt as Float32Array;

    let count = 0;
    for (let i = 0; i < this.lights.length && count < MAX_LIGHTS; i += 1) {
      const light = this.lights[i];
      if (light === undefined) continue;
      const intensity = this.computeLightIntensity(light, this.elapsedSec);

      const marker = this.lightMarkerNodes[i];
      if (marker !== undefined) {
        marker.visible = intensity > 0.001;
        marker.alpha = Math.min(1, 0.35 + 0.65 * (intensity / Math.max(0.001, light.intensity)));
      }

      if (intensity <= 0.0001 || light.radius <= 0.0001) continue;

      const floorScreen = this.projection.worldToScreen({ x: light.x, y: light.y });
      const o = count * 4;
      posRad[o] = this.world.position.x + floorScreen.x * sx;
      posRad[o + 1] = this.world.position.y + floorScreen.y * sy;
      posRad[o + 2] = light.z * elevationStep * sy;
      posRad[o + 3] = light.radius;

      colInt[o] = light.color[0];
      colInt[o + 1] = light.color[1];
      colInt[o + 2] = light.color[2];
      colInt[o + 3] = intensity;
      count += 1;
    }

    this.sceneLightUniforms.uniforms.uLightCount = count;
    this.sceneLightUniforms.update();
  }

  private computeLightIntensity(light: SceneLight, timeSec: number): number {
    if (!light.enabled) return 0;
    if (this.blackoutMode && light.id === 'ceiling-main') return 0;

    let intensity = light.intensity;
    if (light.flicker !== undefined && light.flicker.amount > 0) {
      const seed = light.flicker.seed ?? 0;
      const t = timeSec * light.flicker.speed + seed;
      const wave = 0.5 + 0.3 * Math.sin(t * 2.1) + 0.2 * Math.sin(t * 7.3 + 1.7) * Math.cos(t * 13.1);
      intensity *= 1 - light.flicker.amount * (1 - wave);
    }
    return Math.max(0, intensity);
  }

  /** Рисует отладочные маркеры ламп в мировых координатах (с проекцией высоты на пол). */
  private rebuildLightMarkers(): void {
    const container = this.lightMarkersContainer;
    if (container === null) return;
    for (const node of this.lightMarkerNodes) node.destroy();
    this.lightMarkerNodes.length = 0;

    const { elevationStep } = this.projection.config;
    for (const light of this.lights) {
      const floor = this.projection.worldToScreen({ x: light.x, y: light.y });
      const heightPx = light.z * elevationStep;
      const hex = this.rgbToHex(light.color);

      const g = new Graphics();
      g.eventMode = 'none';
      // Вертикальная «ножка» от лампы до её точки на полу
      g.moveTo(0, 0).lineTo(0, -heightPx).stroke({ color: hex, width: 1, alpha: 0.35 });
      g.circle(0, 0, 2.5).fill({ color: hex, alpha: 0.45 });
      // Сама точка источника на высоте z
      g.circle(0, -heightPx, 9).fill({ color: hex, alpha: 0.22 });
      g.circle(0, -heightPx, 3.5).fill({ color: hex, alpha: 0.95 });
      g.position.set(floor.x, floor.y);

      container.addChild(g);
      this.lightMarkerNodes.push(g);
    }
  }

  private setupLightingDebugHotkeys(): void {
    if (this.onKeyDown !== null) return;
    const onKeyDown = (e: KeyboardEvent): void => {
      if (e.key === 'l' || e.key === 'L' || e.key === 'д' || e.key === 'Д') {
        this.lightEnabled = !this.lightEnabled;
        this.applyLightFiltersVisibility();
        return;
      }
      if (e.key === 'm' || e.key === 'M' || e.key === 'ь' || e.key === 'Ь') {
        this.showLightMarkers = !this.showLightMarkers;
        if (this.lightMarkersContainer !== null) {
          this.lightMarkersContainer.visible = this.showLightMarkers && this.lightEnabled;
        }
        return;
      }
      if (e.key === 'b' || e.key === 'B' || e.key === 'и' || e.key === 'И') {
        this.blackoutMode = !this.blackoutMode;
        console.warn('[scene-light] аварийный режим (blackout):', this.blackoutMode);
      }
    };
    window.addEventListener('keydown', onKeyDown);
    this.onKeyDown = onKeyDown;
    console.warn('[scene-light] клавиши: L = вкл/выкл свет | M = маркеры ламп | B = аварийный режим');
  }

  private applyLightFiltersVisibility(): void {
    if (this.lightMarkersContainer !== null) {
      this.lightMarkersContainer.visible = this.showLightMarkers && this.lightEnabled;
    }
    for (const entry of this.players.values()) {
      entry.sprite.filters = this.lightEnabled && entry.lightFilter !== null ? [entry.lightFilter] : null;
    }
    if (this.roomSprite !== null) {
      this.roomSprite.filters = this.lightEnabled && this.roomLightFilter !== null ? [this.roomLightFilter] : null;
    }
  }

  /**
   * Загрузка спрайт-листа персонажа: PNG-атлас + манифест `hero-sheet.json`
   * (сетка кадров, 4 или 8 направлений, клипы idle/walk и якоря ног).
   */
  private async loadCharacter(): Promise<void> {
    this.clips.clear();
    this.sheet = null;
    this.charNormalSource = null;
    this.charAoSource = null;
    const dbg = (value: unknown): void => {
      (window as unknown as Record<string, unknown>).__charDebug = value;
    };

    try {
      const response = await fetch(HERO_SHEET_MANIFEST_URL);
      if (!response.ok) throw new Error(`hero-sheet.json: HTTP ${response.status}`);
      const sheet = parseHeroSheetManifest(await response.json());
      const texture = (await Assets.load(HERO_SHEET_IMAGE_URL)) as Texture;
      texture.source.scaleMode = 'nearest'; // pixel-art без размытия
      texture.source.update();

      const columns = sheet.columns ?? 1;
      for (const [key, clip] of Object.entries(sheet.animations)) {
        const textures: Texture[] = [];
        for (let index = 0; index < clip.frames; index += 1) {
          const column = index % columns;
          const row = clip.row + Math.floor(index / columns);
          textures.push(
            new Texture({
              source: texture.source,
              frame: new Rectangle(
                column * sheet.frameWidth,
                row * sheet.frameHeight,
                sheet.frameWidth,
                sheet.frameHeight,
              ),
            }),
          );
        }
        this.clips.set(key, {
          key,
          textures,
          anchors: clip.frameAnchors,
          fps: clip.fps,
          loop: clip.loop,
        });
      }
      this.sheet = sheet;

      if (USE_DYNAMIC_LIGHT) {
        await this.tryLoadCharacterLightSheets(sheet);
      }

      for (const entry of this.players.values()) {
        entry.animator = this.createAnimator();
        this.ensurePlayerLightFilter(entry);
        entry.sprite.filters = this.lightEnabled && entry.lightFilter !== null ? [entry.lightFilter] : null;
      }

      console.warn(
        '[char] sheet ok:',
        HERO_SHEET_IMAGE_URL,
        texture.width,
        'x',
        texture.height,
        'clips:',
        this.clips.size,
        'lit:',
        this.hasCharacterLighting(),
      );
      dbg({
        ok: true,
        clips: this.clips.size,
        frameWidth: sheet.frameWidth,
        frameHeight: sheet.frameHeight,
        charLight: this.hasCharacterLighting(),
        roomLight: this.roomLightFilter !== null,
      });
    } catch (error) {
      console.warn('[char] fallback to rectangle:', error);
      dbg({ ok: false, error: String(error) });
      this.sheet = null;
      this.clips.clear();
    }
  }

  /**
   * Атласы normal + AO для персонажа. Они должны совпадать по сетке с текущим
   * спрайт-листом: иначе UV-карты попадали бы в чужие кадры, и динамический свет
   * персонажа отключается с явным предупреждением.
   */
  private async tryLoadCharacterLightSheets(sheet: HeroSheetManifest): Promise<void> {
    const normalUrl = DEFAULT_HERO_NORMAL_IMAGE;
    const aoUrl = DEFAULT_HERO_AO_IMAGE;

    try {
      const [normalTex, aoTex] = (await Promise.all([Assets.load(normalUrl), Assets.load(aoUrl)])) as [
        Texture,
        Texture,
      ];

      for (const tex of [normalTex, aoTex]) {
        tex.source.scaleMode = 'nearest';
        tex.source.update();
      }

      // Атласы normal/AO должны совпадать по сетке со спрайт-листом, иначе
      // UV-карты попадали бы в чужие кадры и свет «плыл» бы по спрайту.
      const expectedWidth = sheet.columns === undefined ? null : sheet.columns * sheet.frameWidth;
      const expectedHeight = sheet.rows === undefined ? null : sheet.rows * sheet.frameHeight;
      const matchesGrid =
        expectedWidth !== null &&
        expectedHeight !== null &&
        normalTex.width === expectedWidth &&
        normalTex.height === expectedHeight &&
        aoTex.width === expectedWidth &&
        aoTex.height === expectedHeight;
      if (!matchesGrid) {
        this.charNormalSource = null;
        this.charAoSource = null;
        console.warn(
          '[char-light] атласы normal/ao не соответствуют сетке спрайт-листа — персонаж без динамического света:',
          `${normalTex.width}x${normalTex.height}`,
          'ожидалось',
          `${String(expectedWidth)}x${String(expectedHeight)}`,
        );
        return;
      }

      this.charNormalSource = normalTex.source;
      this.charAoSource = aoTex.source;
      console.warn('[char-light] атласы Normal + AO загружены:', normalUrl, aoUrl);
    } catch (error) {
      console.warn('[char-light] атласы normal/ao не найдены, персонаж без динамического света:', error);
      this.charNormalSource = null;
      this.charAoSource = null;
    }
  }

  /** Создаёт персональный фильтр для игрока, подключённый к общим лампам сцены. */
  private ensurePlayerLightFilter(entry: PlayerSprite): void {
    if (entry.lightFilter !== null || !this.hasCharacterLighting() || this.sceneLightUniforms === null) {
      return;
    }

    const filter = Filter.from({
      gl: {
        vertex: CHAR_LIGHT_VERT,
        fragment: CHAR_LIGHT_FRAG,
      },
      resources: {
        uNormalMap: this.charNormalSource!,
        uAoMap: this.charAoSource!,
        sceneLights: this.sceneLightUniforms,
        charUniforms: {
          uFrameUV: { value: new Float32Array([0, 0, 1, 1]), type: 'vec4<f32>' },
          uAnchorY: { value: this.sheet?.originAnchor.y ?? 0.5, type: 'f32' },
          uLightGain: { value: 1.35, type: 'f32' },
          uAoStrength: { value: 1.5, type: 'f32' },
          uSpecStrength: { value: 0.24, type: 'f32' },
        },
      },
      padding: 0,
      clipToViewport: false,
    });

    entry.lightFilter = filter;
    entry.charUniforms = filter.resources.charUniforms as UniformGroup;
  }

  /** Точка контакта ног текущего кадра в uniform шейдера. */
  private syncPlayerAnchorUniform(entry: PlayerSprite, anchorY: number): void {
    const uniforms = entry.charUniforms;
    if (uniforms === null || uniforms.uniforms.uAnchorY === anchorY) return;
    uniforms.uniforms.uAnchorY = anchorY;
    uniforms.update();
  }

  /** Синхронизирует UV-прямоугольник текущего кадра анимации для карт Normal и AO. */
  private syncPlayerFrameUV(entry: PlayerSprite, tex: Texture): void {
    const uniforms = entry.charUniforms;
    if (uniforms === null) return;
    const srcW = tex.source.width;
    const srcH = tex.source.height;
    if (srcW <= 0 || srcH <= 0) return;

    const f = tex.frame;
    const uv = uniforms.uniforms.uFrameUV as Float32Array;
    const u0 = f.x / srcW;
    const v0 = f.y / srcH;
    const uW = f.width / srcW;
    const vH = f.height / srcH;
    if (uv[0] === u0 && uv[1] === v0 && uv[2] === uW && uv[3] === vH) return;

    uv[0] = u0;
    uv[1] = v0;
    uv[2] = uW;
    uv[3] = vH;
    uniforms.update();
  }

  /** Подключает Albedo + Normal + Data(AO, Height Z) к спрайту комнаты. */
  private async tryAttachRoomLighting(room: Sprite): Promise<void> {
    if (this.sceneLightUniforms === null) return;
    try {
      const [albedoTex, normalTex, dataTex] = (await Promise.all([
        Assets.load(ROOM_LIGHT_FILES.albedo),
        Assets.load(ROOM_LIGHT_FILES.normal),
        Assets.load(ROOM_LIGHT_FILES.data),
      ])) as [Texture, Texture, Texture];

      for (const tex of [albedoTex, normalTex, dataTex]) {
        tex.source.scaleMode = 'nearest';
        tex.source.update();
      }
      room.texture = albedoTex;

      const { elevationStep } = this.projection.config;

      this.roomLightFilter = Filter.from({
        gl: {
          vertex: ROOM_LIGHT_VERT,
          fragment: ROOM_LIGHT_FRAG,
        },
        resources: {
          uNormalMap: normalTex.source,
          uDataMap: dataTex.source,
          sceneLights: this.sceneLightUniforms,
          roomUniforms: {
            uRoomBounds: {
              value: new Float32Array([0, 0, albedoTex.width, albedoTex.height]),
              type: 'vec4<f32>',
            },
            uMaxHeightPx: { value: ROOM_MAX_HEIGHT_TILES * elevationStep, type: 'f32' },
            uMirrorX: { value: room.scale.x < 0 ? 1.0 : 0.0, type: 'f32' },
            uLightGain: { value: 1.0, type: 'f32' },
            uAoStrength: { value: 1.4, type: 'f32' },
            uSpecStrength: { value: 0.15, type: 'f32' },
          },
        },
        padding: 0,
        clipToViewport: true,
      });
      this.roomUniforms = this.roomLightFilter.resources.roomUniforms as UniformGroup;
      room.filters = this.lightEnabled ? [this.roomLightFilter] : null;
      console.warn('[room-light] динамическое освещение комнаты активно');
    } catch (error) {
      console.warn('[room-light] карты комнаты не найдены, оставлен запечённый фон:', error);
      this.roomLightFilter?.destroy();
      this.roomLightFilter = null;
      this.roomUniforms = null;
    }
  }

  /** Обновляет экранные границы и масштаб высоты комнаты в шейдере при движении камеры. */
  private updateRoomLightBounds(): void {
    if (this.world === null || this.roomSprite === null || this.roomUniforms === null) return;
    const sx = this.world.scale.x;
    const sy = this.world.scale.y;
    const w = this.roomSprite.texture.width * Math.abs(this.roomSprite.scale.x) * sx;
    const h = this.roomSprite.texture.height * Math.abs(this.roomSprite.scale.y) * sy;
    if (w <= 0 || h <= 0) return;

    const bounds = this.roomUniforms.uniforms.uRoomBounds as Float32Array;
    bounds[0] = this.world.position.x + this.roomSprite.position.x * sx - w * 0.5;
    bounds[1] = this.world.position.y + this.roomSprite.position.y * sy - h * 0.5;
    bounds[2] = w;
    bounds[3] = h;
    this.roomUniforms.uniforms.uMaxHeightPx = ROOM_MAX_HEIGHT_TILES * this.projection.config.elevationStep * sy;
    this.roomUniforms.update();
  }

  /**
   * Применение визуальных данных этажа: калибровка проекции, фон-текстура и
   * слой южных стен поверх игроков.
   *
   * Текстуры остаются в кэше PixiJS `Assets`: повторное применение не плодит
   * копии, а уничтожение сцены освобождает их вместе с renderer'ом.
   */
  private async applyFloorVisuals(): Promise<void> {
    const world = this.world;
    const visuals = this.floorVisuals;
    if (world === null || visuals === null) return;

    // 1. Калибровка проекции под рендер Blender (пиксель-в-пиксель).
    this.projection = new GridProjection({
      tileWidth: visuals.projection.tileWidth,
      tileDepth: visuals.projection.tileDepth,
      originX: visuals.projection.originX,
      originY: visuals.projection.originY,
      elevationStep: visuals.projection.elevationStep,
    });

    // 2. Baked-комната P03 не рисуется, когда есть этаж из контента.
    this.roomSprite?.destroy();
    this.roomSprite = null;

    // 3. Фон этажа — нижний слой сцены, nearest-фильтрация (pixel-art).
    this.backgroundSprite?.destroy();
    this.backgroundSprite = null;
    if (visuals.albedoUrl !== null) {
      const texture = (await Assets.load(visuals.albedoUrl)) as Texture;
      texture.source.scaleMode = 'nearest';
      texture.source.update();
      const sprite = new Sprite(texture);
      sprite.anchor.set(0);
      sprite.position.set(0, 0);
      sprite.zIndex = -100000;
      world.addChild(sprite);
      this.backgroundSprite = sprite;
    }

    // 4. Слой южных стен — в общем контейнере с игроками для правильной Y-сортировки.
    this.clearOcclusionLayer();
    if (visuals.occlusionWalls.length > 0 && this.world !== null) {
      const layer = new Container();
      // Не задаём layer.zIndex — стены и игроки будут в одном контейнере с sortableChildren = true
      // zIndex будет вычисляться динамически на каждом кадре через computeWallSortY
      this.world.addChild(layer);
      this.occlusionLayer = layer;
      for (const wall of visuals.occlusionWalls) {
        const texture = (await Assets.load(wall.texture)) as Texture;
        texture.source.scaleMode = 'nearest';
        texture.source.update();
        const sprite = new Sprite(texture);
        sprite.anchor.set(0);
        // Поддержка обрезанных PNG: используем offsetX/offsetY и width/height из конфига стены
        const offsetX = wall.offsetX ?? 0;
        const offsetY = wall.offsetY ?? 0;
        sprite.position.set(offsetX, offsetY);
        if (wall.width !== undefined) sprite.width = wall.width;
        if (wall.height !== undefined) sprite.height = wall.height;
        sprite.alpha = 1;
        layer.addChild(sprite);
        this.occlusionSprites.set(wall.roomId, { sprite, wall, alpha: 1 });
      }
    }
  }

  /** Снос слоя южных стен (при смене этажа или уничтожении сцены). */
  private clearOcclusionLayer(): void {
    for (const entry of this.occlusionSprites.values()) entry.sprite.destroy();
    this.occlusionSprites.clear();
    this.occlusionLayer?.destroy({ children: true });
    this.occlusionLayer = null;
  }

  /**
   * Плавная прозрачность южных стен: решает ТОЛЬКО позиция локального игрока.
   * Удалённые игроки на прозрачность не влияют.
   * Также обновляет zIndex стен для корректной Y-сортировки с игроками.
   */
  private updateOcclusion(dtMs: number): void {
    if (this.occlusionSprites.size === 0) return;
    const own = this.ownPlayerPosition;
    const walls = [...this.occlusionSprites.values()].map((entry) => entry.wall);
    const occluded = own === null ? new Set<string>() : new Set(resolveOccludedRoomIds(own.x, own.y, walls));
    const referenceX = own?.x ?? 0;
    for (const entry of this.occlusionSprites.values()) {
      const target = occluded.has(entry.wall.roomId) ? entry.wall.fadeAlpha : 1;
      entry.alpha = stepOcclusionAlpha(entry.alpha, target, dtMs, OCCLUSION_FADE_MS, entry.wall.fadeAlpha);
      entry.sprite.alpha = entry.alpha;
      // Динамический zIndex для Y-сортировки: стена под игроком, если игрок по X над стеной
      const sortY = computeWallSortY(entry.wall.triggerRects, referenceX);
      entry.sprite.zIndex = Math.round(sortY * 100) + 1;
    }
  }

  private async drawBakedRoom(): Promise<void> {
    const world = this.world;
    if (world === null) return;
    const texture = (await Assets.load(OBLIQUE_ROOM.image)) as Texture;
    texture.source.scaleMode = 'nearest'; // pixel-art без размытия
    texture.source.update();
    const room = new Sprite(texture);
    room.anchor.set(0.5); // центр картинки = точка позиционирования
    room.scale.x = -1; // зеркало под screenX = +x·tileWidth
    const center = this.projection.worldToScreen({
      x: OBLIQUE_ROOM.anchor.cx,
      y: OBLIQUE_ROOM.anchor.cy,
    });
    room.position.set(center.x, center.y);
    room.zIndex = -1000; // подложка ниже игроков (sortableChildren уже включён)
    world.addChild(room);

    this.roomSprite = room;
    if (USE_DYNAMIC_LIGHT) {
      await this.tryAttachRoomLighting(room);
    }
  }

  private doorColor(portalState: SceneObject['portalState']): number {
    if (portalState === 'open') return DOOR_OPEN_COLOR;
    if (portalState === 'locked') return DOOR_LOCKED_COLOR;
    return DOOR_CLOSED_COLOR;
  }

  private rgbToHex(rgb: readonly [number, number, number]): number {
    const r = Math.round(Math.max(0, Math.min(1, rgb[0])) * 255);
    const g = Math.round(Math.max(0, Math.min(1, rgb[1])) * 255);
    const b = Math.round(Math.max(0, Math.min(1, rgb[2])) * 255);
    return (r << 16) | (g << 8) | b;
  }

  private toPositionArgs(point: { x: number; y: number }): [number, number] {
    return [point.x, point.y];
  }
}
