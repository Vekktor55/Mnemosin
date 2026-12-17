/**
 * GLSL-шейдеры (WebGL2 / PixiJS 8 Filter contract) для освещения комнаты и
 * персонажей в стиле Hi-Bit pixel-art.
 *
 * Оптимизации:
 * - В режиме `uOverlayMode >= 0.5` (динамические мерцающие лампы поверх кэша
 *   статики) выполняется быстрый 2D-тест попадания пикселя в зону действия
 *   динамических ламп ДО сэмплинга `uNormalMap`, `uDataMap` и `uAlbedoMap`:
 *   90%+ пикселей экрана выходят за 1 текстурную выборку вместо 4.
 * - Мягкое затухание ламп с плавным хвостом для естественной освещённости
 *   помещений приёмки 1-го этажа.
 */
import { UniformGroup } from 'pixi.js';

import type { RenderStyleConfig } from './render-style-config.js';

/** Общие GLSL-функции стилизации Hi-Bit (Bayer 4×4, hue-shift, контраст). */
const HIBIT_STYLE_GLSL = `
  uniform vec4 uShadowShift;     // (r, g, b, strength)
  uniform vec4 uHighlightShift;  // (r, g, b, strength)
  uniform vec4 uDitherParams;    // (ditherStrength, quantizeSteps, quantizeBlend, contrast)
  uniform vec4 uHeightHaze;      // (r, g, b, strength)
  uniform vec4 uStyleAux;        // (topEdgeLift, texWidth, texHeight, unused)

  float bayer4x4(vec2 coord) {
    vec2 p = mod(floor(coord), 4.0);
    int x = int(p.x);
    int y = int(p.y);
    int idx = y * 4 + x;
    if (idx == 0) return 0.0 / 16.0;
    if (idx == 1) return 8.0 / 16.0;
    if (idx == 2) return 2.0 / 16.0;
    if (idx == 3) return 10.0 / 16.0;
    if (idx == 4) return 12.0 / 16.0;
    if (idx == 5) return 4.0 / 16.0;
    if (idx == 6) return 14.0 / 16.0;
    if (idx == 7) return 6.0 / 16.0;
    if (idx == 8) return 3.0 / 16.0;
    if (idx == 9) return 11.0 / 16.0;
    if (idx == 10) return 1.0 / 16.0;
    if (idx == 11) return 9.0 / 16.0;
    if (idx == 12) return 15.0 / 16.0;
    if (idx == 13) return 7.0 / 16.0;
    if (idx == 14) return 13.0 / 16.0;
    return 5.0 / 16.0;
  }

  vec3 compressHighlights(vec3 c) {
    return c / (vec3(1.0) + max(c - vec3(0.85), vec3(0.0)) * 0.65);
  }

  vec3 uncompressHighlights(vec3 c) {
    return mix(
      c,
      (0.4475 * c) / max(vec3(1.0) - 0.65 * c, vec3(0.001)),
      step(vec3(0.85), c)
    );
  }

  vec3 applyHiBitGrade(vec3 litCompressed, float aoFactor, float heightNorm, vec2 texelCoord) {
    vec3 col = litCompressed;
    float luma = dot(col, vec3(0.299, 0.587, 0.114));

    // 1. Hue-shifted тени (темнота + низкий AO уходят в холодный сланцевый тон)
    float shadowMask = clamp((1.0 - smoothstep(0.08, 0.56, luma)) * (0.65 + 0.35 * (1.0 - aoFactor)), 0.0, 1.0);
    float shadowMix = shadowMask * uShadowShift.a;
    vec3 coolShadow = col * 0.76 + uShadowShift.rgb * (0.28 + 0.58 * luma) * (0.55 + 0.45 * aoFactor);
    col = mix(col, coolShadow, shadowMix);

    // 2. Тёплый оттеночный сдвиг освещённых зон и бликов
    float hiMask = smoothstep(0.4, 0.94, luma) * uHighlightShift.a;
    col = mix(col, col * uHighlightShift.rgb, hiMask);

    // 3. Глубина по Height Z: воздушная дымка у пола/в глубине + акцент верхних кромок
    if (uHeightHaze.a > 0.0001) {
      float floorHaze = (1.0 - smoothstep(0.0, 0.5, heightNorm)) * uHeightHaze.a * (0.35 + 0.65 * (1.0 - smoothstep(0.2, 0.8, luma)));
      col = mix(col, uHeightHaze.rgb * (0.75 + 0.5 * luma), clamp(floorHaze, 0.0, 0.55));
    }
    if (uStyleAux.x > 0.0001) {
      float rimEdge = smoothstep(0.76, 1.0, heightNorm) * uStyleAux.x * (0.35 + 0.65 * luma);
      col += col * rimEdge;
    }

    // 4. Мягкий тоновый контраст вокруг средней яркости
    float contrast = uDitherParams.w;
    if (abs(contrast - 1.0) > 0.001) {
      col = clamp((col - vec3(0.5)) * contrast + vec3(0.5), vec3(0.0), vec3(1.0));
    }

    // 5. Мягкое квантование яркости с Bayer 4×4 дизерингом (мировые тексели)
    float steps = uDitherParams.y;
    float qBlend = uDitherParams.z;
    if (steps >= 2.0 && qBlend > 0.001) {
      float bayer = bayer4x4(texelCoord) - 0.5;
      float postLuma = max(dot(col, vec3(0.299, 0.587, 0.114)), 0.0001);
      float dithered = clamp(postLuma + bayer * (uDitherParams.x / steps), 0.0, 1.0);
      float qLuma = floor(dithered * steps + 0.5) / steps;
      float scale = clamp(qLuma / postLuma, 0.5, 1.55);
      vec3 qCol = clamp(col * scale, vec3(0.0), vec3(1.0));
      col = mix(col, qCol, qBlend);
    }

    return clamp(col, vec3(0.0), vec3(1.0));
  }
`;

export const CHAR_LIGHT_VERT = `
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

export function createCharLightFragmentShader(maxLights: number): string {
  return `
  precision highp float;

  const int MAX_LIGHTS = ${maxLights};
  const float LIGHT_WRAP = 0.45;
  const float RIM_STRENGTH = 0.55;
  const float BOUNCE_STRENGTH = 0.18;

  in vec2 vTextureCoord;
  in vec2 vLocalCoord;
  in vec2 vScreenPos;
  in float vTopY;
  in float vSpriteH;

  out vec4 finalColor;

  uniform sampler2D uTexture;
  uniform sampler2D uNormalMap;
  uniform sampler2D uAoMap;

  uniform vec4 uFrameUV;
  uniform float uAnchorY;
  uniform float uLightGain;
  uniform float uAoStrength;
  uniform float uSpecStrength;

  uniform vec3 uProjScale;
  uniform vec3 uAmbientColor;
  uniform float uLightCount;
  uniform vec4 uLightPosRad[MAX_LIGHTS];
  uniform vec4 uLightColorInt[MAX_LIGHTS];

  ${HIBIT_STYLE_GLSL}

  void main(void) {
    vec4 albedoSample = texture(uTexture, vTextureCoord);
    if (albedoSample.a <= 0.001) {
      finalColor = vec4(0.0);
      return;
    }

    vec3 albedo = albedoSample.rgb / albedoSample.a;
    vec3 litAlbedo = max(albedo, vec3(0.05));

    vec2 mapUV = uFrameUV.xy + vLocalCoord * uFrameUV.zw;
    vec3 rawN = texture(uNormalMap, mapUV).rgb * 2.0 - 1.0;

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
      float linAtten = 1.0 - dist / posRad.w;
      float atten = linAtten * (0.3 + 0.7 * linAtten);

      float ndotl = dot(N, L);
      float wrapDiff = clamp((ndotl + LIGHT_WRAP) / (1.0 + LIGHT_WRAP), 0.0, 1.0);
      wrapDiff = wrapDiff * wrapDiff;

      vec3 H = normalize(L + V);
      float spec = pow(max(dot(N, H), 0.0), 18.0) * uSpecStrength * smoothstep(-0.05, 0.2, ndotl);

      vec2 nXZ = N.xz;
      vec2 lXZ = L.xz;
      float sideAlign = (length(nXZ) > 0.001 && length(lXZ) > 0.001)
        ? clamp(dot(normalize(nXZ), normalize(lXZ)) * 0.5 + 0.5, 0.0, 1.0)
        : 0.5;
      float rim = fresnel * sideAlign * RIM_STRENGTH;
      float bounce = BOUNCE_STRENGTH * aoFactor;

      vec3 lightEnergy = colInt.rgb * (colInt.a * uLightGain * atten);
      direct += lightEnergy * (
        litAlbedo * (wrapDiff + bounce) +
        vec3(spec + rim) * (0.25 + 0.75 * aoFactor)
      );
    }

    vec3 lit = compressHighlights(albedo * (uAmbientColor * aoFactor) + direct);
    float charHeightNorm = clamp(1.0 - vLocalCoord.y, 0.0, 1.0);
    vec2 texelCoord = vLocalCoord * max(vec2(1.0), vec2(uStyleAux.y, uStyleAux.z));
    vec3 styled = applyHiBitGrade(lit, aoFactor, charHeightNorm, texelCoord);

    finalColor = vec4(styled * albedoSample.a, albedoSample.a);
  }
`;
}

export const ROOM_LIGHT_VERT = `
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

export function createRoomLightFragmentShader(maxLights: number): string {
  return `
  precision highp float;

  const int MAX_LIGHTS = ${maxLights};

  in vec2 vTextureCoord;
  in vec2 vScreenPos;

  out vec4 finalColor;

  uniform sampler2D uTexture;
  uniform sampler2D uNormalMap;
  uniform sampler2D uDataMap;
  uniform sampler2D uAlbedoMap;

  uniform vec4 uRoomBounds;
  uniform float uMaxHeightPx;
  uniform float uMirrorX;
  uniform float uLightGain;
  uniform float uAoStrength;
  uniform float uSpecStrength;
  uniform float uOverlayMode;

  uniform vec3 uProjScale;
  uniform vec3 uAmbientColor;
  uniform float uLightCount;
  uniform vec4 uLightPosRad[MAX_LIGHTS];
  uniform vec4 uLightColorInt[MAX_LIGHTS];

  ${HIBIT_STYLE_GLSL}

  void main(void) {
    vec4 inputSample = texture(uTexture, vTextureCoord);
    if (inputSample.a <= 0.001) {
      finalColor = vec4(0.0);
      return;
    }

    vec3 invProjScale = 1.0 / uProjScale;

    // Быстрый ранний выход для динамического оверлея: если пиксель далеко от всех
    // мерцающих ламп, пропускаем 3 лишних сэмпла (Normal, Data, Albedo) и расчёт света.
    if (uOverlayMode >= 0.5) {
      bool nearAnyDynamic = false;
      for (int i = 0; i < MAX_LIGHTS; i++) {
        if (float(i) >= uLightCount) break;
        vec4 posRad = uLightPosRad[i];
        if (posRad.w <= 0.0001) continue;
        float dx = abs(posRad.x - vScreenPos.x) * invProjScale.x;
        if (dx >= posRad.w) continue;
        // Запас по Y с учётом максимальной высоты стены uMaxHeightPx
        float dyMin = posRad.y - (vScreenPos.y + uMaxHeightPx);
        float dyMax = posRad.y - vScreenPos.y;
        float dy = (dyMin <= 0.0 && dyMax >= 0.0) ? 0.0 : min(abs(dyMin), abs(dyMax));
        if (dy * invProjScale.y < posRad.w) {
          nearAnyDynamic = true;
          break;
        }
      }
      if (!nearAnyDynamic) {
        finalColor = inputSample;
        return;
      }
    }

    vec2 localUV = clamp((vScreenPos - uRoomBounds.xy) / uRoomBounds.zw, 0.0, 1.0);
    vec2 mapUV = vec2(mix(localUV.x, 1.0 - localUV.x, uMirrorX), localUV.y);

    vec3 rawN = texture(uNormalMap, mapUV).rgb * 2.0 - 1.0;
    float nx = mix(rawN.x, -rawN.x, uMirrorX);
    vec3 nVec = vec3(nx, rawN.y, rawN.z);
    vec3 N = length(nVec) > 0.0001 ? normalize(nVec) : vec3(0.0, 0.0, 1.0);

    vec2 data = texture(uDataMap, mapUV).rg;
    float aoFactor = pow(clamp(data.r, 0.0, 1.0), uAoStrength);
    float heightNorm = clamp(data.g, 0.0, 1.0);

    float pixelZ = heightNorm * uMaxHeightPx;
    float pixelFloorY = vScreenPos.y + pixelZ;
    vec3 V = normalize(vec3(0.0, 0.78, 0.62));

    vec3 albedo;
    if (uOverlayMode >= 0.5) {
      vec4 rawAlbedo = texture(uAlbedoMap, mapUV);
      albedo = rawAlbedo.a > 0.001 ? rawAlbedo.rgb / rawAlbedo.a : vec3(0.0);
    } else {
      albedo = inputSample.rgb / inputSample.a;
    }

    vec3 direct = vec3(0.0);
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

      float distSq = dot(toLightWorld, toLightWorld);
      float radSq = posRad.w * posRad.w;
      if (distSq >= radSq) continue;

      float dist = sqrt(distSq);
      vec3 L = dist > 0.0001 ? (toLightWorld / dist) : vec3(0.0, 0.0, 1.0);
      // Более мягкий спад света по радиусу: помещения освещены равномернее, без «дыр»
      float linAtten = 1.0 - dist / posRad.w;
      float atten = linAtten * (0.32 + 0.68 * linAtten);

      float ndl = dot(N, L);
      // Небольшой wrap (0.18) смягчает стык пола и стен, чтобы комнаты читались светлее
      float diff = clamp((ndl + 0.18) / 1.18, 0.0, 1.0);
      float spec = 0.0;
      if (ndl > 0.0001) {
        vec3 H = normalize(L + V);
        float ndh = max(dot(N, H), 0.0);
        float s2 = ndh * ndh;
        float s4 = s2 * s2;
        float s8 = s4 * s4;
        float s16 = s8 * s8;
        spec = s16 * uSpecStrength * smoothstep(0.0, 0.15, ndl);
      }

      direct += colInt.rgb * (colInt.a * uLightGain * atten)
        * (albedo * diff + vec3(spec) * (0.25 + 0.75 * aoFactor));
    }

    vec2 texelCoord = mapUV * max(vec2(1.0), vec2(uStyleAux.y, uStyleAux.z));

    if (uOverlayMode >= 0.5) {
      vec3 staticSample = inputSample.rgb / inputSample.a;
      float dynEnergy = max(direct.r, max(direct.g, direct.b));
      if (dynEnergy <= 0.0001) {
        finalColor = inputSample;
        return;
      }

      vec3 baseLinear = uncompressHighlights(staticSample);
      vec3 combinedCompressed = compressHighlights(baseLinear + direct);
      vec3 styledDynamic = applyHiBitGrade(combinedCompressed, aoFactor, heightNorm, texelCoord);
      float blend = smoothstep(0.0, 0.025, dynEnergy);
      vec3 outRgb = mix(staticSample, styledDynamic, blend);
      finalColor = vec4(outRgb * inputSample.a, inputSample.a);
      return;
    }

    vec3 staticLinear = albedo * (uAmbientColor * aoFactor) + direct;
    vec3 staticCompressed = compressHighlights(staticLinear);
    vec3 styledStatic = applyHiBitGrade(staticCompressed, aoFactor, heightNorm, texelCoord);
    finalColor = vec4(styledStatic * inputSample.a, inputSample.a);
  }
`;
}

/** Создаёт переиспользуемый UniformGroup параметров стиля для шейдеров. */
export function createStyleUniformGroup(config: RenderStyleConfig, texWidth = 1, texHeight = 1): UniformGroup {
  return new UniformGroup({
    uShadowShift: {
      value: new Float32Array([
        config.shadowTint[0],
        config.shadowTint[1],
        config.shadowTint[2],
        config.shadowShiftStrength,
      ]),
      type: 'vec4<f32>',
    },
    uHighlightShift: {
      value: new Float32Array([
        config.highlightTint[0],
        config.highlightTint[1],
        config.highlightTint[2],
        config.highlightShiftStrength,
      ]),
      type: 'vec4<f32>',
    },
    uDitherParams: {
      value: new Float32Array([
        config.ditherStrength,
        config.quantizeSteps,
        config.quantizeBlend,
        config.contrast,
      ]),
      type: 'vec4<f32>',
    },
    uHeightHaze: {
      value: new Float32Array([
        config.heightHazeColor[0],
        config.heightHazeColor[1],
        config.heightHazeColor[2],
        config.heightHazeStrength,
      ]),
      type: 'vec4<f32>',
    },
    uStyleAux: {
      value: new Float32Array([config.topEdgeLift, Math.max(1, texWidth), Math.max(1, texHeight), 0]),
      type: 'vec4<f32>',
    },
  });
}

/** Обновляет UniformGroup стиля на месте (без аллокаций). */
export function syncStyleUniformGroup(
  group: UniformGroup,
  config: RenderStyleConfig,
  texWidth?: number,
  texHeight?: number,
): void {
  const shadow = group.uniforms.uShadowShift as Float32Array;
  shadow[0] = config.shadowTint[0];
  shadow[1] = config.shadowTint[1];
  shadow[2] = config.shadowTint[2];
  shadow[3] = config.shadowShiftStrength;

  const hi = group.uniforms.uHighlightShift as Float32Array;
  hi[0] = config.highlightTint[0];
  hi[1] = config.highlightTint[1];
  hi[2] = config.highlightTint[2];
  hi[3] = config.highlightShiftStrength;

  const dither = group.uniforms.uDitherParams as Float32Array;
  dither[0] = config.ditherStrength;
  dither[1] = config.quantizeSteps;
  dither[2] = config.quantizeBlend;
  dither[3] = config.contrast;

  const haze = group.uniforms.uHeightHaze as Float32Array;
  haze[0] = config.heightHazeColor[0];
  haze[1] = config.heightHazeColor[1];
  haze[2] = config.heightHazeColor[2];
  haze[3] = config.heightHazeStrength;

  const aux = group.uniforms.uStyleAux as Float32Array;
  aux[0] = config.topEdgeLift;
  if (texWidth !== undefined) aux[1] = Math.max(1, texWidth);
  if (texHeight !== undefined) aux[2] = Math.max(1, texHeight);

  group.update();
}
