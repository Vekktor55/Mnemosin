/**
 * Клиентский модуль коллизий (PROTOTYPE-ONLY).
 *
 * Делегирует в единый пространственный движок `@mnemosin/contracts`
 * (`compileCollisionWorld`, `isCircleFreeInWorld`, `moveCircleInWorld`),
 * сохраняя клиентский `COLLISION_EPSILON` для консервативного предсказания.
 */
import {
  compileCollisionWorld,
  isCircleFreeInWorld,
  moveCircleInWorld,
  type CollisionPortalState,
  type CompiledCollisionWorld,
  type WorldPosition,
} from '@mnemosin/contracts';
import { CLIENT_MOVEMENT_CONFIG } from './movement/movement-config.js';

export const COLLISION_RADIUS = CLIENT_MOVEMENT_CONFIG.playerRadius;
export const COLLISION_EPSILON = 1e-4;
export const CLIENT_EFFECTIVE_RADIUS = COLLISION_RADIUS + COLLISION_EPSILON;

interface ClientCell {
  readonly gx: number;
  readonly gy: number;
}

type PortalState = CollisionPortalState;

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

const internalCache = new WeakMap<ClientCollisionWorld, CompiledCollisionWorld>();
let currentWorld: ClientCollisionWorld | null = null;

function compileClientWorld(world: ClientCollisionWorld): CompiledCollisionWorld {
  return compileCollisionWorld(world, { errorPrefix: 'Client collision' });
}

function internalFor(world: ClientCollisionWorld): CompiledCollisionWorld {
  const cached = internalCache.get(world);
  if (cached !== undefined) return cached;
  const compiled = compileClientWorld(world);
  internalCache.set(world, compiled);
  return compiled;
}

/** Проверка позиции круга на клиенте через единый пространственный движок. */
export function isClientCirclePositionFree(
  position: WorldPosition,
  radius: number,
  world: ClientCollisionWorld,
): boolean {
  return isCircleFreeInWorld(position, radius, COLLISION_EPSILON, internalFor(world));
}

/**
 * Разрешение предсказанного движения той же swept-circle математикой, что и на сервере.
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
  const result = moveCircleInWorld(
    { x: fromX, y: fromY },
    { x: dx, y: dy },
    effectiveRadius,
    COLLISION_EPSILON,
    geometry,
  );
  return { x: result.position.x, y: result.position.y, hit: result.collided, normal: result.normal };
}

export function setCollisionWorld(world: ClientCollisionWorld): void {
  internalCache.set(world, compileClientWorld(world));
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
