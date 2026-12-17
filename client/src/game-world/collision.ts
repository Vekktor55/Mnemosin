/**
 * Клиентский модуль коллизий (PROTOTYPE-ONLY).
 *
 * Точный порт серверных `compileHotWorldGeometry`, `isCirclePositionFree` и
 * `moveCircleWithCollisions` для предсказания. Core не импортируется: клиент
 * использует только типы contracts и данные FloorManifest.
 *
 * Клиентский круг на epsilon шире серверного: предсказание останавливается
 * чуть раньше authoritative runtime, а не заходит внутрь его препятствий.
 */
import type { WorldPosition } from '@mnemosin/contracts';
import { CLIENT_MOVEMENT_CONFIG } from './movement/movement-config.js';

export const COLLISION_RADIUS = CLIENT_MOVEMENT_CONFIG.playerRadius;
export const COLLISION_EPSILON = 1e-4;
export const CLIENT_EFFECTIVE_RADIUS = COLLISION_RADIUS + COLLISION_EPSILON;

interface ClientCell {
  readonly gx: number;
  readonly gy: number;
}

type PortalState = 'open' | 'closed' | 'locked';

/** Конфиг мира для коллизий (загружается из FloorManifest). */
export interface ClientCollisionWorld {
  readonly bounds: {
    readonly minGx: number;
    readonly minGy: number;
    readonly maxGx: number;
    readonly maxGy: number;
  };
  readonly cells: ReadonlyArray<
    ClientCell & {
      readonly walkable: boolean;
      readonly blocksVision?: boolean | undefined;
    }
  >;
  readonly edges: ReadonlyArray<{
    readonly from: ClientCell;
    readonly to: ClientCell;
    readonly blocksMovement: boolean;
    readonly blocksVision?: boolean | undefined;
    readonly portalId?: string | undefined;
  }>;
  readonly portals: ReadonlyArray<{
    readonly portalId: string;
    readonly kind: 'door' | 'passage' | 'airlock';
    readonly cells: readonly [ClientCell, ClientCell];
    readonly stateObjectId?: string | undefined;
    readonly initialState?: PortalState | undefined;
    /** Текущее состояние двери (обновляется из scene:delta). */
    state?: PortalState | undefined;
  }>;
}

interface CollisionSegment {
  readonly id: string;
  readonly index: number;
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
  readonly sx: number;
  readonly sy: number;
  readonly length: number;
  readonly lengthSq: number;
  readonly tx: number;
  readonly ty: number;
  readonly nx: number;
  readonly ny: number;
}

interface CollisionWorldInternal {
  readonly bounds: ClientCollisionWorld['bounds'];
  readonly walkableCells: ReadonlySet<string>;
  readonly segments: readonly CollisionSegment[];
  readonly gridMinX: number;
  readonly gridMinY: number;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly cellBuckets: readonly (readonly CollisionSegment[] | undefined)[];
  readonly visitStamps: Int32Array;
  visitCounter: number;
}

interface CollisionHit {
  readonly time: number;
  readonly normal: WorldPosition;
}

const internalCache = new WeakMap<ClientCollisionWorld, CollisionWorldInternal>();
let currentWorld: ClientCollisionWorld | null = null;

function cellKey(cell: ClientCell): string;
function cellKey(gx: number, gy: number): string;
function cellKey(cellOrGx: ClientCell | number, gy?: number): string {
  return typeof cellOrGx === 'number' ? `${cellOrGx},${String(gy)}` : `${cellOrGx.gx},${cellOrGx.gy}`;
}

function compareCells(a: ClientCell, b: ClientCell): number {
  return a.gy - b.gy || a.gx - b.gx;
}

function orderedCells(a: ClientCell, b: ClientCell): readonly [ClientCell, ClientCell] {
  return compareCells(a, b) <= 0 ? [a, b] : [b, a];
}

interface RawSegment {
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
}

/** Общая граница двух соседних клеток — НЕ отрезок между их центрами. */
function boundaryBetween(a: ClientCell, b: ClientCell): RawSegment {
  if (a.gx === b.gx && Math.abs(a.gy - b.gy) === 1) {
    const y = Math.max(a.gy, b.gy);
    return { ax: a.gx, ay: y, bx: a.gx + 1, by: y };
  }
  if (a.gy === b.gy && Math.abs(a.gx - b.gx) === 1) {
    const x = Math.max(a.gx, b.gx);
    return { ax: x, ay: a.gy, bx: x, by: a.gy + 1 };
  }
  throw new Error(`Client collision: клетки (${cellKey(a)}) и (${cellKey(b)}) не являются соседями`);
}

function resolvePortalState(portal: ClientCollisionWorld['portals'][number]): PortalState {
  if (portal.state !== undefined) return portal.state;
  if (portal.initialState !== undefined) return portal.initialState;
  if (portal.kind === 'passage') return 'open';
  throw new Error(`Client collision: door «${portal.portalId}» не имеет initialState`);
}

/** Точный порт серверной compileHotWorldGeometry + пространственная сетка для быстрого broadphase. */
function compileCollisionWorld(world: ClientCollisionWorld): CollisionWorldInternal {
  const { bounds } = world;
  const walkableCells = new Set(world.cells.filter((cell) => cell.walkable).map((cell) => cellKey(cell.gx, cell.gy)));
  const rawSegments = new Map<string, { readonly id: string } & RawSegment>();

  const addSegment = (segment: RawSegment): void => {
    const forward = `${segment.ax},${segment.ay}`;
    const backward = `${segment.bx},${segment.by}`;
    const id = forward < backward ? `${forward}|${backward}` : `${backward}|${forward}`;
    rawSegments.set(id, { id, ...segment });
  };
  const addCellBoundary = (gx: number, gy: number): void => {
    addSegment({ ax: gx, ay: gy, bx: gx + 1, by: gy });
    addSegment({ ax: gx + 1, ay: gy, bx: gx + 1, by: gy + 1 });
    addSegment({ ax: gx + 1, ay: gy + 1, bx: gx, by: gy + 1 });
    addSegment({ ax: gx, ay: gy + 1, bx: gx, by: gy });
  };

  // Отсутствующие и непроходимые клетки — solid.
  for (let gy = bounds.minGy; gy <= bounds.maxGy; gy += 1) {
    for (let gx = bounds.minGx; gx <= bounds.maxGx; gx += 1) {
      if (!walkableCells.has(cellKey(gx, gy))) addCellBoundary(gx, gy);
    }
  }

  addSegment({ ax: bounds.minGx, ay: bounds.minGy, bx: bounds.maxGx + 1, by: bounds.minGy });
  addSegment({ ax: bounds.maxGx + 1, ay: bounds.minGy, bx: bounds.maxGx + 1, by: bounds.maxGy + 1 });
  addSegment({ ax: bounds.maxGx + 1, ay: bounds.maxGy + 1, bx: bounds.minGx, by: bounds.maxGy + 1 });
  addSegment({ ax: bounds.minGx, ay: bounds.maxGy + 1, bx: bounds.minGx, by: bounds.minGy });

  const portalStates = new Map<string, PortalState>();
  for (const portal of [...world.portals].sort((a, b) => a.portalId.localeCompare(b.portalId))) {
    portalStates.set(portal.portalId, resolvePortalState(portal));
  }

  const referencedPortals = new Set<string>();
  const edges = [...world.edges].sort((a, b) => {
    const [aa, ab] = orderedCells(a.from, a.to);
    const [ba, bb] = orderedCells(b.from, b.to);
    return cellKey(aa).localeCompare(cellKey(ba)) || cellKey(ab).localeCompare(cellKey(bb));
  });
  for (const edge of edges) {
    if (edge.portalId !== undefined) {
      referencedPortals.add(edge.portalId);
      const state = portalStates.get(edge.portalId);
      if (state === undefined) throw new Error(`Client collision: неизвестный portal «${edge.portalId}»`);
      // Открытая дверь заменяет blocksMovement связанного edge и открывает проход.
      if (state !== 'open') addSegment(boundaryBetween(edge.from, edge.to));
    } else if (edge.blocksMovement) {
      addSegment(boundaryBetween(edge.from, edge.to));
    }
  }

  for (const portal of world.portals) {
    if (!referencedPortals.has(portal.portalId) && portalStates.get(portal.portalId) !== 'open') {
      addSegment(boundaryBetween(portal.cells[0], portal.cells[1]));
    }
  }

  const sortedRaw = [...rawSegments.values()].sort((a, b) => a.id.localeCompare(b.id));
  const compiledSegments: CollisionSegment[] = new Array(sortedRaw.length);
  for (let i = 0; i < sortedRaw.length; i += 1) {
    const s = sortedRaw[i]!;
    const sx = s.bx - s.ax;
    const sy = s.by - s.ay;
    const lengthSq = sx * sx + sy * sy;
    const length = Math.sqrt(lengthSq);
    const tx = length > 0 ? sx / length : 0;
    const ty = length > 0 ? sy / length : 0;
    compiledSegments[i] = {
      id: s.id,
      index: i,
      ax: s.ax,
      ay: s.ay,
      bx: s.bx,
      by: s.by,
      minX: Math.min(s.ax, s.bx),
      minY: Math.min(s.ay, s.by),
      maxX: Math.max(s.ax, s.bx),
      maxY: Math.max(s.ay, s.by),
      sx,
      sy,
      length,
      lengthSq,
      tx,
      ty,
      nx: -ty,
      ny: tx,
    };
  }

  const gridMinX = bounds.minGx - 1;
  const gridMinY = bounds.minGy - 1;
  const gridWidth = Math.max(1, bounds.maxGx - bounds.minGx + 3);
  const gridHeight = Math.max(1, bounds.maxGy - bounds.minGy + 3);
  const buckets: (CollisionSegment[] | undefined)[] = new Array(gridWidth * gridHeight);

  for (let i = 0; i < compiledSegments.length; i += 1) {
    const seg = compiledSegments[i]!;
    const cMinX = Math.max(0, Math.min(gridWidth - 1, Math.floor(seg.minX) - gridMinX));
    const cMaxX = Math.max(0, Math.min(gridWidth - 1, Math.floor(seg.maxX) - gridMinX));
    const cMinY = Math.max(0, Math.min(gridHeight - 1, Math.floor(seg.minY) - gridMinY));
    const cMaxY = Math.max(0, Math.min(gridHeight - 1, Math.floor(seg.maxY) - gridMinY));
    for (let cy = cMinY; cy <= cMaxY; cy += 1) {
      const rowOffset = cy * gridWidth;
      for (let cx = cMinX; cx <= cMaxX; cx += 1) {
        const idx = rowOffset + cx;
        let list = buckets[idx];
        if (list === undefined) {
          list = [];
          buckets[idx] = list;
        }
        list.push(seg);
      }
    }
  }

  return {
    bounds: { ...bounds },
    walkableCells,
    segments: compiledSegments,
    gridMinX,
    gridMinY,
    gridWidth,
    gridHeight,
    cellBuckets: buckets,
    visitStamps: new Int32Array(compiledSegments.length),
    visitCounter: 0,
  };
}

function internalFor(world: ClientCollisionWorld): CollisionWorldInternal {
  const cached = internalCache.get(world);
  if (cached !== undefined) return cached;
  const compiled = compileCollisionWorld(world);
  internalCache.set(world, compiled);
  return compiled;
}

function distanceSquaredToSegment(px: number, py: number, segment: CollisionSegment): number {
  const projection =
    segment.lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - segment.ax) * segment.sx + (py - segment.ay) * segment.sy) / segment.lengthSq));
  const dx = px - (segment.ax + segment.sx * projection);
  const dy = py - (segment.ay + segment.sy * projection);
  return dx * dx + dy * dy;
}

/** Точный порт серверной isCirclePositionFree: центр круга и все отрезки, без углов квадрата. */
export function isClientCirclePositionFree(
  position: WorldPosition,
  radius: number,
  world: ClientCollisionWorld,
): boolean {
  return isCirclePositionFree(position, radius, COLLISION_EPSILON, internalFor(world));
}

function isCirclePositionFree(
  position: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: CollisionWorldInternal,
): boolean {
  const { bounds } = geometry;
  if (
    position.x < bounds.minGx ||
    position.x >= bounds.maxGx + 1 ||
    position.y < bounds.minGy ||
    position.y >= bounds.maxGy + 1 ||
    !geometry.walkableCells.has(cellKey(Math.floor(position.x), Math.floor(position.y)))
  ) {
    return false;
  }
  const allowedDistance = Math.max(0, radius - epsilon);
  const allowedSquared = allowedDistance * allowedDistance;
  const px = position.x;
  const py = position.y;
  const pad = radius + epsilon;
  const cMinX = Math.max(0, Math.min(geometry.gridWidth - 1, Math.floor(px - pad) - geometry.gridMinX));
  const cMaxX = Math.max(0, Math.min(geometry.gridWidth - 1, Math.floor(px + pad) - geometry.gridMinX));
  const cMinY = Math.max(0, Math.min(geometry.gridHeight - 1, Math.floor(py - pad) - geometry.gridMinY));
  const cMaxY = Math.max(0, Math.min(geometry.gridHeight - 1, Math.floor(py + pad) - geometry.gridMinY));

  const stamp = nextVisitStamp(geometry);
  const stamps = geometry.visitStamps;
  for (let cy = cMinY; cy <= cMaxY; cy += 1) {
    const rowOffset = cy * geometry.gridWidth;
    for (let cx = cMinX; cx <= cMaxX; cx += 1) {
      const bucket = geometry.cellBuckets[rowOffset + cx];
      if (bucket === undefined) continue;
      for (let i = 0; i < bucket.length; i += 1) {
        const segment = bucket[i]!;
        if (stamps[segment.index] === stamp) continue;
        stamps[segment.index] = stamp;
        if (distanceSquaredToSegment(px, py, segment) < allowedSquared) return false;
      }
    }
  }
  return true;
}

function nextVisitStamp(geometry: CollisionWorldInternal): number {
  let next = geometry.visitCounter + 1;
  if (next >= 0x7fffffff) {
    geometry.visitStamps.fill(0);
    next = 1;
  }
  geometry.visitCounter = next;
  return next;
}

function dot(a: WorldPosition, b: WorldPosition): number {
  return a.x * b.x + a.y * b.y;
}

/** Ray versus capsule: две стороны отрезка и два круглых endpoint (косяки), без лишних аллокаций. */
function sweepCircleAgainstSegment(
  px: number,
  py: number,
  dx: number,
  dy: number,
  dispSq: number,
  oppX: number,
  oppY: number,
  radius: number,
  radiusSquared: number,
  penetrationSquared: number,
  epsilon: number,
  segment: CollisionSegment,
): CollisionHit | null {
  if (segment.length === 0) return null;

  const proj =
    segment.lengthSq === 0
      ? 0
      : Math.max(0, Math.min(1, ((px - segment.ax) * segment.sx + (py - segment.ay) * segment.sy) / segment.lengthSq));
  const startDx = px - (segment.ax + segment.sx * proj);
  const startDy = py - (segment.ay + segment.sy * proj);
  const startDistanceSquared = startDx * startDx + startDy * startDy;

  if (startDistanceSquared < penetrationSquared || startDistanceSquared <= radiusSquared + epsilon) {
    const startLen = Math.hypot(startDx, startDy);
    const snx = startLen === 0 ? oppX : startDx / startLen;
    const sny = startLen === 0 ? oppY : startDy / startLen;
    if (startDistanceSquared < penetrationSquared) {
      return { time: 0, normal: { x: snx, y: sny } };
    }
    if (dx * snx + dy * sny < 0) {
      return { time: 0, normal: { x: snx, y: sny } };
    }
  }

  let bestTime = 2;
  let bestNx = 0;
  let bestNy = 0;

  const relX = px - segment.ax;
  const relY = py - segment.ay;
  const signedDistance = relX * segment.nx + relY * segment.ny;
  const along = relX * segment.tx + relY * segment.ty;
  const normalSpeed = dx * segment.nx + dy * segment.ny;
  const tangentSpeed = dx * segment.tx + dy * segment.ty;

  if (normalSpeed !== 0) {
    const side = normalSpeed > 0 ? -1 : 1;
    const time = (side * radius - signedDistance) / normalSpeed;
    if (time >= 0 && time <= 1 && time < bestTime) {
      const projected = along + time * tangentSpeed;
      if (projected >= 0 && projected <= segment.length) {
        const nx = segment.nx * side;
        const ny = segment.ny * side;
        if (dx * nx + dy * ny < 0) {
          bestTime = time;
          bestNx = nx;
          bestNy = ny;
        }
      }
    }
  }

  if (dispSq > 0) {
    for (let ep = 0; ep < 2; ep += 1) {
      const ex = ep === 0 ? segment.ax : segment.bx;
      const ey = ep === 0 ? segment.ay : segment.by;
      const relativeX = px - ex;
      const relativeY = py - ey;
      const b = relativeX * dx + relativeY * dy;
      const c = relativeX * relativeX + relativeY * relativeY - radiusSquared;
      const discriminant = b * b - dispSq * c;
      if (discriminant < -epsilon) continue;
      const root = Math.sqrt(Math.max(0, discriminant));
      const time = c > 0 ? c / (-b + root) : (-b - root) / dispSq;
      if (time < 0 || time > 1 || time >= bestTime) continue;
      const hitX = px + dx * time - ex;
      const hitY = py + dy * time - ey;
      const hitLen = Math.hypot(hitX, hitY);
      const nx = hitLen === 0 ? oppX : hitX / hitLen;
      const ny = hitLen === 0 ? oppY : hitY / hitLen;
      if (dx * nx + dy * ny < 0) {
        bestTime = time;
        bestNx = nx;
        bestNy = ny;
      }
    }
  }

  return bestTime <= 1 ? { time: bestTime, normal: { x: bestNx, y: bestNy } } : null;
}

function earliestCollision(
  position: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: CollisionWorldInternal,
): CollisionHit | null {
  const px = position.x;
  const py = position.y;
  const dx = displacement.x;
  const dy = displacement.y;
  const dispSq = dx * dx + dy * dy;
  const dispLen = Math.sqrt(dispSq);
  const oppX = dispLen === 0 ? 1 : -dx / dispLen;
  const oppY = dispLen === 0 ? 0 : -dy / dispLen;
  const radiusSquared = radius * radius;
  const penetrationDistance = Math.max(0, radius - epsilon);
  const penetrationSquared = penetrationDistance * penetrationDistance;

  const pad = radius + epsilon;
  const sweepMinX = Math.min(px, px + dx) - pad;
  const sweepMaxX = Math.max(px, px + dx) + pad;
  const sweepMinY = Math.min(py, py + dy) - pad;
  const sweepMaxY = Math.max(py, py + dy) + pad;

  const cMinX = Math.max(0, Math.min(geometry.gridWidth - 1, Math.floor(sweepMinX) - geometry.gridMinX));
  const cMaxX = Math.max(0, Math.min(geometry.gridWidth - 1, Math.floor(sweepMaxX) - geometry.gridMinX));
  const cMinY = Math.max(0, Math.min(geometry.gridHeight - 1, Math.floor(sweepMinY) - geometry.gridMinY));
  const cMaxY = Math.max(0, Math.min(geometry.gridHeight - 1, Math.floor(sweepMaxY) - geometry.gridMinY));

  const stamp = nextVisitStamp(geometry);
  const stamps = geometry.visitStamps;
  let earliest: CollisionHit | null = null;
  let earliestIndex = Number.MAX_SAFE_INTEGER;

  for (let cy = cMinY; cy <= cMaxY; cy += 1) {
    const rowOffset = cy * geometry.gridWidth;
    for (let cx = cMinX; cx <= cMaxX; cx += 1) {
      const bucket = geometry.cellBuckets[rowOffset + cx];
      if (bucket === undefined) continue;
      for (let i = 0; i < bucket.length; i += 1) {
        const segment = bucket[i]!;
        if (stamps[segment.index] === stamp) continue;
        stamps[segment.index] = stamp;
        if (
          segment.maxX < sweepMinX ||
          segment.minX > sweepMaxX ||
          segment.maxY < sweepMinY ||
          segment.minY > sweepMaxY
        ) {
          continue;
        }
        const hit = sweepCircleAgainstSegment(
          px,
          py,
          dx,
          dy,
          dispSq,
          oppX,
          oppY,
          radius,
          radiusSquared,
          penetrationSquared,
          epsilon,
          segment,
        );
        if (
          hit !== null &&
          (earliest === null ||
            hit.time < earliest.time ||
            (hit.time === earliest.time && segment.index < earliestIndex))
        ) {
          earliest = hit;
          earliestIndex = segment.index;
        }
      }
    }
  }
  return earliest;
}

/** Точный порт серверного continuous swept-circle + sliding (до восьми контактов). */
function moveCircleWithCollisions(
  start: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: CollisionWorldInternal,
): { readonly position: WorldPosition; readonly collided: boolean; readonly normal: WorldPosition | null } {
  let position = { ...start };
  let remaining = { ...displacement };
  let collided = false;
  let firstNormal: WorldPosition | null = null;

  for (let iteration = 0; iteration < 8; iteration += 1) {
    if (remaining.x === 0 && remaining.y === 0) break;
    const hit = earliestCollision(position, remaining, radius, epsilon, geometry);
    if (hit === null) {
      position = { x: position.x + remaining.x, y: position.y + remaining.y };
      remaining = { x: 0, y: 0 };
      break;
    }

    collided = true;
    if (firstNormal === null) firstNormal = hit.normal;
    const remainingLength = Math.hypot(remaining.x, remaining.y);
    const travelTime = Math.max(0, hit.time - epsilon / Math.max(remainingLength, epsilon));
    position = {
      x: position.x + remaining.x * travelTime,
      y: position.y + remaining.y * travelTime,
    };
    remaining = { x: remaining.x * (1 - travelTime), y: remaining.y * (1 - travelTime) };
    const inward = dot(remaining, hit.normal);
    if (inward < 0) {
      remaining = { x: remaining.x - hit.normal.x * inward, y: remaining.y - hit.normal.y * inward };
    }
  }

  return { position, collided, normal: firstNormal };
}

/**
 * Разрешение предсказанного движения той же swept-circle математикой, что и на сервере.
 *
 * `normal` — нормаль ПЕРВОГО контакта (наружу от препятствия): по ней клиент
 * гасит компоненту скорости, направленную в стену, точно как сервер.
 */
export function resolveClientMovement(
  fromX: number,
  fromY: number,
  dx: number,
  dy: number,
  radius: number,
  world: ClientCollisionWorld | null,
): { readonly x: number; readonly y: number; readonly hit: boolean; readonly normal: WorldPosition | null } {
  if (world === null || (dx === 0 && dy === 0)) {
    return { x: fromX + dx, y: fromY + dy, hit: false, normal: null };
  }

  const geometry = internalFor(world);
  const effectiveRadius = radius + COLLISION_EPSILON;
  // Как и в серверном tick, не отклоняем стартовую точку через isCirclePositionFree:
  // касание стены допустимо, а движение от неё должно оставаться свободным.
  const result = moveCircleWithCollisions(
    { x: fromX, y: fromY },
    { x: dx, y: dy },
    effectiveRadius,
    COLLISION_EPSILON,
    geometry,
  );
  return { x: result.position.x, y: result.position.y, hit: result.collided, normal: result.normal };
}

export function setCollisionWorld(world: ClientCollisionWorld): void {
  internalCache.set(world, compileCollisionWorld(world));
  currentWorld = world;
}

/** Устанавливает состояние портала и пересобирает только затронутый мир. */
export function updatePortalState(portalId: string, state: PortalState): void {
  const world = currentWorld;
  if (world === null) return;
  const portal = world.portals.find(
    (candidate) => candidate.portalId === portalId || candidate.stateObjectId === portalId,
  );
  if (portal === undefined) return;
  portal.state = state;
  setCollisionWorld(world);
}

/** Получает текущий мир коллизий (для тестов и prediction). */
export function getCollisionWorld(): ClientCollisionWorld | null {
  return currentWorld;
}
