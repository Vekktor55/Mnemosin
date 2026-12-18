/**
 * Единый пространственный движок коллизий (клиент + сервер).
 *
 * Реализует:
 *  - компиляцию сетки проходимых клеток, рёбер и порталов в набор отрезков;
 *  - равномерную пространственную сетку `cellBuckets` (1×1 клетка) + `Int32Array`
 *    `visitStamps` для дедупликации без аллокаций;
 *  - AABB-отсечение и предвычисленные касательные/нормали отрезков;
 *  - continuous swept-circle + sliding (до 8 контактов) с бит-в-бит паритетом
 *    с детерминированным линейным проходом (tie-break по индексу сегмента).
 */
import type { WorldPosition } from '../transport/spatial.js';

export type CollisionPortalState = 'open' | 'closed' | 'locked';

export interface CollisionGridCell {
  readonly gx: number;
  readonly gy: number;
}

export interface CollisionBounds {
  readonly minGx: number;
  readonly minGy: number;
  readonly maxGx: number;
  readonly maxGy: number;
}

export interface CollisionWorldInput {
  readonly bounds: CollisionBounds;
  readonly cells: ReadonlyArray<CollisionGridCell & { readonly walkable: boolean }>;
  readonly edges: ReadonlyArray<{
    readonly from: CollisionGridCell;
    readonly to: CollisionGridCell;
    readonly blocksMovement: boolean;
    readonly portalId?: string | undefined;
  }>;
  readonly portals: ReadonlyArray<{
    readonly portalId: string;
    readonly kind: 'door' | 'passage' | 'airlock';
    readonly cells: readonly [CollisionGridCell, CollisionGridCell];
    readonly initialState?: CollisionPortalState | undefined;
    readonly state?: CollisionPortalState | undefined;
  }>;
}

export interface CollisionSegment {
  readonly id: string;
  readonly ax: number;
  readonly ay: number;
  readonly bx: number;
  readonly by: number;
  readonly sx: number;
  readonly sy: number;
  readonly length: number;
  readonly lengthSq: number;
  readonly tx: number;
  readonly ty: number;
  readonly nx: number;
  readonly ny: number;
  readonly minX: number;
  readonly minY: number;
  readonly maxX: number;
  readonly maxY: number;
}

export interface CompiledCollisionWorld {
  readonly bounds: CollisionBounds;
  readonly walkableCells: ReadonlySet<string>;
  readonly segments: readonly CollisionSegment[];
  readonly gridMinX: number;
  readonly gridMinY: number;
  readonly gridWidth: number;
  readonly gridHeight: number;
  readonly cellBuckets: readonly (readonly number[])[];
  readonly visitStamps: Int32Array;
  visitStamp: number;
}

export interface CollisionSweepHit {
  readonly time: number;
  readonly normal: WorldPosition;
}

export interface SweptCircleMovementResult {
  readonly position: WorldPosition;
  readonly collided: boolean;
  readonly normal: WorldPosition | null;
}

function cellKey(gx: number, gy: number): string {
  return `${gx},${gy}`;
}

function compareCells(a: CollisionGridCell, b: CollisionGridCell): number {
  return a.gy - b.gy || a.gx - b.gx;
}

function orderedCells(a: CollisionGridCell, b: CollisionGridCell): readonly [CollisionGridCell, CollisionGridCell] {
  return compareCells(a, b) <= 0 ? [a, b] : [b, a];
}

function boundaryBetween(
  a: CollisionGridCell,
  b: CollisionGridCell,
  errorPrefix: string,
): { readonly ax: number; readonly ay: number; readonly bx: number; readonly by: number } {
  if (a.gx === b.gx && Math.abs(a.gy - b.gy) === 1) {
    const y = Math.max(a.gy, b.gy);
    return { ax: a.gx, ay: y, bx: a.gx + 1, by: y };
  }
  if (a.gy === b.gy && Math.abs(a.gx - b.gx) === 1) {
    const x = Math.max(a.gx, b.gx);
    return { ax: x, ay: a.gy, bx: x, by: a.gy + 1 };
  }
  throw new Error(`${errorPrefix}: клетки (${cellKey(a.gx, a.gy)}) и (${cellKey(b.gx, b.gy)}) не являются соседями`);
}

function makeSegment(id: string, ax: number, ay: number, bx: number, by: number): CollisionSegment {
  const sx = bx - ax;
  const sy = by - ay;
  const lengthSq = sx * sx + sy * sy;
  const length = Math.sqrt(lengthSq);
  const invLen = length > 0 ? 1 / length : 0;
  const tx = sx * invLen;
  const ty = sy * invLen;
  return {
    id,
    ax,
    ay,
    bx,
    by,
    sx,
    sy,
    length,
    lengthSq,
    tx,
    ty,
    nx: -ty,
    ny: tx,
    minX: ax < bx ? ax : bx,
    minY: ay < by ? ay : by,
    maxX: ax > bx ? ax : bx,
    maxY: ay > by ? ay : by,
  };
}

export interface CompileCollisionOptions {
  readonly portalStates?: ReadonlyMap<string, CollisionPortalState>;
  readonly errorPrefix?: string;
}

/**
 * Компилирует описание мира в неизменяемый набор отрезков + пространственную сетку 1×1.
 */
export function compileCollisionWorld(
  world: CollisionWorldInput,
  options: CompileCollisionOptions = {},
): CompiledCollisionWorld {
  const prefix = options.errorPrefix ?? 'Collision';
  const { bounds } = world;
  const walkableCells = new Set<string>();
  for (const cell of world.cells) {
    if (cell.walkable) walkableCells.add(cellKey(cell.gx, cell.gy));
  }

  const segmentMap = new Map<string, { ax: number; ay: number; bx: number; by: number }>();
  const addSegment = (ax: number, ay: number, bx: number, by: number): void => {
    const forward = `${ax},${ay}`;
    const backward = `${bx},${by}`;
    const id = forward < backward ? `${forward}|${backward}` : `${backward}|${forward}`;
    segmentMap.set(id, { ax, ay, bx, by });
  };
  const addCellBoundary = (gx: number, gy: number): void => {
    addSegment(gx, gy, gx + 1, gy);
    addSegment(gx + 1, gy, gx + 1, gy + 1);
    addSegment(gx + 1, gy + 1, gx, gy + 1);
    addSegment(gx, gy + 1, gx, gy);
  };

  for (let gy = bounds.minGy; gy <= bounds.maxGy; gy += 1) {
    for (let gx = bounds.minGx; gx <= bounds.maxGx; gx += 1) {
      if (!walkableCells.has(cellKey(gx, gy))) addCellBoundary(gx, gy);
    }
  }

  addSegment(bounds.minGx, bounds.minGy, bounds.maxGx + 1, bounds.minGy);
  addSegment(bounds.maxGx + 1, bounds.minGy, bounds.maxGx + 1, bounds.maxGy + 1);
  addSegment(bounds.maxGx + 1, bounds.maxGy + 1, bounds.minGx, bounds.maxGy + 1);
  addSegment(bounds.minGx, bounds.maxGy + 1, bounds.minGx, bounds.minGy);

  const portalStates = new Map<string, CollisionPortalState>();
  for (const portal of [...world.portals].sort((a, b) => a.portalId.localeCompare(b.portalId))) {
    const override = options.portalStates?.get(portal.portalId);
    let resolved: CollisionPortalState;
    if (override !== undefined) resolved = override;
    else if (portal.state !== undefined) resolved = portal.state;
    else if (portal.initialState !== undefined) resolved = portal.initialState;
    else if (portal.kind === 'passage') resolved = 'open';
    else {
      throw new Error(
        `${prefix}: door «${portal.portalId}» не имеет initialState; передайте начальное runtime-состояние явно`,
      );
    }
    portalStates.set(portal.portalId, resolved);
  }

  const referencedPortals = new Set<string>();
  const edges = [...world.edges].sort((a, b) => {
    const [aa, ab] = orderedCells(a.from, a.to);
    const [ba, bb] = orderedCells(b.from, b.to);
    return (
      cellKey(aa.gx, aa.gy).localeCompare(cellKey(ba.gx, ba.gy)) ||
      cellKey(ab.gx, ab.gy).localeCompare(cellKey(bb.gx, bb.gy))
    );
  });
  for (const edge of edges) {
    if (edge.portalId !== undefined) {
      referencedPortals.add(edge.portalId);
      const state = portalStates.get(edge.portalId);
      if (state === undefined) throw new Error(`${prefix}: неизвестный portal «${edge.portalId}»`);
      if (state !== 'open') {
        const seg = boundaryBetween(edge.from, edge.to, prefix);
        addSegment(seg.ax, seg.ay, seg.bx, seg.by);
      }
    } else if (edge.blocksMovement) {
      const seg = boundaryBetween(edge.from, edge.to, prefix);
      addSegment(seg.ax, seg.ay, seg.bx, seg.by);
    }
  }

  for (const portal of world.portals) {
    if (!referencedPortals.has(portal.portalId) && portalStates.get(portal.portalId) !== 'open') {
      const seg = boundaryBetween(portal.cells[0], portal.cells[1], prefix);
      addSegment(seg.ax, seg.ay, seg.bx, seg.by);
    }
  }

  const sortedEntries = [...segmentMap.entries()].sort((a, b) => a[0].localeCompare(b[0]));
  const segments: CollisionSegment[] = sortedEntries.map(([id, s]) => makeSegment(id, s.ax, s.ay, s.bx, s.by));

  // Равномерная пространственная сетка с отступом 1 клетка по краям для граничных отрезков.
  const gridMinX = bounds.minGx - 1;
  const gridMinY = bounds.minGy - 1;
  const gridWidth = Math.max(1, bounds.maxGx - bounds.minGx + 4);
  const gridHeight = Math.max(1, bounds.maxGy - bounds.minGy + 4);
  const buckets: number[][] = Array.from({ length: gridWidth * gridHeight }, () => []);

  for (let idx = 0; idx < segments.length; idx += 1) {
    const seg = segments[idx]!;
    const minCx = Math.max(0, Math.min(gridWidth - 1, Math.floor(seg.minX) - gridMinX));
    const maxCx = Math.max(0, Math.min(gridWidth - 1, Math.floor(seg.maxX) - gridMinX));
    const minCy = Math.max(0, Math.min(gridHeight - 1, Math.floor(seg.minY) - gridMinY));
    const maxCy = Math.max(0, Math.min(gridHeight - 1, Math.floor(seg.maxY) - gridMinY));
    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const rowOffset = cy * gridWidth;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        buckets[rowOffset + cx]!.push(idx);
      }
    }
  }

  return {
    bounds: { ...bounds },
    walkableCells,
    segments,
    gridMinX,
    gridMinY,
    gridWidth,
    gridHeight,
    cellBuckets: buckets,
    visitStamps: new Int32Array(segments.length),
    visitStamp: 0,
  };
}

function nextStamp(geometry: CompiledCollisionWorld): number {
  let stamp = geometry.visitStamp + 1;
  if (stamp >= 0x7fffffff) {
    geometry.visitStamps.fill(0);
    stamp = 1;
  }
  geometry.visitStamp = stamp;
  return stamp;
}

export function distanceSquaredToCollisionSegment(
  px: number,
  py: number,
  segment: Pick<CollisionSegment, 'ax' | 'ay' | 'bx' | 'by'>,
): number {
  const sx = segment.bx - segment.ax;
  const sy = segment.by - segment.ay;
  const lengthSq = sx * sx + sy * sy;
  const projection =
    lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - segment.ax) * sx + (py - segment.ay) * sy) / lengthSq));
  const dx = px - (segment.ax + sx * projection);
  const dy = py - (segment.ay + sy * projection);
  return dx * dx + dy * dy;
}

/** Проверка начальной позиции через пространственную сетку (O(1) в среднем). */
export function isCircleFreeInWorld(
  position: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: CompiledCollisionWorld,
): boolean {
  const { bounds } = geometry;
  const px = position.x;
  const py = position.y;
  if (
    px < bounds.minGx ||
    px >= bounds.maxGx + 1 ||
    py < bounds.minGy ||
    py >= bounds.maxGy + 1 ||
    !geometry.walkableCells.has(cellKey(Math.floor(px), Math.floor(py)))
  ) {
    return false;
  }
  const allowedDistance = Math.max(0, radius - epsilon);
  const allowedSquared = allowedDistance * allowedDistance;
  const pad = radius + epsilon + 1e-6;
  const minCx = Math.max(0, Math.min(geometry.gridWidth - 1, Math.floor(px - pad) - geometry.gridMinX));
  const maxCx = Math.max(0, Math.min(geometry.gridWidth - 1, Math.floor(px + pad) - geometry.gridMinX));
  const minCy = Math.max(0, Math.min(geometry.gridHeight - 1, Math.floor(py - pad) - geometry.gridMinY));
  const maxCy = Math.max(0, Math.min(geometry.gridHeight - 1, Math.floor(py + pad) - geometry.gridMinY));

  const stamp = nextStamp(geometry);
  const stamps = geometry.visitStamps;
  const segments = geometry.segments;
  const buckets = geometry.cellBuckets;
  const gw = geometry.gridWidth;

  for (let cy = minCy; cy <= maxCy; cy += 1) {
    const rowOffset = cy * gw;
    for (let cx = minCx; cx <= maxCx; cx += 1) {
      const bucket = buckets[rowOffset + cx]!;
      for (let i = 0; i < bucket.length; i += 1) {
        const segIdx = bucket[i]!;
        if (stamps[segIdx] === stamp) continue;
        stamps[segIdx] = stamp;
        const seg = segments[segIdx]!;
        if (px + pad < seg.minX || px - pad > seg.maxX || py + pad < seg.minY || py - pad > seg.maxY) continue;
        const proj =
          seg.lengthSq === 0
            ? 0
            : Math.max(0, Math.min(1, ((px - seg.ax) * seg.sx + (py - seg.ay) * seg.sy) / seg.lengthSq));
        const dx = px - (seg.ax + seg.sx * proj);
        const dy = py - (seg.ay + seg.sy * proj);
        if (dx * dx + dy * dy < allowedSquared) return false;
      }
    }
  }
  return true;
}

// Переиспользуемый буфер результата sweep — 0 аллокаций в горячем цикле.
let outHitTime = 0;
let outHitNx = 0;
let outHitNy = 0;

/**
 * Ray versus capsule без промежуточных объектных аллокаций.
 * При попадании записывает результат в `outHitTime`, `outHitNx`, `outHitNy` и возвращает `true`.
 */
function sweepCircleSegmentFast(
  px: number,
  py: number,
  dx: number,
  dy: number,
  radius: number,
  radiusSq: number,
  penetrationSq: number,
  dispSq: number,
  oppX: number,
  oppY: number,
  epsilon: number,
  seg: CollisionSegment,
): boolean {
  if (seg.length === 0) return false;

  const proj =
    seg.lengthSq === 0 ? 0 : Math.max(0, Math.min(1, ((px - seg.ax) * seg.sx + (py - seg.ay) * seg.sy) / seg.lengthSq));
  const startDx = px - (seg.ax + seg.sx * proj);
  const startDy = py - (seg.ay + seg.sy * proj);
  const startDistSq = startDx * startDx + startDy * startDy;
  const startLen = Math.hypot(startDx, startDy);
  const snx = startLen === 0 ? oppX : startDx / startLen;
  const sny = startLen === 0 ? oppY : startDy / startLen;

  if (startDistSq < penetrationSq) {
    outHitTime = 0;
    outHitNx = snx;
    outHitNy = sny;
    return true;
  }
  if (startDistSq <= radiusSq + epsilon && dx * snx + dy * sny < 0) {
    outHitTime = 0;
    outHitNx = snx;
    outHitNy = sny;
    return true;
  }

  let hasHit = false;
  let bestTime = 2;
  let bestNx = 0;
  let bestNy = 0;

  const relX = px - seg.ax;
  const relY = py - seg.ay;
  const signedDist = relX * seg.nx + relY * seg.ny;
  const along = relX * seg.tx + relY * seg.ty;
  const normalSpeed = dx * seg.nx + dy * seg.ny;
  const tangentSpeed = dx * seg.tx + dy * seg.ty;

  if (normalSpeed !== 0) {
    // side = -1
    if (-normalSpeed < 0) {
      const time = (-radius - signedDist) / normalSpeed;
      if (time >= 0 && time <= 1) {
        const projected = along + time * tangentSpeed;
        if (projected >= 0 && projected <= seg.length) {
          const cnx = -seg.nx;
          const cny = -seg.ny;
          if (dx * cnx + dy * cny < 0 && (!hasHit || time < bestTime)) {
            hasHit = true;
            bestTime = time;
            bestNx = cnx;
            bestNy = cny;
          }
        }
      }
    }
    // side = +1
    if (normalSpeed < 0) {
      const time = (radius - signedDist) / normalSpeed;
      if (time >= 0 && time <= 1) {
        const projected = along + time * tangentSpeed;
        if (projected >= 0 && projected <= seg.length) {
          if (dx * seg.nx + dy * seg.ny < 0 && (!hasHit || time < bestTime)) {
            hasHit = true;
            bestTime = time;
            bestNx = seg.nx;
            bestNy = seg.ny;
          }
        }
      }
    }
  }

  if (dispSq > 0) {
    // Endpoint A
    {
      const rx = px - seg.ax;
      const ry = py - seg.ay;
      const b = rx * dx + ry * dy;
      const c = rx * rx + ry * ry - radiusSq;
      const disc = b * b - dispSq * c;
      if (disc >= -epsilon) {
        const root = Math.sqrt(disc > 0 ? disc : 0);
        const time = c > 0 ? c / (-b + root) : (-b - root) / dispSq;
        if (time >= 0 && time <= 1) {
          const hx = px + dx * time - seg.ax;
          const hy = py + dy * time - seg.ay;
          const hLen = Math.hypot(hx, hy);
          const hnx = hLen === 0 ? oppX : hx / hLen;
          const hny = hLen === 0 ? oppY : hy / hLen;
          if (dx * hnx + dy * hny < 0 && (!hasHit || time < bestTime)) {
            hasHit = true;
            bestTime = time;
            bestNx = hnx;
            bestNy = hny;
          }
        }
      }
    }
    // Endpoint B
    {
      const rx = px - seg.bx;
      const ry = py - seg.by;
      const b = rx * dx + ry * dy;
      const c = rx * rx + ry * ry - radiusSq;
      const disc = b * b - dispSq * c;
      if (disc >= -epsilon) {
        const root = Math.sqrt(disc > 0 ? disc : 0);
        const time = c > 0 ? c / (-b + root) : (-b - root) / dispSq;
        if (time >= 0 && time <= 1) {
          const hx = px + dx * time - seg.bx;
          const hy = py + dy * time - seg.by;
          const hLen = Math.hypot(hx, hy);
          const hnx = hLen === 0 ? oppX : hx / hLen;
          const hny = hLen === 0 ? oppY : hy / hLen;
          if (dx * hnx + dy * hny < 0 && (!hasHit || time < bestTime)) {
            hasHit = true;
            bestTime = time;
            bestNx = hnx;
            bestNy = hny;
          }
        }
      }
    }
  }

  if (!hasHit) return false;
  outHitTime = bestTime;
  outHitNx = bestNx;
  outHitNy = bestNy;
  return true;
}

/** Публичная обёртка ray vs capsule для unit-тестов одиночного сегмента. */
export function sweepCircleAgainstCollisionSegment(
  position: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  segment: Pick<CollisionSegment, 'id' | 'ax' | 'ay' | 'bx' | 'by'>,
): CollisionSweepHit | null {
  const full =
    'lengthSq' in segment
      ? (segment as CollisionSegment)
      : makeSegment(segment.id, segment.ax, segment.ay, segment.bx, segment.by);
  const dispSq = displacement.x * displacement.x + displacement.y * displacement.y;
  const dispLen = Math.sqrt(dispSq);
  const oppX = dispLen === 0 ? 1 : -displacement.x / dispLen;
  const oppY = dispLen === 0 ? 0 : -displacement.y / dispLen;
  const pen = Math.max(0, radius - epsilon);
  const hit = sweepCircleSegmentFast(
    position.x,
    position.y,
    displacement.x,
    displacement.y,
    radius,
    radius * radius,
    pen * pen,
    dispSq,
    oppX,
    oppY,
    epsilon,
    full,
  );
  return hit ? { time: outHitTime, normal: { x: outHitNx, y: outHitNy } } : null;
}

/**
 * Continuous swept-circle + sliding (до 8 контактов) по пространственной сетке.
 * Tie-break по наименьшему индексу сегмента гарантирует бит-в-бит паритет с линейным проходом.
 */
export function moveCircleInWorld(
  start: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: CompiledCollisionWorld,
): SweptCircleMovementResult {
  let px = start.x;
  let py = start.y;
  let rx = displacement.x;
  let ry = displacement.y;
  let collided = false;
  let firstNormalX = 0;
  let firstNormalY = 0;

  const radiusSq = radius * radius;
  const pen = Math.max(0, radius - epsilon);
  const penSq = pen * pen;
  const pad = radius + epsilon + 1e-6;
  const gw = geometry.gridWidth;
  const gh = geometry.gridHeight;
  const minGx = geometry.gridMinX;
  const minGy = geometry.gridMinY;
  const buckets = geometry.cellBuckets;
  const segments = geometry.segments;
  const stamps = geometry.visitStamps;

  for (let iteration = 0; iteration < 8; iteration += 1) {
    if (rx === 0 && ry === 0) break;

    const dispSq = rx * rx + ry * ry;
    const dispLen = Math.sqrt(dispSq);
    const oppX = dispLen === 0 ? 1 : -rx / dispLen;
    const oppY = dispLen === 0 ? 0 : -ry / dispLen;

    const endX = px + rx;
    const endY = py + ry;
    const qMinX = (px < endX ? px : endX) - pad;
    const qMaxX = (px > endX ? px : endX) + pad;
    const qMinY = (py < endY ? py : endY) - pad;
    const qMaxY = (py > endY ? py : endY) + pad;

    const minCx = Math.max(0, Math.min(gw - 1, Math.floor(qMinX) - minGx));
    const maxCx = Math.max(0, Math.min(gw - 1, Math.floor(qMaxX) - minGx));
    const minCy = Math.max(0, Math.min(gh - 1, Math.floor(qMinY) - minGy));
    const maxCy = Math.max(0, Math.min(gh - 1, Math.floor(qMaxY) - minGy));

    const stamp = nextStamp(geometry);
    let hasEarliest = false;
    let earliestTime = 2;
    let earliestIdx = 0x7fffffff;
    let earliestNx = 0;
    let earliestNy = 0;

    for (let cy = minCy; cy <= maxCy; cy += 1) {
      const rowOffset = cy * gw;
      for (let cx = minCx; cx <= maxCx; cx += 1) {
        const bucket = buckets[rowOffset + cx]!;
        for (let i = 0; i < bucket.length; i += 1) {
          const segIdx = bucket[i]!;
          if (stamps[segIdx] === stamp) continue;
          stamps[segIdx] = stamp;
          const seg = segments[segIdx]!;
          if (qMaxX < seg.minX || qMinX > seg.maxX || qMaxY < seg.minY || qMinY > seg.maxY) continue;
          if (
            sweepCircleSegmentFast(px, py, rx, ry, radius, radiusSq, penSq, dispSq, oppX, oppY, epsilon, seg) &&
            (!hasEarliest || outHitTime < earliestTime || (outHitTime === earliestTime && segIdx < earliestIdx))
          ) {
            hasEarliest = true;
            earliestTime = outHitTime;
            earliestIdx = segIdx;
            earliestNx = outHitNx;
            earliestNy = outHitNy;
          }
        }
      }
    }

    if (!hasEarliest) {
      px += rx;
      py += ry;
      rx = 0;
      ry = 0;
      break;
    }

    if (!collided) {
      collided = true;
      firstNormalX = earliestNx;
      firstNormalY = earliestNy;
    }

    const travelTime = Math.max(0, earliestTime - epsilon / Math.max(dispLen, epsilon));
    px += rx * travelTime;
    py += ry * travelTime;
    const remScale = 1 - travelTime;
    rx *= remScale;
    ry *= remScale;
    const inward = rx * earliestNx + ry * earliestNy;
    if (inward < 0) {
      rx -= earliestNx * inward;
      ry -= earliestNy * inward;
    }
  }

  return {
    position: { x: px, y: py },
    collided,
    normal: collided ? { x: firstNormalX, y: firstNormalY } : null,
  };
}
