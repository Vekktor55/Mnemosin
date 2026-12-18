import {
  compileCollisionWorld,
  distanceSquaredToCollisionSegment,
  isCircleFreeInWorld,
  type CollisionPortalState,
  type CollisionSegment,
  type CompiledCollisionWorld,
  type SpatialWorldPack,
  type WorldPosition,
} from '@mnemosin/contracts';

export type HotPortalState = CollisionPortalState;
export type HotCollisionSegment = CollisionSegment;
export type HotWorldGeometry = CompiledCollisionWorld;

export interface HotGeometryOptions {
  /** Начальная runtime-проекция; никаких COLD transitions этот модуль не выполняет. */
  readonly portalStates?: ReadonlyMap<string, HotPortalState>;
}

/**
 * Компилирует server-side World Pack в неизменяемый набор отрезков + пространственную сетку.
 */
export function compileHotWorldGeometry(pack: SpatialWorldPack, options: HotGeometryOptions = {}): HotWorldGeometry {
  return compileCollisionWorld(
    {
      bounds: pack.manifest.bounds,
      cells: pack.cells,
      edges: pack.edges,
      portals: pack.portals,
    },
    {
      ...(options.portalStates === undefined ? {} : { portalStates: options.portalStates }),
      errorPrefix: 'HOT geometry',
    },
  );
}

export function distanceSquaredToSegment(
  position: WorldPosition,
  segment: Pick<HotCollisionSegment, 'ax' | 'ay' | 'bx' | 'by'>,
): number {
  return distanceSquaredToCollisionSegment(position.x, position.y, segment);
}

/** Проверка начальной runtime-проекции; касание препятствия допустимо. */
export function isCirclePositionFree(
  position: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: HotWorldGeometry,
): boolean {
  return isCircleFreeInWorld(position, radius, epsilon, geometry);
}
