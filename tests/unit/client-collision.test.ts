import { readFileSync } from 'node:fs';
import { join } from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import type { WorldPosition } from '@mnemosin/contracts';
import { compileHotWorldGeometry, moveCircleWithCollisions, parseFloorManifest } from '@mnemosin/core';
import { floorManifestToSpatialWorldPack } from '@mnemosin/server';
import {
  COLLISION_RADIUS,
  resolveClientMovement,
  setCollisionWorld,
  updatePortalState,
  type ClientCollisionWorld,
} from '@mnemosin/client';

const manifest = parseFloorManifest(
  readFileSync(join(process.cwd(), 'content/floors/floor-1/floor-1.manifest.json'), 'utf8'),
);
const serverPack = floorManifestToSpatialWorldPack(manifest);
const serverGeometry = compileHotWorldGeometry(serverPack);
const SERVER_RADIUS = COLLISION_RADIUS;
const SERVER_EPSILON = 1e-9;
const TICK_DISPLACEMENT = 2 * 0.05; // speed=2 cells/s, dt=50 ms
const PARITY_TOLERANCE = 0.002;

function createClientWorld(): ClientCollisionWorld {
  return {
    bounds: manifest.bounds,
    cells: manifest.cells,
    edges: manifest.edges,
    portals: manifest.portals.map((portal) => ({ ...portal })),
  };
}

function serverMove(start: WorldPosition, displacement: WorldPosition): WorldPosition {
  return moveCircleWithCollisions(start, displacement, SERVER_RADIUS, SERVER_EPSILON, serverGeometry).position;
}

function expectParity(
  start: WorldPosition,
  displacement: WorldPosition,
  world: ClientCollisionWorld,
  ticks = 20,
): { readonly client: WorldPosition; readonly server: WorldPosition } {
  let client = { ...start };
  let server = { ...start };
  for (let tick = 0; tick < ticks; tick += 1) {
    server = serverMove(server, displacement);
    const result = resolveClientMovement(client.x, client.y, displacement.x, displacement.y, COLLISION_RADIUS, world);
    client = { x: result.x, y: result.y };
    expect(
      Math.abs(client.x - server.x),
      `tick ${tick + 1}: clientX=${client.x}, serverX=${server.x}`,
    ).toBeLessThanOrEqual(PARITY_TOLERANCE);
    expect(
      Math.abs(client.y - server.y),
      `tick ${tick + 1}: clientY=${client.y}, serverY=${server.y}`,
    ).toBeLessThanOrEqual(PARITY_TOLERANCE);
  }
  return { client, server };
}

describe('client collision parity with server on real floor-1', () => {
  let world: ClientCollisionWorld;

  beforeEach(() => {
    world = createClientWorld();
    setCollisionWorld(world);
  });

  it('20 ticks into the northern bounds match every server tick', () => {
    const result = expectParity({ x: 13.5, y: 1.5 }, { x: 0, y: -TICK_DISPLACEMENT }, world);
    expect(result.server.y).toBeCloseTo(0.3, 3);
    expect(result.client.y).toBeGreaterThanOrEqual(result.server.y);
  });

  it('an internal edge blocks in both directions with server parity', () => {
    // Актуальный edge (14,0) -> (15,0): вертикальный сегмент x=15, y=0..1.
    const forward = expectParity({ x: 14.5, y: 0.5 }, { x: TICK_DISPLACEMENT, y: 0 }, world);
    const reverse = expectParity({ x: 15.5, y: 0.5 }, { x: -TICK_DISPLACEMENT, y: 0 }, world);
    expect(forward.server.x).toBeCloseTo(14.7, 3);
    expect(reverse.server.x).toBeCloseTo(15.3, 3);

    // Серверная точка касания не должна блокировать движение ОТ стены на клиенте.
    const escaped = expectParity(forward.server, { x: -TICK_DISPLACEMENT, y: 0 }, world, 1);
    expect(escaped.client.x).toBeLessThan(forward.server.x);
  });

  it('open door_01_03 passes and closed door_14_15 blocks', () => {
    const open = expectParity({ x: 20.5, y: 7.5 }, { x: 0, y: TICK_DISPLACEMENT }, world);
    expect(open.client.y).toBeGreaterThan(9);

    const closed = expectParity({ x: 23.5, y: 24.5 }, { x: 0, y: TICK_DISPLACEMENT }, world);
    expect(closed.server.y).toBeCloseTo(25.7, 3);

    updatePortalState('door_14_15', 'open');
    const openedGeometry = compileHotWorldGeometry(serverPack, {
      portalStates: new Map([['door_14_15', 'open']]),
    });
    let client = { x: 23.5, y: 24.5 };
    let server = { ...client };
    for (let tick = 0; tick < 20; tick += 1) {
      server = moveCircleWithCollisions(
        server,
        { x: 0, y: TICK_DISPLACEMENT },
        SERVER_RADIUS,
        SERVER_EPSILON,
        openedGeometry,
      ).position;
      const moved = resolveClientMovement(client.x, client.y, 0, TICK_DISPLACEMENT, COLLISION_RADIUS, world);
      client = { x: moved.x, y: moved.y };
      expect(Math.abs(client.x - server.x)).toBeLessThanOrEqual(PARITY_TOLERANCE);
      expect(Math.abs(client.y - server.y)).toBeLessThanOrEqual(PARITY_TOLERANCE);
    }
    expect(client.y).toBeGreaterThan(26);
  });

  it.each([20.35, 20.5, 20.65])('door_01_03 admits radius 0.30 at x=%s within the 1 m opening', (x) => {
    const result = expectParity({ x, y: 7.5 }, { x: 0, y: TICK_DISPLACEMENT }, world);
    expect(result.client.y).toBeGreaterThan(9);
  });
});
