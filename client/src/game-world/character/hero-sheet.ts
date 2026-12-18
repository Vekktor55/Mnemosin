/**
 * Загрузка 4- или 8-направленного спрайт-листа персонажа.
 *
 * Лист состоит из PNG-атласа (`hero-sheet.png`) и манифеста (`hero-sheet.json`):
 * размер кадра, сетка, порядок `directions` и клипы `idle_<dir>` / `walk_<dir>`
 * с точками контакта ног (`frameAnchors`) для каждого кадра.
 *
 * Парсер написан вручную (без zod): клиент не тянет дополнительных зависимостей,
 * а контракт манифеста проверяется fail-fast с понятным сообщением.
 */
import {
  CHARACTER_DIRECTIONS_4,
  CHARACTER_DIRECTIONS_8,
  type CharacterClipDefinition,
  type CharacterDirection,
  type CharacterFrameAnchor,
  type CharacterSheetDefinition,
} from './character-animator.js';

export const HERO_SHEET_IMAGE_URL = '/characters/hero-sheet.png';
export const HERO_SHEET_MANIFEST_URL = '/characters/hero-sheet.json';

export interface HeroSheetManifest extends CharacterSheetDefinition {
  /** Число колонок в атласе (если объявлено). */
  readonly columns?: number;
  /** Число строк в атласе (если объявлено). */
  readonly rows?: number;
  /** Имя PNG-атласа рядом с манифестом. */
  readonly image?: string;
  /** Совместимый по сетке атлас нормалей (если отсутствует — не загружается). */
  readonly normalMap?: string;
  /** Совместимый по сетке атлас AO (если отсутствует — не загружается). */
  readonly aoMap?: string;
}

function fail(message: string): never {
  throw new Error(`hero-sheet.json: ${message}`);
}

function asObject(value: unknown, path: string): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    fail(`${path} должен быть объектом`);
  }
  return value as Record<string, unknown>;
}

function asNumber(value: unknown, path: string): number {
  if (typeof value !== 'number' || !Number.isFinite(value)) fail(`${path} должен быть конечным числом`);
  return value;
}

function asPositiveInteger(value: unknown, path: string): number {
  const parsed = asNumber(value, path);
  if (!Number.isInteger(parsed) || parsed <= 0) fail(`${path} должен быть положительным целым числом`);
  return parsed;
}

function asNonNegativeInteger(value: unknown, path: string): number {
  const parsed = asNumber(value, path);
  if (!Number.isInteger(parsed) || parsed < 0) fail(`${path} должен быть неотрицательным целым числом`);
  return parsed;
}

function parseAnchor(value: unknown, path: string): CharacterFrameAnchor {
  const raw = asObject(value, path);
  return {
    x: asNumber(raw['x'], `${path}.x`),
    y: asNumber(raw['y'], `${path}.y`),
  };
}

function parseClip(value: unknown, path: string): CharacterClipDefinition {
  const raw = asObject(value, path);
  const anchorsRaw = raw['frameAnchors'];
  const frameAnchors: CharacterFrameAnchor[] = [];
  if (Array.isArray(anchorsRaw)) {
    anchorsRaw.forEach((entry, index) => {
      frameAnchors.push(parseAnchor(entry, `${path}.frameAnchors[${String(index)}]`));
    });
  }
  const loopRaw = raw['loop'];
  return {
    row: asNonNegativeInteger(raw['row'], `${path}.row`),
    frames: asPositiveInteger(raw['frames'], `${path}.frames`),
    fps: asNumber(raw['fps'], `${path}.fps`),
    loop: typeof loopRaw === 'boolean' ? loopRaw : true,
    frameAnchors,
  };
}

function parseDirections(value: unknown): readonly CharacterDirection[] | undefined {
  if (value === undefined) return undefined;
  if (!Array.isArray(value)) fail('directions должен быть массивом');
  const expected = value.length === CHARACTER_DIRECTIONS_8.length ? CHARACTER_DIRECTIONS_8 : CHARACTER_DIRECTIONS_4;
  if (value.length !== CHARACTER_DIRECTIONS_4.length && value.length !== CHARACTER_DIRECTIONS_8.length) {
    fail('directions должен содержать ровно 4 или 8 направлений');
  }
  const directions = value.map((entry, index) => {
    if (typeof entry !== 'string' || entry !== expected[index]) {
      fail(`directions[${String(index)}] не соответствует каноническому порядку направлений`);
    }
    return entry as CharacterDirection;
  });
  return directions;
}

/** Разбор манифеста спрайт-листа в строгую структуру для аниматора и рендера. */
export function parseHeroSheetManifest(raw: unknown): HeroSheetManifest {
  const manifest = asObject(raw, 'корень');
  const frameWidth = asPositiveInteger(manifest['frameWidth'], 'frameWidth');
  const frameHeight = asPositiveInteger(manifest['frameHeight'], 'frameHeight');
  const animationsRaw = asObject(manifest['animations'], 'animations');
  const animations: Record<string, CharacterClipDefinition> = {};
  for (const [key, value] of Object.entries(animationsRaw)) {
    animations[key] = parseClip(value, `animations.${key}`);
  }
  if (Object.keys(animations).length === 0) fail('animations не содержит ни одного клипа');

  const originRaw = manifest['originAnchor'];
  const originAnchor = originRaw === undefined ? { x: 0.5, y: 0.5 } : parseAnchor(originRaw, 'originAnchor');

  const columnsRaw = manifest['columns'];
  const rowsRaw = manifest['rows'];
  const imageRaw = manifest['image'];
  const normalMapRaw = manifest['normalMap'];
  const aoMapRaw = manifest['aoMap'];
  const directions = parseDirections(manifest['directions']);

  return {
    frameWidth,
    frameHeight,
    animations,
    originAnchor,
    ...(directions === undefined ? {} : { directions }),
    ...(columnsRaw === undefined ? {} : { columns: asPositiveInteger(columnsRaw, 'columns') }),
    ...(rowsRaw === undefined ? {} : { rows: asPositiveInteger(rowsRaw, 'rows') }),
    ...(typeof imageRaw === 'string' ? { image: imageRaw } : {}),
    ...(typeof normalMapRaw === 'string' && normalMapRaw.length > 0 ? { normalMap: normalMapRaw } : {}),
    ...(typeof aoMapRaw === 'string' && aoMapRaw.length > 0 ? { aoMap: aoMapRaw } : {}),
  };
}
