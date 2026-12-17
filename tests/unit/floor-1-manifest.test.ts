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

  it('содержит геометрию этажа: 960 клеток, 125 рёбер, 21 дверь (включая 06↔07 и 2-кл. шлюз)', () => {
    const manifest = parseFloorManifest(manifestText);
    expect(manifest.cells).toHaveLength(960);
    expect(manifest.edges).toHaveLength(125);
    expect(manifest.portals).toHaveLength(21);
    expect(
      manifest.portals.every(
        (portal) => portal.kind === 'door' || portal.kind === 'passage' || portal.kind === 'airlock',
      ),
    ).toBe(true);
    // Одна дверь шлюза помечена содержательным видом из Blender-экспорта.
    expect(manifest.portals.filter((portal) => portal.kind === 'airlock')).toHaveLength(2);
  });

  it('содержит 4 зоны, 6 точек спавна в Холле, 13 якорей и 5 задач (все 4 примитива)', () => {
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
    expect(manifest.anchors).toHaveLength(13);
    const generator = manifest.anchors.find((anchor) => anchor.anchorId === 'generator_main');
    expect(generator?.cell).toEqual({ gx: 16, gy: 28 });
    expect(manifest.tasks).toHaveLength(5);
    const primitives = new Set(manifest.tasks.map((task) => task.primitive));
    expect(primitives).toEqual(new Set(['read', 'keypad', 'pickup_insert', 'hold']));
    const kinds = manifest.anchors.map((anchor) => anchor.kind);
    expect(kinds).toContain('info_terminal');
    expect(kinds).toContain('trash_bin');
    expect(kinds).toContain('protocol_stand');
    expect(kinds).toContain('airlock_door');
    expect(kinds).toContain('evacuation_zone');
    expect(kinds).toContain('generator');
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

  it('содержит осмысленные источники света (lights) по зонам', () => {
    const manifest = parseFloorManifest(manifestText);
    expect(manifest.lights.length).toBeGreaterThan(0);
    // Проверяем наличие ламп в разных зонах
    const lightIds = manifest.lights.map((l) => l.lightId);
    expect(lightIds).toContain('light_reception_main');
    expect(lightIds).toContain('light_east_wing_north');
    expect(lightIds).toContain('light_west_wing_north');
    expect(lightIds).toContain('light_airlock_emergency');
    expect(lightIds).toContain('light_south_wing_center');

    // Проверяем разные цветовые температуры
    const warmLights = manifest.lights.filter((l) => l.color && l.color[0] > l.color[2]);
    const coolLights = manifest.lights.filter((l) => l.color && l.color[2] > l.color[0]);
    expect(warmLights.length).toBeGreaterThan(0);
    expect(coolLights.length).toBeGreaterThan(0);

    // Проверяем мерцание у аварийной лампы
    const emergency = manifest.lights.find((l) => l.lightId === 'light_airlock_emergency');
    expect(emergency).toBeDefined();
    expect(emergency?.flicker).toBeDefined();
    expect(emergency?.flicker?.amount).toBeGreaterThan(0);
  });

  it('каждая лампа стоит в проходимой клетке своей зоны с запасом от стен и дверей', () => {
    const manifest = parseFloorManifest(manifestText);
    const walkable = new Set(manifest.cells.filter((cell) => cell.walkable).map((cell) => `${cell.gx},${cell.gy}`));
    const doorCells = new Set(
      manifest.portals.flatMap((portal) => portal.cells.map((cell) => `${cell.gx},${cell.gy}`)),
    );
    const zoneOf = new Map<string, string>();
    for (const zone of manifest.zones) {
      for (const cell of zone.cells) zoneOf.set(`${cell.gx},${cell.gy}`, zone.zoneId);
    }

    expect(manifest.lights.length).toBeGreaterThan(0);
    for (const light of manifest.lights) {
      const key = `${light.cell.gx},${light.cell.gy}`;
      // Лампа не должна стоять в стене или в дверном проёме.
      expect(walkable.has(key), `${light.lightId}: клетка не проходима`).toBe(true);
      expect(doorCells.has(key), `${light.lightId}: лампа в дверном проёме`).toBe(false);
      // Лампа принадлежит комнате (зоне) — иначе её не увидит ни одна тень.
      expect(zoneOf.has(key), `${light.lightId}: клетка вне зон`).toBe(true);
      // Запас >= 1 клетки: вокруг лампы нет стен и дверей.
      for (let dy = -1; dy <= 1; dy += 1) {
        for (let dx = -1; dx <= 1; dx += 1) {
          const neighbor = `${light.cell.gx + dx},${light.cell.gy + dy}`;
          expect(walkable.has(neighbor), `${light.lightId}: рядом стена ${neighbor}`).toBe(true);
          expect(doorCells.has(neighbor), `${light.lightId}: рядом дверь ${neighbor}`).toBe(false);
        }
      }
    }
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
    expect(parsed.edges).toHaveLength(125);
    expect(parsed.portals).toHaveLength(21);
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
    expect(pack.objects).toHaveLength(21);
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
