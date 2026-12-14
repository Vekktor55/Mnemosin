import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

import { SpatialWorldPackSchema } from '@mnemosin/contracts';
import { parseFloorManifest, toServerFloorDefinition } from '@mnemosin/core';
import { floorManifestToSpatialWorldPack } from '@mnemosin/server';

/**
 * 1-й этаж, экспортированный из Blender (Трек B → Трек A).
 *
 * Проверяется РЕАЛЬНЫЙ файл `content/floors/floor-1/floor-1.manifest.json`:
 * он должен проходить кросс-валидацию без единой ошибки, а серверная модель
 * должна полностью отбросить секцию `visuals` (D302).
 */
const manifestText = readFileSync(join(process.cwd(), 'content/floors/floor-1/floor-1.manifest.json'), 'utf8');

describe('манифест 1-го этажа (Blender-экспорт)', () => {
  it('проходит parseFloorManifest без ошибок кросс-валидации', () => {
    const manifest = parseFloorManifest(manifestText);
    expect(manifest.manifestVersion).toBe(1);
    expect(manifest.floorId).toBe('floor-1-reception');
    expect(manifest.floorIndex).toBe(1);
    expect(manifest.grid).toEqual({ cellsX: 32, cellsY: 30, tileWidth: 64, tileDepth: 40 });
  });

  it('содержит геометрию этажа: 960 клеток, 127 рёбер, 19 дверей', () => {
    const manifest = parseFloorManifest(manifestText);
    expect(manifest.cells).toHaveLength(960);
    expect(manifest.edges).toHaveLength(127);
    expect(manifest.portals).toHaveLength(19);
    expect(
      manifest.portals.every(
        (portal) => portal.kind === 'door' || portal.kind === 'passage' || portal.kind === 'airlock',
      ),
    ).toBe(true);
    // Одна дверь шлюза помечена содержательным видом из Blender-экспорта.
    expect(manifest.portals.filter((portal) => portal.kind === 'airlock')).toHaveLength(1);
  });

  it('содержит 4 зоны, 6 точек спавна в Холле и 8 якорей приборов v1', () => {
    const manifest = parseFloorManifest(manifestText);
    expect(manifest.zones).toHaveLength(4);
    expect(manifest.spawnPoints).toHaveLength(6);
    // Все спавны в Холле: клетки 19..21 × 3..4.
    for (const spawn of manifest.spawnPoints) {
      expect(spawn.cell.gx).toBeGreaterThanOrEqual(19);
      expect(spawn.cell.gx).toBeLessThanOrEqual(21);
      expect(spawn.cell.gy).toBeGreaterThanOrEqual(3);
      expect(spawn.cell.gy).toBeLessThanOrEqual(4);
    }
    expect(manifest.anchors).toHaveLength(8);
    const kinds = manifest.anchors.map((anchor) => anchor.kind);
    expect(kinds).toContain('info_terminal');
    expect(kinds).toContain('trash_bin');
    expect(kinds).toContain('protocol_stand');
    expect(kinds).toContain('airlock_door');
    expect(kinds).toContain('evacuation_zone');
    // Якорь установки очистки автор ещё не разместил на этапе — это контентный
    // пробел Трека B, а не дефект формата манифеста.
    expect(kinds).not.toContain('purifier');
  });

  it('visuals содержит albedo и калибровку проекции', () => {
    const manifest = parseFloorManifest(manifestText);
    expect(manifest.visuals?.albedo).toBe('/rooms/floor-1/floor-1-albedo.png');
    expect(manifest.visuals?.projection?.tileWidth).toBe(64);
    expect(manifest.visuals?.projection?.tileDepth).toBe(40);
  });

  it('серверная модель полностью отбрасывает visuals (D302)', () => {
    const manifest = parseFloorManifest(manifestText);
    const server = toServerFloorDefinition(manifest);
    expect('visuals' in server).toBe(false);
    expect(server.cells).toHaveLength(960);
  });
});

describe('адаптер FloorManifest → SpatialWorldPack', () => {
  it('даёт валидный серверный World Pack с той же геометрией', () => {
    const manifest = parseFloorManifest(manifestText);
    const pack = floorManifestToSpatialWorldPack(manifest);
    const parsed = SpatialWorldPackSchema.parse(pack);
    expect(parsed.cells).toHaveLength(960);
    expect(parsed.edges).toHaveLength(127);
    expect(parsed.portals).toHaveLength(19);
  });

  it('переносит точки спавна в центры клеток (G2)', () => {
    const manifest = parseFloorManifest(manifestText);
    const pack = floorManifestToSpatialWorldPack(manifest);
    const first = manifest.spawnPoints[0];
    expect(first).toBeDefined();
    const spawn = pack.spawnPoints[0];
    expect(spawn).toBeDefined();
    expect(spawn?.position).toEqual({ x: (first?.cell.gx ?? 0) + 0.5, y: (first?.cell.gy ?? 0) + 0.5 });
    expect(spawn?.spawnPointId).toBe(first?.spawnId);
  });

  it('синтезирует объект-дверь для каждого портала', () => {
    const manifest = parseFloorManifest(manifestText);
    const pack = floorManifestToSpatialWorldPack(manifest);
    expect(pack.objects).toHaveLength(19);
    for (const portal of pack.portals) {
      const object = pack.objects.find((candidate) => candidate.objectId === portal.stateObjectId);
      expect(object).toBeDefined();
      expect(object?.position).toBeDefined();
    }
  });

  it('id объектов — детерминированные UUID (строки совпадают между вызовами)', () => {
    const manifest = parseFloorManifest(manifestText);
    const first = floorManifestToSpatialWorldPack(manifest);
    const second = floorManifestToSpatialWorldPack(manifest);
    expect(first.objects.map((object) => object.objectId)).toEqual(second.objects.map((object) => object.objectId));
  });
});
