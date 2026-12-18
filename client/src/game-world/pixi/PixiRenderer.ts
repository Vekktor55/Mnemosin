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
import {
  Application,
  Assets,
  Container,
  Filter,
  Graphics,
  Rectangle,
  RenderTexture,
  Sprite,
  Texture,
  UniformGroup,
} from 'pixi.js';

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
import {
  buildRoomLightIndex,
  computeCharacterLightResponse,
  effectiveLightIntensity,
  isLightVisibleInViewport,
  partitionSceneLights,
  roomCellKey,
  screenRectToLocal,
  tintWithLight,
  type RoomLightIndex,
} from '../lighting/scene-lighting.js';
import { CLIENT_MOVEMENT_CONFIG } from '../movement/movement-config.js';
import type { FloorOcclusionWall, SceneObject } from '@mnemosin/contracts';

const DOOR_OPEN_COLOR = 0x3f9b5a;
const DOOR_CLOSED_COLOR = 0x9b5a3f;
const DOOR_LOCKED_COLOR = 0x7a3f9b;
const PLAYER_OWN_COLOR = 0x7fd07f;
const PLAYER_REMOTE_COLOR = 0xd07f7f;
const PLAYER_REMOTE_TINT = 0xff9d9d;
/** Базовый tint спрайт-листа: «свой» персонаж не перекрашивается. */
const PLAYER_OWN_TINT = 0xffffff;
const PLAYER_SIZE = 0.5; // доля tileWidth (fallback-прямоугольник)
const PLAYER_BODY_HEIGHT_FRACTION = 0.8; // доля tileDepth (fallback-прямоугольник)
/** Сглаживание скорости персонажа для анимации (мс): гасит «ступеньки» шага симуляции. */
const PLAYER_VELOCITY_SMOOTHING_MS = 50;
/** Максимальный интервал между обновлениями игрока (мс) — защита от скачка после паузы. */
const MAX_PLAYER_UPDATE_DT_MS = 250;
/** Высота потолочного источника света над полом (в мировых тайлах). */
const CEILING_LIGHT_HEIGHT_TILES = 1.85;
/** Высота настенного (аварийного) источника света над полом (в мировых тайлах). */
const WALL_LIGHT_HEIGHT_TILES = 1.35;

// Динамическое освещение сцены (комната + персонажи)
const USE_DYNAMIC_LIGHT = true;
/** Отладочные маркеры ламп по умолчанию скрыты (клавиша M включает их). */
const SHOW_LIGHT_MARKERS = false;
/** Предел одновременных источников света в шейдере (1-й этаж: 18 ламп). */
const MAX_LIGHTS = 24;
/** Высота стен 1-го этажа, м (карта данных: G = Height Z / 2.40). */
const FLOOR_1_WALL_HEIGHT_TILES = 2.4;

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
  readonly flicker?:
    | {
        readonly speed: number;
        readonly amount: number; // 0..1 — глубина просадки яркости
        readonly seed?: number | undefined;
      }
    | undefined;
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
  uniform sampler2D uAlbedoMap;

  // Параметры комнаты
  uniform vec4 uRoomBounds;   // (left, top, width, height) комнаты на экране
  uniform float uMaxHeightPx; // ROOM_MAX_HEIGHT_TILES * elevationStep * worldScaleY
  uniform float uMirrorX;     // 1.0 при room.scale.x = -1
  uniform float uLightGain;
  uniform float uAoStrength;
  uniform float uSpecStrength;
  uniform float uOverlayMode; // 0.0 = полный проход / запекание статики, 1.0 = динамика поверх кэша статики

  // Общие источники света сцены
  uniform vec3 uProjScale;    // (tileWidth, tileDepth, elevationStep) * worldScale
  uniform vec3 uAmbientColor;
  uniform float uLightCount;
  uniform vec4 uLightPosRad[MAX_LIGHTS];   // (screenX, floorScreenY, heightZPx, radiusTiles)
  uniform vec4 uLightColorInt[MAX_LIGHTS]; // (r, g, b, intensity)

  void main(void) {
    vec4 inputSample = texture(uTexture, vTextureCoord);
    if (inputSample.a <= 0.001) {
      finalColor = vec4(0.0);
      return;
    }

    vec2 localUV = clamp((vScreenPos - uRoomBounds.xy) / uRoomBounds.zw, 0.0, 1.0);
    vec2 mapUV = vec2(mix(localUV.x, 1.0 - localUV.x, uMirrorX), localUV.y);

    vec3 albedo;
    vec3 baseLight;
    if (uOverlayMode >= 0.5) {
      vec4 rawAlbedo = texture(uAlbedoMap, mapUV);
      albedo = rawAlbedo.a > 0.001 ? rawAlbedo.rgb / rawAlbedo.a : vec3(0.0);
      vec3 staticCompressed = inputSample.rgb / inputSample.a;
      // Точная обратная функция к мягкой компрессии пересветов, чтобы сложение
      // динамического света с кэшем статики совпадало с полным проходом 1:1.
      baseLight = mix(
        staticCompressed,
        (0.4475 * staticCompressed) / max(vec3(1.0) - 0.65 * staticCompressed, vec3(0.001)),
        step(vec3(0.85), staticCompressed)
      );
    } else {
      albedo = inputSample.rgb / inputSample.a;
      baseLight = vec3(0.0);
    }

    vec3 rawN = texture(uNormalMap, mapUV).rgb * 2.0 - 1.0;
    // Знак X зависит от зеркальности спрайта: uMirrorX = 0 — карта не зеркалится.
    float nx = mix(rawN.x, -rawN.x, uMirrorX);
    vec3 nVec = vec3(nx, rawN.y, rawN.z);
    vec3 N = length(nVec) > 0.0001 ? normalize(nVec) : vec3(0.0, 0.0, 1.0);

    vec2 data = texture(uDataMap, mapUV).rg;
    float aoFactor = pow(clamp(data.r, 0.0, 1.0), uAoStrength);

    float pixelZ = data.g * uMaxHeightPx;
    float pixelFloorY = vScreenPos.y + pixelZ;
    vec3 V = normalize(vec3(0.0, 0.78, 0.62));

    vec3 direct = vec3(0.0);
    // Обратный масштаб считается один раз, а не на каждую лампу.
    vec3 invProjScale = 1.0 / uProjScale;
    for (int i = 0; i < MAX_LIGHTS; i++) {
      if (float(i) >= uLightCount) break;

      vec4 posRad = uLightPosRad[i];
      vec4 colInt = uLightColorInt[i];
      if (colInt.a <= 0.0001 || posRad.w <= 0.0001) continue;

      vec3 toLightWorld = vec3(
        (posRad.x - vScreenPos.x) * invProjScale.x,
        (posRad.y - pixelFloorY) * invProjScale.y,
        (posRad.z - pixelZ) * invProjScale.z
      );

      // Ранний выход по квадрату расстояния: без sqrt и деления.
      float distSq = dot(toLightWorld, toLightWorld);
      float radSq = posRad.w * posRad.w;
      if (distSq >= radSq) continue;

      float dist = sqrt(distSq);
      vec3 L = dist > 0.0001 ? (toLightWorld / dist) : vec3(0.0, 0.0, 1.0);
      float atten = 1.0 - dist / posRad.w;
      atten = atten * atten;

      float diff = max(dot(N, L), 0.0);
      float spec = 0.0;
      // Блик считается только там, где есть диффузный свет.
      if (diff > 0.0001) {
        vec3 H = normalize(L + V);
        float ndh = max(dot(N, H), 0.0);
        // ndh^16 четырьмя умножениями вместо pow().
        float s2 = ndh * ndh;
        float s4 = s2 * s2;
        float s8 = s4 * s4;
        float s16 = s8 * s8;
        spec = s16 * uSpecStrength * smoothstep(0.0, 0.15, diff);
      }

      direct += colInt.rgb * (colInt.a * uLightGain * atten)
        * (albedo * diff + vec3(spec) * (0.25 + 0.75 * aoFactor));
    }

    vec3 lit = (uOverlayMode >= 0.5 ? baseLight : albedo * (uAmbientColor * aoFactor)) + direct;
    lit = lit / (vec3(1.0) + max(lit - vec3(0.85), vec3(0.0)) * 0.65);

    finalColor = vec4(lit * inputSample.a, inputSample.a);
  }
`;

interface PlayerSprite {
  readonly sprite: Sprite;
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
  lightCacheValid: boolean;
  lastLightX: number;
  lastLightY: number;
  lastLightOwn: boolean;
  lastLightRoomId: string | undefined;
  lastLightTint: number;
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
  private readonly sceneObjectSprites = new Map<
    string,
    { readonly marker: Graphics; portalState: SceneObject['portalState']; radius: number }
  >();
  private readonly activeSceneObjectIds = new Set<string>();
  /** Клипы спрайт-листа персонажа (ключ → нарезка кадров). */
  private readonly clips = new Map<string, CharacterClipRuntime>();
  private sheet: HeroSheetManifest | null = null;
  /** Комнаты и лампы этажа — для динамических теней силуэта. */
  private shadowModel: FloorShadowModel = { rooms: [], lights: [] };
  private roomLightIndex: RoomLightIndex = buildRoomLightIndex([], []);
  private loadedFloorAssetUrls = new Set<string>();
  private lastRenderAt = 0;
  private elapsedSec = 0;

  // Визуальные данные этажа (Трек B): фон-текстура и прозрачные южные стены.
  private floorVisuals: FloorVisualsPayload | null = null;
  private backgroundSprite: Sprite | null = null;
  private readonly occlusionSprites = new Map<
    string,
    { readonly sprite: Sprite; readonly wall: FloorOcclusionWall; alpha: number }
  >();
  /** Кэшированный список стен для occlusion (без аллокаций на каждый кадр). */
  private occlusionWalls: FloorOcclusionWall[] = [];
  private readonly occludedRoomIds = new Set<string>();
  private lastOcclusionPlayerX = Number.NaN;
  private lastOcclusionPlayerY = Number.NaN;
  private occlusionSettled = false;
  /** Позиция ЛОКАЛЬНОГО игрока: только она делает стены прозрачными. */
  private ownPlayerPosition: WorldPoint | null = null;

  // Система освещения сцены (мировые координаты)
  private lightEnabled = USE_DYNAMIC_LIGHT;
  private showLightMarkers = SHOW_LIGHT_MARKERS;
  private blackoutMode = false;
  private ambientColor: [number, number, number] = [0.12, 0.14, 0.2];
  private lights: SceneLight[] = createDefaultRoomLights();
  private staticLights: SceneLight[] = [];
  private dynamicLights: SceneLight[] = [];
  private sceneLightUniforms: UniformGroup | null = null;
  /** Отдельный UniformGroup для шейдера пола (запекание статики + динамические лампы). */
  private floorLightUniforms: UniformGroup | null = null;
  private lightMarkersContainer: Container | null = null;
  private readonly lightMarkerNodes: Graphics[] = [];
  private onKeyDown: ((e: KeyboardEvent) => void) | null = null;

  // Общие атласы Normal + AO для персонажей
  private charNormalSource: Texture['source'] | null = null;
  private charAoSource: Texture['source'] | null = null;

  // Фильтр комнаты и кэш статического освещения этажа
  private roomSprite: Sprite | null = null;
  private roomLightFilter: Filter | null = null;
  private roomUniforms: UniformGroup | null = null;
  private floorAlbedoTexture: Texture | null = null;
  private staticLitTexture: RenderTexture | null = null;
  private staticLightDirty = false;
  private dynamicLightsVisibleCount = 0;
  /** Область фильтра: видимая часть экрана в локальных координатах спрайта. */
  private readonly backgroundFilterArea = new Rectangle(0, 0, 1, 1);
  private readonly roomFilterArea = new Rectangle(0, 0, 1, 1);
  /** Область фильтра по всей текстуре (режим «без ограничения», клавиша F). */
  private readonly fullFilterArea = new Rectangle(0, 0, 1, 1);
  /**
   * Ограничение области фильтра видимой частью экрана.
   *
   * Переключается клавишей F: замеры показали, что выигрыш зависит от GPU
   * (в software-рендере ограничение области упирается в апскейл FBO), поэтому
   * режим можно сравнить на своей машине без пересборки.
   */
  private filterAreaEnabled = true;
  /** Счётчик кадров для периодического обновления диагностики. */
  private debugFrameCounter = 0;

  constructor(projection: GridProjection) {
    this.projection = projection;
  }

  async init(parent: HTMLElement): Promise<void> {
    const app = new Application();
    await app.init({
      antialias: false,
      background: 0x0a0a10,
      powerPreference: 'high-performance',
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
    this.roomLightIndex = buildRoomLightIndex(this.shadowModel.rooms, this.shadowModel.lights);
    this.invalidatePlayerLightCaches();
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
    this.syncLightPartitions();
    this.staticLightDirty = true;
    this.invalidatePlayerLightCaches();
    this.rebuildLightMarkers();
  }

  /** Задаёт общий рассеянный свет сцены (RGB 0..1). */
  setAmbient(rgb: readonly [number, number, number]): void {
    this.ambientColor = [rgb[0], rgb[1], rgb[2]];
    this.staticLightDirty = true;
    this.invalidatePlayerLightCaches();
  }

  setSceneObjects(objects: readonly SceneObject[]): void {
    const world = this.world;
    if (world === null) return;
    const radius = 0.18 * this.projection.config.tileWidth;
    this.activeSceneObjectIds.clear();
    for (const object of objects) {
      this.activeSceneObjectIds.add(object.objectId);
      let entry = this.sceneObjectSprites.get(object.objectId);
      if (entry === undefined) {
        const marker = new Graphics();
        marker.roundPixels = true;
        marker.circle(0, 0, radius);
        marker.fill(this.doorColor(object.portalState));
        world.addChild(marker);
        entry = { marker, portalState: object.portalState, radius };
        this.sceneObjectSprites.set(object.objectId, entry);
      } else if (entry.portalState !== object.portalState || entry.radius !== radius) {
        entry.marker.clear();
        entry.marker.circle(0, 0, radius);
        entry.marker.fill(this.doorColor(object.portalState));
        entry.portalState = object.portalState;
        entry.radius = radius;
      }
      entry.marker.position.set(...this.toPositionArgs(this.projection.worldToScreen(object.position)));
      entry.marker.zIndex = Math.round(this.sortKey(object.position) * 100);
    }
    for (const [objectId, entry] of this.sceneObjectSprites) {
      if (!this.activeSceneObjectIds.has(objectId)) {
        entry.marker.destroy();
        this.sceneObjectSprites.delete(objectId);
      }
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
      entry.sprite.tint = own ? PLAYER_OWN_TINT : PLAYER_REMOTE_TINT;
      entry.sprite.filters = this.lightEnabled && entry.lightFilter !== null ? [entry.lightFilter] : null;
    }

    const screen = this.projection.worldToScreen(position);
    entry.sprite.position.set(...this.toPositionArgs(screen));
    // zIndex = worldY * 100 для корректной Y-сортировки с южными стенами
    entry.sprite.zIndex = Math.round(position.y * 100);
  }

  /** Создаёт спрайт персонажа и тени силуэта. */
  private createPlayerEntry(position: WorldPoint, own: boolean): PlayerSprite {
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
      shadowSprites,
      animator: this.createAnimator(),
      velocity: { x: 0, y: 0 },
      last: position,
      lastUpdateAtMs: 0,
      own,
      lightFilter: null,
      charUniforms: null,
      lightCacheValid: false,
      lastLightX: Number.NaN,
      lastLightY: Number.NaN,
      lastLightOwn: own,
      lastLightRoomId: undefined,
      lastLightTint: own ? PLAYER_OWN_TINT : PLAYER_REMOTE_TINT,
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
    entry.sprite.destroy();
    this.players.delete(participantId);
  }

  clearPlayers(): void {
    for (const entry of this.players.values()) {
      entry.sprite.filters = null;
      entry.lightFilter = null;
      entry.charUniforms = null;
      for (const shadow of entry.shadowSprites) shadow.destroy();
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
        this.updatePlayerLight(entry);
      }
    }

    if (this.lightEnabled && this.staticLightDirty) {
      this.bakeStaticFloorLighting();
    }
    this.updateSceneLightsUniforms();
    const needsFloorFilterBounds =
      this.roomSprite !== null ||
      (this.staticLitTexture === null && this.backgroundSprite !== null) ||
      this.dynamicLightsVisibleCount > 0;
    if (this.lightEnabled && needsFloorFilterBounds) {
      this.updateFilterAreas();
      this.updateRoomLightBounds();
    }
    this.debugFrameCounter += 1;
    if (this.debugFrameCounter % 30 === 0) this.updateDebugInfo();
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
    for (const entry of this.sceneObjectSprites.values()) entry.marker.destroy();
    this.sceneObjectSprites.clear();
    this.activeSceneObjectIds.clear();
    this.clearOcclusionLayer();
    this.disposeStaticLitTexture();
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
    this.floorLightUniforms = null;
    this.clips.clear();
    this.sheet = null;
    this.shadowModel = { rooms: [], lights: [] };
    this.roomLightIndex = buildRoomLightIndex([], []);
    this.unloadFloorAssets(new Set());
    this.charNormalSource = null;
    this.charAoSource = null;
    this.lastRenderAt = 0;
    this.elapsedSec = 0;
    this.app?.destroy(true, { children: true, texture: false });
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

  /**
   * Отклик персонажа на освещение комнаты: множитель цвета (tint).
   *
   * Покадровый свет по normal/AO недоступен (атласы устарели — старая сетка
   * кадров), поэтому отклик считается по лампам комнаты: сумма вклада + ambient.
   * Свет соседней комнаты не учитывается — комнаты изолированы зонами.
   */
  private invalidatePlayerLightCaches(): void {
    for (const entry of this.players.values()) {
      entry.lightCacheValid = false;
    }
  }

  private updatePlayerLight(entry: PlayerSprite): void {
    const roomId = this.roomLightIndex.roomIdByCell.get(
      roomCellKey(Math.floor(entry.last.x), Math.floor(entry.last.y)),
    );
    const hasDynamicInRoom = roomId !== undefined && this.roomLightIndex.dynamicRooms.has(roomId);
    if (
      entry.lightCacheValid &&
      !hasDynamicInRoom &&
      entry.last.x === entry.lastLightX &&
      entry.last.y === entry.lastLightY &&
      entry.own === entry.lastLightOwn &&
      roomId === entry.lastLightRoomId
    ) {
      entry.sprite.tint = entry.lastLightTint;
      return;
    }
    const response = computeCharacterLightResponse({
      player: entry.last,
      lights: this.shadowModel.lights,
      rooms: this.shadowModel.rooms,
      roomLightIndex: this.roomLightIndex,
      ambient: this.ambientColor,
      config: CHARACTER_VISUAL_CONFIG,
      timeSec: this.elapsedSec,
    });
    const tint = tintWithLight(entry.own ? PLAYER_OWN_TINT : PLAYER_REMOTE_TINT, response.color);
    entry.sprite.tint = tint;
    entry.lightCacheValid = true;
    entry.lastLightX = entry.last.x;
    entry.lastLightY = entry.last.y;
    entry.lastLightOwn = entry.own;
    entry.lastLightRoomId = roomId;
    entry.lastLightTint = tint;
  }

  private createLightUniformGroup(): UniformGroup {
    const { tileWidth, tileDepth, elevationStep } = this.projection.config;
    return new UniformGroup({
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
  }

  private syncLightPartitions(): void {
    const { staticLights, dynamicLights } = partitionSceneLights(this.lights);
    this.staticLights = staticLights.slice();
    this.dynamicLights = dynamicLights.slice();
  }

  private disposeStaticLitTexture(): void {
    this.staticLitTexture?.destroy(true);
    this.staticLitTexture = null;
    this.floorAlbedoTexture = null;
    this.staticLightDirty = false;
    this.dynamicLightsVisibleCount = 0;
  }

  /** Создаёт общий UniformGroup сценических источников света и контейнер маркеров. */
  private initSceneLighting(): void {
    this.sceneLightUniforms = this.createLightUniformGroup();
    this.floorLightUniforms = this.createLightUniformGroup();
    this.syncLightPartitions();

    if (this.world !== null) {
      const container = new Container();
      container.zIndex = 5000;
      container.visible = this.showLightMarkers && this.lightEnabled;
      this.world.addChild(container);
      this.lightMarkersContainer = container;
    }
  }

  /**
   * Запекает `ambient + все статические лампы` этажа в RenderTexture один раз
   * (при загрузке этажа, смене ламп, ambient или blackoutMode).
   */
  private bakeStaticFloorLighting(): void {
    const app = this.app;
    const albedo = this.floorAlbedoTexture;
    const target = this.staticLitTexture;
    const filter = this.roomLightFilter;
    const roomUniforms = this.roomUniforms;
    const floorUniforms = this.floorLightUniforms;
    if (
      app === null ||
      albedo === null ||
      target === null ||
      filter === null ||
      roomUniforms === null ||
      floorUniforms === null
    ) {
      return;
    }

    const { tileWidth, tileDepth, elevationStep } = this.projection.config;
    const w = albedo.width;
    const h = albedo.height;

    const proj = floorUniforms.uniforms.uProjScale as Float32Array;
    proj[0] = tileWidth;
    proj[1] = tileDepth;
    proj[2] = elevationStep;

    const amb = floorUniforms.uniforms.uAmbientColor as Float32Array;
    const ambMul = this.blackoutMode ? 0.35 : 1.0;
    amb[0] = this.ambientColor[0] * ambMul;
    amb[1] = this.ambientColor[1] * ambMul;
    amb[2] = this.ambientColor[2] * ambMul;

    const posRad = floorUniforms.uniforms.uLightPosRad as Float32Array;
    const colInt = floorUniforms.uniforms.uLightColorInt as Float32Array;

    let count = 0;
    for (let i = 0; i < this.staticLights.length && count < MAX_LIGHTS; i += 1) {
      const light = this.staticLights[i];
      if (light === undefined) continue;
      const intensity = this.computeLightIntensity(light, 0);
      if (intensity <= 0.0001 || light.radius <= 0.0001) continue;

      const floorScreen = this.projection.worldToScreen({ x: light.x, y: light.y });
      const o = count * 4;
      posRad[o] = floorScreen.x;
      posRad[o + 1] = floorScreen.y;
      posRad[o + 2] = light.z * elevationStep;
      posRad[o + 3] = light.radius;

      colInt[o] = light.color[0];
      colInt[o + 1] = light.color[1];
      colInt[o + 2] = light.color[2];
      colInt[o + 3] = intensity;
      count += 1;
    }
    floorUniforms.uniforms.uLightCount = count;
    floorUniforms.update();

    const bounds = roomUniforms.uniforms.uRoomBounds as Float32Array;
    bounds[0] = 0;
    bounds[1] = 0;
    bounds[2] = w;
    bounds[3] = h;
    roomUniforms.uniforms.uMaxHeightPx = FLOOR_1_WALL_HEIGHT_TILES * elevationStep;
    roomUniforms.uniforms.uOverlayMode = 0.0;
    roomUniforms.update();

    const bakeSprite = new Sprite(albedo);
    bakeSprite.anchor.set(0);
    bakeSprite.position.set(0, 0);
    bakeSprite.filterArea = new Rectangle(0, 0, w, h);

    const previousClip = filter.clipToViewport;
    filter.clipToViewport = false;
    bakeSprite.filters = [filter];
    app.renderer.render({ container: bakeSprite, target, clear: true });
    bakeSprite.filters = null;
    bakeSprite.destroy();
    filter.clipToViewport = previousClip;

    this.staticLightDirty = false;
    roomUniforms.uniforms.uOverlayMode = 1.0;
    roomUniforms.update();
    if (this.backgroundSprite !== null && this.lightEnabled) {
      this.backgroundSprite.texture = target;
    }
  }

  /** Заполняет UniformGroup видимыми в кадре лампами из переданного списка. */
  private fillVisibleLightsUniforms(target: UniformGroup, sourceLights: readonly SceneLight[]): number {
    if (this.world === null) return 0;
    const { tileWidth, tileDepth, elevationStep } = this.projection.config;
    const sx = this.world.scale.x;
    const sy = this.world.scale.y;

    const proj = target.uniforms.uProjScale as Float32Array;
    proj[0] = tileWidth * sx;
    proj[1] = tileDepth * sy;
    proj[2] = elevationStep * sy;

    const amb = target.uniforms.uAmbientColor as Float32Array;
    const ambMul = this.blackoutMode ? 0.35 : 1.0;
    amb[0] = this.ambientColor[0] * ambMul;
    amb[1] = this.ambientColor[1] * ambMul;
    amb[2] = this.ambientColor[2] * ambMul;

    const posRad = target.uniforms.uLightPosRad as Float32Array;
    const colInt = target.uniforms.uLightColorInt as Float32Array;
    const viewport = this.app?.screen ?? null;

    let count = 0;
    for (let i = 0; i < sourceLights.length && count < MAX_LIGHTS; i += 1) {
      const light = sourceLights[i];
      if (light === undefined) continue;
      const intensity = this.computeLightIntensity(light, this.elapsedSec);
      if (intensity <= 0.0001 || light.radius <= 0.0001) continue;

      const floorScreen = this.projection.worldToScreen({ x: light.x, y: light.y });
      const screenX = this.world.position.x + floorScreen.x * sx;
      const screenY = this.world.position.y + floorScreen.y * sy;

      // Отсечение невидимых ламп на CPU: в шейдер уходят только те, чьё пятно попадает в кадр.
      if (
        viewport !== null &&
        !isLightVisibleInViewport({
          light: { radius: light.radius, z: light.z },
          screenX,
          screenY,
          viewport,
          projection: { tileWidth, tileDepth, elevationStep, scaleX: sx, scaleY: sy },
        })
      ) {
        continue;
      }

      const o = count * 4;
      posRad[o] = screenX;
      posRad[o + 1] = screenY;
      posRad[o + 2] = light.z * elevationStep * sy;
      posRad[o + 3] = light.radius;

      colInt[o] = light.color[0];
      colInt[o + 1] = light.color[1];
      colInt[o + 2] = light.color[2];
      colInt[o + 3] = intensity;
      count += 1;
    }

    target.uniforms.uLightCount = count;
    target.update();
    return count;
  }

  /** Проецирует мировые лампы в экранные координаты и обновляет UniformGroup'ы. */
  private updateSceneLightsUniforms(): void {
    if (this.world === null || this.sceneLightUniforms === null) return;

    if (this.showLightMarkers && this.lightEnabled) {
      for (let i = 0; i < this.lights.length; i += 1) {
        const light = this.lights[i];
        const marker = this.lightMarkerNodes[i];
        if (light === undefined || marker === undefined) continue;
        const intensity = this.computeLightIntensity(light, this.elapsedSec);
        marker.visible = intensity > 0.001;
        marker.alpha = Math.min(1, 0.35 + 0.65 * (intensity / Math.max(0.001, light.intensity)));
      }
    }

    const useStaticCache =
      this.staticLitTexture !== null && this.backgroundSprite !== null && this.floorLightUniforms !== null;
    if (useStaticCache) {
      const dynamicCount = this.lightEnabled
        ? this.fillVisibleLightsUniforms(this.floorLightUniforms!, this.dynamicLights)
        : 0;
      this.dynamicLightsVisibleCount = dynamicCount;
      this.syncBackgroundLightingState(dynamicCount);
      if (this.hasCharacterLighting()) {
        this.fillVisibleLightsUniforms(this.sceneLightUniforms, this.lights);
      }
      return;
    }

    this.dynamicLightsVisibleCount = 0;
    this.fillVisibleLightsUniforms(this.sceneLightUniforms, this.lights);
  }

  /** Переключает спрайт фона между кэшем статики (0 шейдеров) и динамическим проходом. */
  private syncBackgroundLightingState(dynamicCount: number): void {
    const background = this.backgroundSprite;
    if (background === null || this.staticLitTexture === null) return;
    if (!this.lightEnabled) {
      if (this.floorAlbedoTexture !== null && background.texture !== this.floorAlbedoTexture) {
        background.texture = this.floorAlbedoTexture;
      }
      if (background.filters !== null) {
        background.filters = null;
      }
      return;
    }
    if (background.texture !== this.staticLitTexture) {
      background.texture = this.staticLitTexture;
    }
    const needsFilter = dynamicCount > 0 && this.roomLightFilter !== null;
    const hasFilter = background.filters !== null && background.filters.length > 0;
    if (needsFilter && !hasFilter) {
      background.filters = [this.roomLightFilter!];
    } else if (!needsFilter && hasFilter) {
      background.filters = null;
    }
  }

  private computeLightIntensity(light: SceneLight, timeSec: number): number {
    if (!light.enabled) return 0;
    if (this.blackoutMode && light.id === 'ceiling-main') return 0;
    // Мерцание считается общей формулой — как для пола, так и для персонажа.
    return effectiveLightIntensity(light, timeSec);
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
    const isDev = (import.meta as { readonly env?: { readonly DEV?: boolean } }).env?.DEV === true;
    if (!isDev || this.onKeyDown !== null) return;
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
        this.staticLightDirty = true;
        console.warn('[scene-light] аварийный режим (blackout):', this.blackoutMode);
      }
      if (e.key === 'f' || e.key === 'F' || e.key === 'а' || e.key === 'А') {
        this.filterAreaEnabled = !this.filterAreaEnabled;
        this.updateFilterAreas();
        console.warn('[floor-light] область фильтра:', this.filterAreaEnabled ? 'по кадру' : 'по всей текстуре');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    this.onKeyDown = onKeyDown;
    console.warn(
      '[scene-light] клавиши: L = вкл/выкл свет | M = маркеры ламп | B = аварийный режим | F = область фильтра',
    );
  }

  /**
   * Диагностика рендера в `window.__charDebug`: сколько ламп реально ушло в
   * шейдер (после CPU-отсечения), размер экрана и режим области фильтра.
   */
  private updateDebugInfo(): void {
    const target = window as unknown as Record<string, unknown>;
    const previous = (target.__charDebug ?? {}) as Record<string, unknown>;
    const screen = this.app?.screen ?? null;
    const staticCacheActive = this.staticLitTexture !== null && this.lightEnabled;
    const activeLightsInShader = staticCacheActive
      ? this.dynamicLightsVisibleCount
      : Number(this.sceneLightUniforms?.uniforms.uLightCount ?? 0);
    target.__charDebug = {
      ...previous,
      lightsInShader: activeLightsInShader,
      dynamicLightsInShader: this.dynamicLightsVisibleCount,
      staticLightCacheActive: staticCacheActive,
      lightsTotal: this.lights.length,
      screenWidth: screen?.width ?? 0,
      screenHeight: screen?.height ?? 0,
      devicePixelRatio: window.devicePixelRatio,
      filterAreaEnabled: this.filterAreaEnabled,
    };
  }

  private applyLightFiltersVisibility(): void {
    if (this.lightMarkersContainer !== null) {
      this.lightMarkersContainer.visible = this.showLightMarkers && this.lightEnabled;
    }
    for (const entry of this.players.values()) {
      entry.sprite.filters = this.lightEnabled && entry.lightFilter !== null ? [entry.lightFilter] : null;
    }
    if (this.backgroundSprite !== null && this.staticLitTexture !== null) {
      this.syncBackgroundLightingState(this.dynamicLightsVisibleCount);
      return;
    }
    // Активный спрайт пола: фон этажа без кэша статики или запечённая комната P03.
    const floorSprite = this.backgroundSprite ?? this.roomSprite;
    if (floorSprite !== null) {
      floorSprite.filters = this.lightEnabled && this.roomLightFilter !== null ? [this.roomLightFilter] : null;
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
    if (sheet.normalMap === undefined || sheet.aoMap === undefined) {
      this.charNormalSource = null;
      this.charAoSource = null;
      return;
    }
    const normalUrl = sheet.normalMap.startsWith('/') ? sheet.normalMap : `/characters/${sheet.normalMap}`;
    const aoUrl = sheet.aoMap.startsWith('/') ? sheet.aoMap : `/characters/${sheet.aoMap}`;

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

  /**
   * Подключает динамический свет к фону этажа (1-й этаж).
   *
   * Нужны парные карты рядом с albedo: normal (нормали) и data (R = AO,
   * G = Height Z / 2.40). Если их нет или они не совпадают по размеру с
   * albedo — фон остаётся запечённым, без падения сцены.
   */
  private async tryAttachFloorLightMaps(
    sprite: Sprite,
    normalUrl: string | null,
    dataUrl: string | null,
  ): Promise<void> {
    if (this.sceneLightUniforms === null) return;
    if (normalUrl === null || dataUrl === null) {
      console.warn('[floor-light] парные карты normal/data не заданы — оставлен запечённый фон');
      return;
    }
    try {
      const [normalTex, dataTex] = (await Promise.all([Assets.load(normalUrl), Assets.load(dataUrl)])) as [
        Texture,
        Texture,
      ];
      for (const tex of [normalTex, dataTex]) {
        tex.source.scaleMode = 'nearest';
        tex.source.update();
      }

      const albedo = sprite.texture;
      const matchesAlbedo =
        normalTex.width === albedo.width &&
        normalTex.height === albedo.height &&
        dataTex.width === albedo.width &&
        dataTex.height === albedo.height;
      if (!matchesAlbedo) {
        console.warn(
          '[floor-light] размеры карт не совпадают с albedo — фильтр отключён:',
          `normal ${normalTex.width}x${normalTex.height}`,
          `data ${dataTex.width}x${dataTex.height}`,
          `albedo ${albedo.width}x${albedo.height}`,
        );
        return;
      }

      if (this.floorLightUniforms === null) {
        this.floorLightUniforms = this.createLightUniformGroup();
      }
      this.roomLightFilter?.destroy();
      this.roomLightFilter = Filter.from({
        gl: {
          vertex: ROOM_LIGHT_VERT,
          fragment: ROOM_LIGHT_FRAG,
        },
        resources: {
          uNormalMap: normalTex.source,
          uDataMap: dataTex.source,
          uAlbedoMap: albedo.source,
          sceneLights: this.floorLightUniforms,
          roomUniforms: {
            uRoomBounds: {
              value: new Float32Array([0, 0, albedo.width, albedo.height]),
              type: 'vec4<f32>',
            },
            uMaxHeightPx: {
              value: FLOOR_1_WALL_HEIGHT_TILES * this.projection.config.elevationStep,
              type: 'f32',
            },
            // Фон этажа не зеркалится (anchor 0,0, scale.x = 1).
            uMirrorX: { value: 0.0, type: 'f32' },
            uLightGain: { value: 1.0, type: 'f32' },
            uAoStrength: { value: 1.4, type: 'f32' },
            uSpecStrength: { value: 0.15, type: 'f32' },
            uOverlayMode: { value: 0.0, type: 'f32' },
          },
        },
        padding: 0,
        clipToViewport: true,
        // Pixel-art: рендер FBO в 1× (на HiDPI DPR=2 это 4× меньше пикселей).
        resolution: 1,
      });
      this.roomUniforms = this.roomLightFilter.resources.roomUniforms as UniformGroup;
      this.disposeStaticLitTexture();
      this.floorAlbedoTexture = albedo;
      this.staticLitTexture = RenderTexture.create({
        width: albedo.width,
        height: albedo.height,
        resolution: 1,
        scaleMode: 'nearest',
      });
      this.staticLightDirty = true;
      sprite.filters = null;
      console.warn('[floor-light] динамическое освещение этажа активно (кэш статики включён):', normalUrl, dataUrl);
    } catch (error) {
      console.warn('[floor-light] карты не найдены, оставлен запечённый фон:', error);
      this.disposeStaticLitTexture();
      this.roomLightFilter?.destroy();
      this.roomLightFilter = null;
      this.roomUniforms = null;
    }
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
          uAlbedoMap: albedoTex.source,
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
            uOverlayMode: { value: 0.0, type: 'f32' },
          },
        },
        padding: 0,
        clipToViewport: true,
        // Pixel-art: рендер FBO в 1× (на HiDPI DPR=2 это 4× меньше пикселей).
        resolution: 1,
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

  /**
   * Ограничивает область фильтра видимой частью экрана.
   *
   * Без `filterArea` PixiJS прогоняет `ROOM_LIGHT_FRAG` по всей текстуре этажа
   * (2240×1512), а не по кадру: на HiDPI с DPR=2 это ~13.5 млн пикселей на кадр
   * вместо ~2 млн. `filterArea` задаётся в локальных координатах спрайта, поэтому
   * видимая область переводится в них через мировой трансформ контейнера.
   */
  private updateFilterAreas(): void {
    const app = this.app;
    const world = this.world;
    if (app === null || world === null) return;
    const screen = app.screen;

    const background = this.backgroundSprite;
    if (background !== null) {
      if (!this.filterAreaEnabled) {
        this.fullFilterArea.x = 0;
        this.fullFilterArea.y = 0;
        this.fullFilterArea.width = background.texture.width;
        this.fullFilterArea.height = background.texture.height;
        background.filterArea = this.fullFilterArea;
      } else {
        const area = screenRectToLocal({
          screen,
          origin: { x: world.position.x, y: world.position.y },
          scale: { x: world.scale.x, y: world.scale.y },
        });
        this.backgroundFilterArea.x = area.x;
        this.backgroundFilterArea.y = area.y;
        this.backgroundFilterArea.width = area.width;
        this.backgroundFilterArea.height = area.height;
        background.filterArea = this.backgroundFilterArea;
      }
    }

    const room = this.roomSprite;
    if (room !== null) {
      if (!this.filterAreaEnabled) {
        this.fullFilterArea.x = 0;
        this.fullFilterArea.y = 0;
        this.fullFilterArea.width = room.texture.width;
        this.fullFilterArea.height = room.texture.height;
        room.filterArea = this.fullFilterArea;
      } else {
        // Запечённая комната P03: своя позиция и зеркальный scale.x = -1.
        const area = screenRectToLocal({
          screen,
          origin: {
            x: world.position.x + room.position.x * world.scale.x,
            y: world.position.y + room.position.y * world.scale.y,
          },
          scale: { x: world.scale.x * room.scale.x, y: world.scale.y * room.scale.y },
        });
        this.roomFilterArea.x = area.x;
        this.roomFilterArea.y = area.y;
        this.roomFilterArea.width = area.width;
        this.roomFilterArea.height = area.height;
        room.filterArea = this.roomFilterArea;
      }
    }
  }

  /** Обновляет экранные границы и масштаб высоты комнаты в шейдере при движении камеры. */
  private updateRoomLightBounds(): void {
    const world = this.world;
    const background = this.backgroundSprite;
    const room = this.roomSprite;
    const floorSprite = background ?? room;
    if (world === null || floorSprite === null || this.roomUniforms === null) return;
    const sx = world.scale.x;
    const sy = world.scale.y;
    const w = floorSprite.texture.width * Math.abs(floorSprite.scale.x) * sx;
    const h = floorSprite.texture.height * Math.abs(floorSprite.scale.y) * sy;
    if (w <= 0 || h <= 0) return;

    const bounds = this.roomUniforms.uniforms.uRoomBounds as Float32Array;
    if (background !== null) {
      // Фон этажа: anchor (0, 0) — левый верхний угол в экранных координатах.
      bounds[0] = world.position.x + background.position.x * sx;
      bounds[1] = world.position.y + background.position.y * sy;
      bounds[2] = w;
      bounds[3] = h;
      this.roomUniforms.uniforms.uMaxHeightPx = FLOOR_1_WALL_HEIGHT_TILES * this.projection.config.elevationStep * sy;
    } else if (room !== null) {
      // Запечённая комната P03: anchor (0.5) — прямоугольник отцентрован.
      bounds[0] = world.position.x + room.position.x * sx - w * 0.5;
      bounds[1] = world.position.y + room.position.y * sy - h * 0.5;
      bounds[2] = w;
      bounds[3] = h;
      this.roomUniforms.uniforms.uMaxHeightPx = ROOM_MAX_HEIGHT_TILES * this.projection.config.elevationStep * sy;
    }
    this.roomUniforms.update();
  }

  /**
   * Применение визуальных данных этажа: калибровка проекции, фон-текстура,
   * слой южных стен поверх игроков и источники света из манифеста.
   *
   * Текстуры остаются в кэше PixiJS `Assets`: повторное применение не плодит
   * копии, а уничтожение сцены освобождает их вместе с renderer'ом.
   */
  private unloadFloorAssets(keepUrls: ReadonlySet<string>): void {
    const toUnload: string[] = [];
    for (const url of this.loadedFloorAssetUrls) {
      if (!keepUrls.has(url)) {
        toUnload.push(url);
        this.loadedFloorAssetUrls.delete(url);
      }
    }
    if (toUnload.length > 0) {
      void Promise.allSettled(toUnload.map((url) => Assets.unload(url)));
    }
  }

  private async applyFloorVisuals(): Promise<void> {
    const world = this.world;
    const visuals = this.floorVisuals;
    if (world === null || visuals === null) return;

    const nextFloorUrls = new Set<string>();
    if (visuals.albedoUrl !== null) nextFloorUrls.add(visuals.albedoUrl);
    if (visuals.normalUrl !== null) nextFloorUrls.add(visuals.normalUrl);
    if (visuals.dataUrl !== null) nextFloorUrls.add(visuals.dataUrl);
    for (const wall of visuals.occlusionWalls) nextFloorUrls.add(wall.texture);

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
    this.disposeStaticLitTexture();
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
      // Динамический свет этажа: парные карты normal + data (AO/Height) рядом с albedo.
      if (USE_DYNAMIC_LIGHT) {
        await this.tryAttachFloorLightMaps(sprite, visuals.normalUrl, visuals.dataUrl);
      }
    }

    // 4. Южные стены добавляются напрямую в this.world (без промежуточного контейнера),
    // чтобы их zIndex (Math.round(sortY * 100) + 1) реально сортировался с игроками.
    this.clearOcclusionLayer();
    if (visuals.occlusionWalls.length > 0 && this.world !== null) {
      const referenceX = this.ownPlayerPosition?.x ?? 0;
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
        sprite.zIndex = Math.round(computeWallSortY(wall.triggerRects, referenceX) * 100) + 1;
        this.world.addChild(sprite);
        this.occlusionSprites.set(wall.roomId, { sprite, wall, alpha: 1 });
      }
      this.occlusionWalls = visuals.occlusionWalls.slice();
    }

    // 5. Источники света из манифеста этажа (если есть).
    // Берём из shadowModel, который строится в loadFloorVisuals из manifest.lights.
    // Используем color, intensity, flicker из shadowModel если они есть.
    if (this.shadowModel.lights.length > 0) {
      const sceneLights: SceneLight[] = this.shadowModel.lights.map((shadowLight) => ({
        id: shadowLight.lightId,
        x: shadowLight.x,
        y: shadowLight.y,
        // Мерцающие (аварийные/настенные) лампы висят ниже потолочных.
        z: shadowLight.flicker === undefined ? CEILING_LIGHT_HEIGHT_TILES : WALL_LIGHT_HEIGHT_TILES,
        color: shadowLight.color ?? [0.95, 0.9, 0.8],
        intensity: shadowLight.intensity ?? 1.5,
        radius: shadowLight.radius,
        enabled: true,
        flicker: shadowLight.flicker,
      }));
      this.setLights(sceneLights);
    }

    // 6. Выгружаем текстуры предыдущего этажа из кэша PixiJS, чтобы не держать в VRAM/RAM.
    this.unloadFloorAssets(nextFloorUrls);
    for (const url of nextFloorUrls) this.loadedFloorAssetUrls.add(url);
  }

  /** Снос слоя южных стен (при смене этажа или уничтожении сцены). */
  private clearOcclusionLayer(): void {
    for (const entry of this.occlusionSprites.values()) entry.sprite.destroy();
    this.occlusionSprites.clear();
    this.occlusionWalls = [];
    this.occludedRoomIds.clear();
    this.lastOcclusionPlayerX = Number.NaN;
    this.lastOcclusionPlayerY = Number.NaN;
    this.occlusionSettled = false;
  }

  /**
   * Плавная прозрачность южных стен: решает ТОЛЬКО позиция локального игрока.
   * Удалённые игроки на прозрачность не влияют.
   * Также обновляет zIndex стен для корректной Y-сортировки с игроками.
   */
  private updateOcclusion(dtMs: number): void {
    if (this.occlusionSprites.size === 0) return;
    const own = this.ownPlayerPosition;
    const ownX = own?.x ?? Number.NaN;
    const ownY = own?.y ?? Number.NaN;
    const moved =
      Number.isNaN(ownX) !== Number.isNaN(this.lastOcclusionPlayerX) ||
      ownX !== this.lastOcclusionPlayerX ||
      Number.isNaN(ownY) !== Number.isNaN(this.lastOcclusionPlayerY) ||
      ownY !== this.lastOcclusionPlayerY;
    if (!moved && this.occlusionSettled) return;

    if (moved) {
      this.lastOcclusionPlayerX = ownX;
      this.lastOcclusionPlayerY = ownY;
      this.occludedRoomIds.clear();
      if (own !== null) {
        for (const roomId of resolveOccludedRoomIds(own.x, own.y, this.occlusionWalls)) {
          this.occludedRoomIds.add(roomId);
        }
      }
    }

    const referenceX = own?.x ?? 0;
    let allSettled = true;
    for (const entry of this.occlusionSprites.values()) {
      const target = this.occludedRoomIds.has(entry.wall.roomId) ? entry.wall.fadeAlpha : 1;
      if (entry.alpha !== target) {
        entry.alpha = stepOcclusionAlpha(entry.alpha, target, dtMs, OCCLUSION_FADE_MS, entry.wall.fadeAlpha);
        entry.sprite.alpha = entry.alpha;
        if (entry.alpha !== target) allSettled = false;
      }
      if (moved) {
        // Динамический zIndex для Y-сортировки: стена под игроком, если игрок по X над стеной
        const sortY = computeWallSortY(entry.wall.triggerRects, referenceX);
        entry.sprite.zIndex = Math.round(sortY * 100) + 1;
      }
    }
    this.occlusionSettled = allSettled;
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
