import {
  moveCircleInWorld,
  sweepCircleAgainstCollisionSegment,
  type CollisionSweepHit,
  type SweptCircleMovementResult,
  type WorldPosition,
} from '@mnemosin/contracts';

import type { HotCollisionSegment, HotWorldGeometry } from './geometry.js';

export type HotMovementResult = SweptCircleMovementResult;

/** Ray versus capsule: две стороны отрезка + два круглых endpoint. */
export function sweepCircleAgainstSegment(
  position: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  segment: Pick<HotCollisionSegment, 'id' | 'ax' | 'ay' | 'bx' | 'by'>,
): CollisionSweepHit | null {
  return sweepCircleAgainstCollisionSegment(position, displacement, radius, epsilon, segment);
}

/**
 * G3: continuous swept-circle + sliding (единый пространственный движок).
 */
export function moveCircleWithCollisions(
  start: WorldPosition,
  displacement: WorldPosition,
  radius: number,
  epsilon: number,
  geometry: HotWorldGeometry,
): HotMovementResult {
  return moveCircleInWorld(start, displacement, radius, epsilon, geometry);
}
