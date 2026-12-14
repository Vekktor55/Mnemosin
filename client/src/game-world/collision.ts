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
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
}

interface CollisionWorldInternal {
  readonly bounds: ClientCollisionWorld['bounds'];
  readonly walkableCells: ReadonlySet<string>;
  readonly segments: readonly CollisionSegment[];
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

/** Общая граница двух соседних клеток — НЕ отрезок между их центрами. */
function boundaryBetween(a: ClientCell, b: ClientCell): Omit<CollisionSegment, 'id'> {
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

/** Точный порт серверной compileHotWorldGeometry. */
function compileCollisionWorld(world: ClientCollisionWorld): CollisionWorldInternal {
  const { bounds } = world;
  const walkableCells = new Set(world.cells.filter((cell) => cell.walkable).map((cell) => cellKey(cell.gx, cell.gy)));
  const segments = new Map<string, CollisionSegment>();

  const addSegment = (segment: Omit<CollisionSegment, 'id'>): void => {
    const forward = `${segment.ax},${segment.ay}`;
    const backward = `${segment.bx},${segment.by}`;
    const id = forward < backward ? `${forward}|${backward}` : `${backward}|${forward}`;
    segments.set(id, { id, ...segment });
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

  return {
    bounds: { ...bounds },
    walkableCells,
    segments: [...segments.values()].sort((a, b) => a.id.localeCompare(b.id)),
  };
}

function internalFor(world: ClientCollisionWorld): CollisionWorldInternal {
  const cached = internalCache.get(world);
  if (cached !== undefined) return cached;
  const compiled = compileCollisionWorld(world);
  internalCache.set(world, compiled);
  return compiled;
}

function distanceSquaredToSegment(position: WorldPosition, segment: CollisionSegment): number {
  const sx = segment.bx - segment.ax;
  const sy = segment.by - segment.ay;
  const lengthSquared = sx * sx + sy * sy;
  const projection =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((position.x - segment.ax) * sx + (position.y - segment.ay) * sy) / lengthSquared));
  const dx = position.x - (segment.ax + sx * projection);
  const dy = position.y - (segment.ay + sy * projection);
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
  return geometry.segments.every((segment) => distanceSquaredToSegment(position, segment) >= allowedSquared);
}

function dot(a: WorldPosition, b: WorldPosition): number {
  return a.x * b.x + a.y * b.y;
}

function normalise(x: number, y: number, fallback: WorldPosition): WorldPosition {
  const length = Math.hypot(x, y);
  return length === 0 ? fallback : { x: x / length, y: y / length };
}

function closestPoint(position: WorldPosition, segment: CollisionSegment): WorldPosition {
  const sx = segment.bx - segment.ax;
  const sy = segment.by - segment.ay;
  const lengthSquared = sx * sx + sy * sy;
  const projection =
    lengthSquared === 0
      ? 0
      : Math.max(0, Math.min(1, ((position.x - segment.ax) * sx + (position.y - segment.ay) * sy) / lengthSquared));
  return { x: segment.ax + sx * projection, y: segment.ay + sy * projection };
}

/** Ray versus capsule: две стороны отрезка и два круглых endpoint (косяки). */
function sweepCircleAgainstSegment(
  position: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  segment: CollisionSegment,
): CollisionHit | null {
  const sx = segment.bx - segment.ax;
  const sy = segment.by - segment.ay;
  const segmentLength = Math.hypot(sx, sy);
  if (segmentLength === 0) return null;

  const closest = closestPoint(position, segment);
  const startDx = position.x - closest.x;
  const startDy = position.y - closest.y;
  const startDistanceSquared = startDx * startDx + startDy * startDy;
  const radiusSquared = radius * radius;
  const oppositeMotion = normalise(-displacement.x, -displacement.y, { x: 1, y: 0 });
  const startNormal = normalise(startDx, startDy, oppositeMotion);
  const penetrationDistance = Math.max(0, radius - epsilon);

  if (startDistanceSquared < penetrationDistance * penetrationDistance) {
    return { time: 0, normal: startNormal };
  }
  if (startDistanceSquared <= radiusSquared + epsilon && dot(displacement, startNormal) < 0) {
    return { time: 0, normal: startNormal };
  }

  let earliest: CollisionHit | null = null;
  const consider = (time: number, normal: WorldPosition): void => {
    if (time < 0 || time > 1 || dot(displacement, normal) >= 0) return;
    if (earliest === null || time < earliest.time) earliest = { time, normal };
  };

  const tangent = { x: sx / segmentLength, y: sy / segmentLength };
  const normal = { x: -tangent.y, y: tangent.x };
  const relative = { x: position.x - segment.ax, y: position.y - segment.ay };
  const signedDistance = dot(relative, normal);
  const along = dot(relative, tangent);
  const normalSpeed = dot(displacement, normal);
  const tangentSpeed = dot(displacement, tangent);

  if (normalSpeed !== 0) {
    for (const side of [-1, 1] as const) {
      if (side * normalSpeed >= 0) continue;
      const time = (side * radius - signedDistance) / normalSpeed;
      const projected = along + time * tangentSpeed;
      if (projected >= 0 && projected <= segmentLength) {
        consider(time, { x: normal.x * side, y: normal.y * side });
      }
    }
  }

  const displacementSquared = dot(displacement, displacement);
  if (displacementSquared > 0) {
    for (const endpoint of [
      { x: segment.ax, y: segment.ay },
      { x: segment.bx, y: segment.by },
    ]) {
      const relativeX = position.x - endpoint.x;
      const relativeY = position.y - endpoint.y;
      const b = relativeX * displacement.x + relativeY * displacement.y;
      const c = relativeX * relativeX + relativeY * relativeY - radiusSquared;
      const discriminant = b * b - displacementSquared * c;
      if (discriminant < -epsilon) continue;
      const root = Math.sqrt(Math.max(0, discriminant));
      const time = c > 0 ? c / (-b + root) : (-b - root) / displacementSquared;
      const hitX = position.x + displacement.x * time - endpoint.x;
      const hitY = position.y + displacement.y * time - endpoint.y;
      consider(time, normalise(hitX, hitY, oppositeMotion));
    }
  }

  return earliest;
}

function earliestCollision(
  position: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: CollisionWorldInternal,
): CollisionHit | null {
  let earliest: CollisionHit | null = null;
  for (const segment of geometry.segments) {
    const hit = sweepCircleAgainstSegment(position, displacement, radius, epsilon, segment);
    if (hit !== null && (earliest === null || hit.time < earliest.time)) earliest = hit;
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
  const portal = world.portals.find((candidate) => candidate.portalId === portalId);
  if (portal === undefined) return;
  portal.state = state;
  setCollisionWorld(world);
}

/** Получает текущий мир коллизий (для тестов и prediction). */
export function getCollisionWorld(): ClientCollisionWorld | null {
  return currentWorld;
}
