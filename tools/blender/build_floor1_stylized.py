#!/usr/bin/env python3
"""
Mnemosin — Floor 1 Stylized Generator & Multi-Pass Renderer (Blender 4.5).

Reads `content/floors/floor-1/floor-1.manifest.json` as the single source of truth
for walkable cells, wall edges, portals (doors + 2-cell airlock), and anchors,
builds a stylized retro-clinical brutalist sci-fi 3D scene, and renders:
  - floor-1-albedo.png        (2240x1512 unlit stylized diffuse, south walls hidden)
  - floor-1-normal.png        (2240x1512 world-space normals calibrated to PixiRenderer)
  - floor-1-ao.png            (2240x1512 ambient occlusion)
  - floor-1-height.png        (2240x1512 height normalized to WALL_HEIGHT = 2.4 tiles)
  - floor-1-data.png          (2240x1512 packed RGBA: R=AO, G=Height, B=0, A=1)
  - walls/wall_south_*.png    (15 auto-cropped transparent south-wall occlusion overlays)
  - floor-1-walls-crop.json   (exact pixel offsets & sizes of south-wall overlays)
  - floor-1-occlusion.json    (client occlusion metadata synced with rendered crops)
  - floor-1-stylized.blend    (saved Blender scene for further manual tweaking)

Constraints:
  - Blender 4.5, OpenGL backend, BLENDER_EEVEE_NEXT
  - Strictly NO Pillow (PIL) — uses only bpy, bmesh, mathutils, numpy, stdlib.

Usage (Windows):
  blender --background --python tools/blender/build_floor1_stylized.py -- ^
      --manifest content/floors/floor-1/floor-1.manifest.json ^
      --out "C:\\Users\\pocht\\OneDrive\\Desktop\\redesign\\stage\\floor-1"

Optional flags:
  --sync-repo <repo_root>   Copy rendered textures & JSONs into both
                            content/floors/floor-1/ and client/public/rooms/floor-1/
  --samples <int>           EEVEE render samples (default: 32)
  --skip-walls              Skip rendering the 15 individual south-wall overlays
  --blend-only              Build & save .blend without rendering passes
"""

from __future__ import annotations

import argparse
import json
import math
import shutil
import sys
from pathlib import Path
from typing import Any

import bpy
import bmesh
import numpy as np
from mathutils import Euler, Matrix, Vector


# ---------------------------------------------------------------------------
# Constants matching PixiRenderer.ts & floor-1.manifest.json
# ---------------------------------------------------------------------------

CANVAS_W = 2240
CANVAS_H = 1512
WALL_HEIGHT = 2.4       # FLOOR_1_WALL_HEIGHT_TILES in PixiRenderer.ts
WALL_THICKNESS = 0.18   # Matches ~7px half-thickness in floor-1-walls-crop.json
CAMERA_DISTANCE = 50.0

# 15 rooms & their south-wall occlusion specs (matches floor-1-occlusion.json)
ROOM_SPECS: list[dict[str, Any]] = [
    {
        "roomNum": 1,
        "roomId": "hall",
        "wallObject": "Wall_South_01_Холл",
        "texture": "/rooms/floor-1/walls/wall_south_01_hall.png",
        "floorStyle": "terrazzo_hall",
        "wallTint": (0.29, 0.36, 0.40),
        "rects": [(18, 2, 23, 9)],
    },
    {
        "roomNum": 2,
        "roomId": "waiting_room",
        "wallObject": "Wall_South_02_Комната_ожидания",
        "texture": "/rooms/floor-1/walls/wall_south_02_waiting_room.png",
        "floorStyle": "linoleum_sage",
        "wallTint": (0.31, 0.39, 0.35),
        "rects": [(24, 3, 32, 15)],
    },
    {
        "roomNum": 3,
        "roomId": "reception",
        "wallObject": "Wall_South_03_Ресепшен",
        "texture": "/rooms/floor-1/walls/wall_south_03_reception.png",
        "floorStyle": "terrazzo_reception",
        "wallTint": (0.28, 0.36, 0.41),
        "rects": [(15, 9, 24, 15), (15, 15, 20, 18)],
    },
    {
        "roomNum": 4,
        "roomId": "admin_office",
        "wallObject": "Wall_South_04_Комната_администратора",
        "texture": "/rooms/floor-1/walls/wall_south_04_admin_office.png",
        "floorStyle": "parquet_admin",
        "wallTint": (0.37, 0.34, 0.31),
        "rects": [(20, 15, 27, 21)],
    },
    {
        "roomNum": 5,
        "roomId": "security",
        "wallObject": "Wall_South_05_Комната_охраны",
        "texture": "/rooms/floor-1/walls/wall_south_05_security.png",
        "floorStyle": "raised_tech",
        "wallTint": (0.26, 0.31, 0.36),
        "rects": [(15, 18, 20, 26)],
    },
    {
        "roomNum": 6,
        "roomId": "server_room",
        "wallObject": "Wall_South_06_Серверная",
        "texture": "/rooms/floor-1/walls/wall_south_06_server_room.png",
        "floorStyle": "raised_server",
        "wallTint": (0.24, 0.29, 0.33),
        "rects": [(11, 26, 21, 30)],
    },
    {
        "roomNum": 7,
        "roomId": "storage",
        "wallObject": "Wall_South_07_Склад",
        "texture": "/rooms/floor-1/walls/wall_south_07_storage.png",
        "floorStyle": "concrete_storage",
        "wallTint": (0.34, 0.33, 0.30),
        "rects": [(2, 18, 15, 26)],
    },
    {
        "roomNum": 8,
        "roomId": "wc_male",
        "wallObject": "Wall_South_08_Мужской_туалет",
        "texture": "/rooms/floor-1/walls/wall_south_08_wc_male.png",
        "floorStyle": "ceramic_wc_m",
        "wallTint": (0.30, 0.40, 0.41),
        "rects": [(0, 12, 5, 18)],
    },
    {
        "roomNum": 9,
        "roomId": "wc_female",
        "wallObject": "Wall_South_09_Женский_туалет",
        "texture": "/rooms/floor-1/walls/wall_south_09_wc_female.png",
        "floorStyle": "ceramic_wc_f",
        "wallTint": (0.35, 0.38, 0.42),
        "rects": [(0, 6, 5, 12)],
    },
    {
        "roomNum": 10,
        "roomId": "buffet",
        "wallObject": "Wall_South_10_Буфет",
        "texture": "/rooms/floor-1/walls/wall_south_10_buffet.png",
        "floorStyle": "linoleum_buffet",
        "wallTint": (0.40, 0.36, 0.32),
        "rects": [(8, 9, 15, 18)],
    },
    {
        "roomNum": 11,
        "roomId": "wardrobe",
        "wallObject": "Wall_South_11_Гардероб",
        "texture": "/rooms/floor-1/walls/wall_south_11_wardrobe.png",
        "floorStyle": "parquet_wardrobe",
        "wallTint": (0.35, 0.34, 0.33),
        "rects": [(8, 0, 15, 9)],
    },
    {
        "roomNum": 12,
        "roomId": "corridor_west",
        "wallObject": "Wall_South_12_Коридор_Запад",
        "texture": "/rooms/floor-1/walls/wall_south_12_corridor_west.png",
        "floorStyle": "terrazzo_corridor",
        "wallTint": (0.29, 0.35, 0.38),
        "rects": [(5, 6, 8, 18)],
    },
    {
        "roomNum": 13,
        "roomId": "corridor_north",
        "wallObject": "Wall_South_13_Коридор_Север",
        "texture": "/rooms/floor-1/walls/wall_south_13_corridor_north.png",
        "floorStyle": "terrazzo_corridor",
        "wallTint": (0.29, 0.35, 0.38),
        "rects": [(15, 0, 18, 9)],
    },
    {
        "roomNum": 14,
        "roomId": "inspection",
        "wallObject": "Wall_South_14_Комната_досмотра",
        "texture": "/rooms/floor-1/walls/wall_south_14_inspection.png",
        "floorStyle": "concrete_inspection",
        "wallTint": (0.33, 0.34, 0.36),
        "rects": [(20, 21, 27, 26)],
    },
    {
        "roomNum": 15,
        "roomId": "airlock",
        "wallObject": "Wall_South_15_Шлюз",
        "texture": "/rooms/floor-1/walls/wall_south_15_airlock.png",
        "floorStyle": "steel_airlock",
        "wallTint": (0.26, 0.28, 0.31),
        "rects": [(21, 26, 27, 30)],
    },
]

# Order used in floor-1-occlusion.json
OCCLUSION_ORDER = [1, 3, 13, 2, 4, 11, 10, 12, 9, 8, 7, 5, 6, 14, 15]


# ---------------------------------------------------------------------------
# Coordinate helpers: grid (gx, gy) -> Blender (x = gx, y = -gy, z = height)
# ---------------------------------------------------------------------------

def g2b(gx: float, gy: float, z: float = 0.0) -> Vector:
    """Convert grid coordinates (cell (gx, gy) spans [gx..gx+1, gy..gy+1]) to Blender."""
    return Vector((float(gx), -float(gy), float(z)))


def cell_center(gx: int, gy: int, z: float = 0.0) -> Vector:
    return Vector((gx + 0.5, -(gy + 0.5), z))


def room_for_cell(gx: int, gy: int) -> dict[str, Any] | None:
    for r in ROOM_SPECS:
        for (min_x, min_y, max_x, max_y) in r["rects"]:
            if min_x <= gx < max_x and min_y <= gy < max_y:
                return r
    return None


def parse_args() -> argparse.Namespace:
    argv = sys.argv
    if "--" in argv:
        argv = argv[argv.index("--") + 1 :]
    else:
        argv = []
    parser = argparse.ArgumentParser(description="Build & render stylized Mnemosin Floor 1.")
    parser.add_argument(
        "--manifest",
        type=Path,
        default=Path("content/floors/floor-1/floor-1.manifest.json"),
        help="Path to floor-1.manifest.json",
    )
    parser.add_argument(
        "--out",
        type=Path,
        default=Path(r"C:\Users\pocht\OneDrive\Desktop\redesign\stage\floor-1"),
        help="Output directory for PNGs, JSONs, and .blend",
    )
    parser.add_argument(
        "--sync-repo",
        type=Path,
        default=None,
        help="Optional repo root to also copy rendered files into content/ and client/public/",
    )
    parser.add_argument("--samples", type=int, default=32, help="EEVEE Next render samples")
    parser.add_argument("--skip-walls", action="store_true", help="Skip 15 south-wall crops")
    parser.add_argument("--blend-only", action="store_true", help="Save .blend without rendering")
    return parser.parse_args(argv)


# ---------------------------------------------------------------------------
# Scene & Collection Management
# ---------------------------------------------------------------------------

def clear_scene() -> None:
    bpy.ops.wm.read_factory_settings(use_empty=True)


def get_or_create_collection(name: str, parent: bpy.types.Collection | None = None) -> bpy.types.Collection:
    col = bpy.data.collections.get(name)
    if col is None:
        col = bpy.data.collections.new(name)
        (parent or bpy.context.scene.collection).children.link(col)
    return col


def link_object(obj: bpy.types.Object, col: bpy.types.Collection) -> bpy.types.Object:
    for c in list(obj.users_collection):
        c.objects.unlink(obj)
    col.objects.link(obj)
    return obj


# ---------------------------------------------------------------------------
# Procedural Stylized Materials (Unlit Albedo Emission + Shading Mode Switch)
# ---------------------------------------------------------------------------
# Note: All scene materials use a Principled BSDF with a linked custom Color
# group, PLUS we support two modes:
#   - Albedo pass: pure unlit diffuse (Emission = base color) so the game's
#     WebGL dynamic lighting shader lights the floor cleanly without double-baking.
#   - South-wall overlay pass: subtle top-lit stylized shading (Principled BSDF
#     with soft directional + ambient light) so occlusion sprites read with depth.

MATERIAL_CACHE: dict[str, bpy.types.Material] = {}


def _make_dual_mode_material(
    name: str,
    build_color_fn,
    roughness: float = 0.72,
    metallic: float = 0.0,
    emissive_boost: tuple[float, float, float] | None = None,
) -> bpy.types.Material:
    if name in MATERIAL_CACHE:
        return MATERIAL_CACHE[name]

    mat = bpy.data.materials.new(name=name)
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (700, 0)

    # Color socket produced by procedural graph
    color_socket = build_color_fn(nt)

    # Unlit emission branch (for floor-1-albedo.png)
    emis = nt.nodes.new("ShaderNodeEmission")
    emis.name = "MN_AlbedoEmission"
    emis.location = (220, 140)
    emis.inputs["Strength"].default_value = 1.0
    nt.links.new(color_socket, emis.inputs["Color"])

    # Lit BSDF branch (for south-wall overlays & Blender viewport preview)
    bsdf = nt.nodes.new("ShaderNodeBsdfPrincipled")
    bsdf.name = "MN_LitBSDF"
    bsdf.location = (220, -140)
    bsdf.inputs["Roughness"].default_value = roughness
    bsdf.inputs["Metallic"].default_value = metallic
    nt.links.new(color_socket, bsdf.inputs["Base Color"])
    if emissive_boost is not None:
        bsdf.inputs["Emission Color"].default_value = (*emissive_boost, 1.0)
        bsdf.inputs["Emission Strength"].default_value = 0.85

    # Mix shader switched globally by set_material_lighting_mode()
    mix = nt.nodes.new("ShaderNodeMixShader")
    mix.name = "MN_ModeSwitch"
    mix.location = (480, 0)
    mix.inputs["Fac"].default_value = 0.0  # 0.0 = Unlit Albedo, 1.0 = Lit BSDF
    nt.links.new(emis.outputs["Emission"], mix.inputs[1])
    nt.links.new(bsdf.outputs["BSDF"], mix.inputs[2])
    nt.links.new(mix.outputs["Shader"], out.inputs["Surface"])

    MATERIAL_CACHE[name] = mat
    return mat


def set_material_lighting_mode(lit: bool) -> None:
    fac = 1.0 if lit else 0.0
    for mat in MATERIAL_CACHE.values():
        if mat.use_nodes and mat.node_tree:
            node = mat.node_tree.nodes.get("MN_ModeSwitch")
            if node is not None:
                node.inputs["Fac"].default_value = fac


def make_flat_stylized_mat(
    name: str,
    color: tuple[float, float, float],
    variation: float = 0.06,
    noise_scale: float = 6.0,
    roughness: float = 0.68,
    metallic: float = 0.0,
    emissive_boost: tuple[float, float, float] | None = None,
) -> bpy.types.Material:
    def build(nt: bpy.types.NodeTree):
        tex = nt.nodes.new("ShaderNodeTexCoord")
        tex.location = (-600, 0)

        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.location = (-400, 0)
        noise.inputs["Scale"].default_value = noise_scale
        noise.inputs["Detail"].default_value = 4.0
        noise.inputs["Roughness"].default_value = 0.55
        nt.links.new(tex.outputs["Object"], noise.inputs["Vector"])

        mix = nt.nodes.new("ShaderNodeMix")
        mix.data_type = "RGBA"
        mix.location = (-120, 0)
        c_lo = tuple(max(0.0, c * (1.0 - variation)) for c in color)
        c_hi = tuple(min(1.0, c * (1.0 + variation)) for c in color)
        mix.inputs[6].default_value = (*c_lo, 1.0)
        mix.inputs[7].default_value = (*c_hi, 1.0)
        nt.links.new(noise.outputs["Fac"], mix.inputs[0])
        return mix.outputs[2]

    return _make_dual_mode_material(name, build, roughness, metallic, emissive_boost)


def make_tile_floor_mat(
    name: str,
    color_a: tuple[float, float, float],
    color_b: tuple[float, float, float],
    grout_color: tuple[float, float, float],
    scale: float = 2.0,
    brick_width: float = 1.0,
    row_height: float = 1.0,
    offset: float = 0.0,
    mortar: float = 0.032,
    speckle: float = 0.05,
    roughness: float = 0.62,
) -> bpy.types.Material:
    def build(nt: bpy.types.NodeTree):
        tex = nt.nodes.new("ShaderNodeTexCoord")
        tex.location = (-800, 0)

        brick = nt.nodes.new("ShaderNodeTexBrick")
        brick.location = (-500, 80)
        brick.offset = offset
        brick.offset_frequency = 2
        brick.squash = 1.0
        brick.inputs["Color1"].default_value = (*color_a, 1.0)
        brick.inputs["Color2"].default_value = (*color_b, 1.0)
        brick.inputs["Mortar"].default_value = (*grout_color, 1.0)
        brick.inputs["Scale"].default_value = scale
        brick.inputs["Mortar Size"].default_value = mortar
        brick.inputs["Mortar Smooth"].default_value = 0.25
        brick.inputs["Bias"].default_value = 0.0
        brick.inputs["Brick Width"].default_value = brick_width
        brick.inputs["Row Height"].default_value = row_height
        nt.links.new(tex.outputs["Object"], brick.inputs["Vector"])

        # Subtle organic wear / terrazzo noise
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.location = (-500, -180)
        noise.inputs["Scale"].default_value = 9.0
        noise.inputs["Detail"].default_value = 6.0
        noise.inputs["Roughness"].default_value = 0.65
        nt.links.new(tex.outputs["Object"], noise.inputs["Vector"])

        mix_wear = nt.nodes.new("ShaderNodeMix")
        mix_wear.data_type = "RGBA"
        mix_wear.blend_type = "OVERLAY"
        mix_wear.location = (-160, 40)
        mix_wear.inputs[0].default_value = speckle
        nt.links.new(brick.outputs["Color"], mix_wear.inputs[6])
        nt.links.new(noise.outputs["Color"], mix_wear.inputs[7])
        return mix_wear.outputs[2]

    return _make_dual_mode_material(name, build, roughness=roughness)


def make_checker_floor_mat(
    name: str,
    color_a: tuple[float, float, float],
    color_b: tuple[float, float, float],
    grout_color: tuple[float, float, float],
    scale: float = 2.0,
) -> bpy.types.Material:
    def build(nt: bpy.types.NodeTree):
        tex = nt.nodes.new("ShaderNodeTexCoord")
        tex.location = (-820, 0)

        chk = nt.nodes.new("ShaderNodeTexChecker")
        chk.location = (-540, 120)
        chk.inputs["Color1"].default_value = (*color_a, 1.0)
        chk.inputs["Color2"].default_value = (*color_b, 1.0)
        chk.inputs["Scale"].default_value = scale
        nt.links.new(tex.outputs["Object"], chk.inputs["Vector"])

        # Grout grid mask via Brick mortar output
        brick = nt.nodes.new("ShaderNodeTexBrick")
        brick.location = (-540, -140)
        brick.offset = 0.0
        brick.inputs["Scale"].default_value = scale
        brick.inputs["Brick Width"].default_value = 1.0
        brick.inputs["Row Height"].default_value = 1.0
        brick.inputs["Mortar Size"].default_value = 0.025
        brick.inputs["Mortar Smooth"].default_value = 0.2
        nt.links.new(tex.outputs["Object"], brick.inputs["Vector"])

        mix_g = nt.nodes.new("ShaderNodeMix")
        mix_g.data_type = "RGBA"
        mix_g.location = (-240, 40)
        mix_g.inputs[7].default_value = (*grout_color, 1.0)
        nt.links.new(brick.outputs["Fac"], mix_g.inputs[0])
        nt.links.new(chk.outputs["Color"], mix_g.inputs[6])

        # Slight scuff variation
        noise = nt.nodes.new("ShaderNodeTexNoise")
        noise.location = (-540, -360)
        noise.inputs["Scale"].default_value = 4.5
        noise.inputs["Detail"].default_value = 5.0
        nt.links.new(tex.outputs["Object"], noise.inputs["Vector"])

        mix_w = nt.nodes.new("ShaderNodeMix")
        mix_w.data_type = "RGBA"
        mix_w.blend_type = "SOFT_LIGHT"
        mix_w.location = (-20, 40)
        mix_w.inputs[0].default_value = 0.09
        nt.links.new(mix_g.outputs[2], mix_w.inputs[6])
        nt.links.new(noise.outputs["Color"], mix_w.inputs[7])
        return mix_w.outputs[2]

    return _make_dual_mode_material(name, build, roughness=0.58)


def make_hazard_stripe_mat(name: str = "Mat_HazardStripes", scale: float = 4.5) -> bpy.types.Material:
    def build(nt: bpy.types.NodeTree):
        tex = nt.nodes.new("ShaderNodeTexCoord")
        tex.location = (-780, 0)

        mapping = nt.nodes.new("ShaderNodeMapping")
        mapping.location = (-580, 0)
        mapping.inputs["Rotation"].default_value = (0.0, 0.0, math.radians(45.0))
        nt.links.new(tex.outputs["Object"], mapping.inputs["Vector"])

        wave = nt.nodes.new("ShaderNodeTexWave")
        wave.location = (-360, 0)
        wave.wave_type = "BANDS"
        wave.bands_direction = "X"
        wave.wave_profile = "SAW"
        wave.inputs["Scale"].default_value = scale
        nt.links.new(mapping.outputs["Vector"], wave.inputs["Vector"])

        ramp = nt.nodes.new("ShaderNodeValToRGB")
        ramp.location = (-120, 0)
        ramp.color_ramp.interpolation = "CONSTANT"
        e0 = ramp.color_ramp.elements[0]
        e0.position = 0.0
        e0.color = (0.08, 0.09, 0.10, 1.0)
        e1 = ramp.color_ramp.elements[1]
        e1.position = 0.48
        e1.color = (0.68, 0.48, 0.08, 1.0)
        nt.links.new(wave.outputs["Fac"], ramp.inputs["Fac"])
        return ramp.outputs["Color"]

    return _make_dual_mode_material(name, build, roughness=0.55)


def make_floor_material(style: str) -> bpy.types.Material:
    if style == "terrazzo_hall":
        return make_tile_floor_mat(
            "Floor_TerrazzoHall",
            (0.32, 0.36, 0.40),
            (0.28, 0.32, 0.36),
            (0.14, 0.16, 0.19),
            scale=1.0,
            mortar=0.028,
            speckle=0.14,
        )
    if style == "terrazzo_reception":
        return make_tile_floor_mat(
            "Floor_TerrazzoReception",
            (0.34, 0.37, 0.40),
            (0.30, 0.33, 0.37),
            (0.15, 0.17, 0.20),
            scale=1.0,
            mortar=0.028,
            speckle=0.14,
        )
    if style == "terrazzo_corridor":
        return make_tile_floor_mat(
            "Floor_TerrazzoCorridor",
            (0.27, 0.30, 0.34),
            (0.24, 0.27, 0.31),
            (0.13, 0.15, 0.18),
            scale=1.0,
            mortar=0.03,
            speckle=0.12,
        )
    if style == "linoleum_sage":
        return make_checker_floor_mat(
            "Floor_LinoleumSage",
            (0.33, 0.37, 0.33),
            (0.27, 0.31, 0.28),
            (0.14, 0.16, 0.15),
            scale=2.0,
        )
    if style == "linoleum_buffet":
        return make_checker_floor_mat(
            "Floor_LinoleumBuffet",
            (0.41, 0.36, 0.30),
            (0.33, 0.29, 0.24),
            (0.16, 0.14, 0.12),
            scale=2.0,
        )
    if style in ("parquet_admin", "parquet_wardrobe"):
        col_a = (0.37, 0.28, 0.21) if style == "parquet_admin" else (0.33, 0.27, 0.22)
        col_b = (0.31, 0.23, 0.17) if style == "parquet_admin" else (0.28, 0.22, 0.18)
        return make_tile_floor_mat(
            f"Floor_{style}",
            col_a,
            col_b,
            (0.14, 0.10, 0.08),
            scale=2.0,
            brick_width=1.4,
            row_height=0.35,
            offset=0.5,
            mortar=0.02,
            speckle=0.10,
            roughness=0.52,
        )
    if style in ("raised_tech", "raised_server"):
        col_a = (0.20, 0.23, 0.27) if style == "raised_tech" else (0.17, 0.20, 0.24)
        col_b = (0.17, 0.20, 0.24) if style == "raised_tech" else (0.14, 0.17, 0.21)
        return make_tile_floor_mat(
            f"Floor_{style}",
            col_a,
            col_b,
            (0.08, 0.10, 0.12),
            scale=2.0,
            mortar=0.045,
            speckle=0.08,
            roughness=0.48,
        )
    if style in ("concrete_storage", "concrete_inspection"):
        col_a = (0.26, 0.28, 0.30) if style == "concrete_storage" else (0.28, 0.30, 0.33)
        col_b = (0.23, 0.25, 0.27) if style == "concrete_storage" else (0.25, 0.27, 0.30)
        return make_tile_floor_mat(
            f"Floor_{style}",
            col_a,
            col_b,
            (0.12, 0.13, 0.14),
            scale=0.5,
            mortar=0.018,
            speckle=0.22,
            roughness=0.82,
        )
    if style in ("ceramic_wc_m", "ceramic_wc_f"):
        col_a = (0.33, 0.42, 0.42) if style == "ceramic_wc_m" else (0.39, 0.41, 0.44)
        col_b = (0.29, 0.38, 0.38) if style == "ceramic_wc_m" else (0.34, 0.36, 0.40)
        return make_tile_floor_mat(
            f"Floor_{style}",
            col_a,
            col_b,
            (0.16, 0.20, 0.21),
            scale=3.0,
            mortar=0.04,
            speckle=0.06,
            roughness=0.38,
        )
    if style == "steel_airlock":
        return make_tile_floor_mat(
            "Floor_SteelAirlock",
            (0.19, 0.21, 0.24),
            (0.16, 0.18, 0.21),
            (0.08, 0.09, 0.11),
            scale=2.0,
            mortar=0.04,
            speckle=0.14,
            roughness=0.42,
        )
    return make_flat_stylized_mat(f"Floor_{style}", (0.28, 0.30, 0.33))


def build_shared_palette() -> dict[str, bpy.types.Material]:
    """Reusable stylized materials for walls, trims, doors, and props."""
    return {
        "wall_baseboard": make_flat_stylized_mat("Mat_WallBaseboard", (0.11, 0.13, 0.15), 0.05, 8.0, 0.60),
        "wall_trim": make_flat_stylized_mat("Mat_WallTrim", (0.20, 0.23, 0.26), 0.04, 10.0, 0.45, 0.25),
        "wall_upper": make_flat_stylized_mat("Mat_WallUpper", (0.48, 0.51, 0.54), 0.08, 4.5, 0.78),
        "wall_cap": make_flat_stylized_mat("Mat_WallCap", (0.10, 0.12, 0.14), 0.04, 6.0, 0.55),
        "door_frame": make_flat_stylized_mat("Mat_DoorFrame", (0.18, 0.21, 0.24), 0.05, 8.0, 0.45, 0.45),
        "door_threshold": make_flat_stylized_mat("Mat_DoorThreshold", (0.26, 0.29, 0.32), 0.05, 12.0, 0.40, 0.65),
        "airlock_steel": make_flat_stylized_mat("Mat_AirlockSteel", (0.22, 0.25, 0.29), 0.06, 8.0, 0.38, 0.65),
        "hazard": make_hazard_stripe_mat("Mat_HazardStripes", scale=4.2),
        # Prop materials
        "steel_dark": make_flat_stylized_mat("Mat_SteelDark", (0.16, 0.19, 0.22), 0.06, 9.0, 0.42, 0.60),
        "steel_mid": make_flat_stylized_mat("Mat_SteelMid", (0.34, 0.38, 0.42), 0.06, 8.0, 0.40, 0.55),
        "steel_light": make_flat_stylized_mat("Mat_SteelLight", (0.56, 0.60, 0.63), 0.04, 8.0, 0.35, 0.60),
        "wood_desk": make_flat_stylized_mat("Mat_WoodDesk", (0.40, 0.28, 0.19), 0.08, 7.0, 0.55),
        "wood_bench": make_flat_stylized_mat("Mat_WoodBench", (0.48, 0.34, 0.22), 0.09, 6.0, 0.58),
        "vinyl_teal": make_flat_stylized_mat("Mat_VinylTeal", (0.18, 0.36, 0.37), 0.07, 10.0, 0.52),
        "vinyl_rust": make_flat_stylized_mat("Mat_VinylRust", (0.45, 0.22, 0.18), 0.07, 10.0, 0.55),
        "gen_ochre": make_flat_stylized_mat("Mat_GenOchre", (0.58, 0.42, 0.13), 0.08, 7.0, 0.48, 0.25),
        "gen_olive": make_flat_stylized_mat("Mat_GenOlive", (0.24, 0.29, 0.22), 0.07, 7.0, 0.52, 0.30),
        "copper": make_flat_stylized_mat("Mat_Copper", (0.62, 0.35, 0.20), 0.05, 10.0, 0.32, 0.85),
        "ceramic_white": make_flat_stylized_mat("Mat_CeramicWhite", (0.72, 0.75, 0.76), 0.03, 12.0, 0.24),
        "cork": make_flat_stylized_mat("Mat_Cork", (0.50, 0.36, 0.22), 0.12, 16.0, 0.85),
        "paper": make_flat_stylized_mat("Mat_Paper", (0.78, 0.75, 0.66), 0.04, 14.0, 0.80),
        "crate_olive": make_flat_stylized_mat("Mat_CrateOlive", (0.31, 0.34, 0.24), 0.08, 8.0, 0.72),
        "crate_rust": make_flat_stylized_mat("Mat_CrateRust", (0.46, 0.27, 0.20), 0.08, 8.0, 0.72),
        "crate_slate": make_flat_stylized_mat("Mat_CrateSlate", (0.30, 0.34, 0.39), 0.08, 8.0, 0.68),
        "plant_leaf": make_flat_stylized_mat("Mat_PlantLeaf", (0.20, 0.38, 0.22), 0.10, 12.0, 0.60),
        "screen_cyan": make_flat_stylized_mat(
            "Mat_ScreenCyan", (0.32, 0.76, 0.82), 0.03, 12.0, 0.20, 0.0, (0.32, 0.76, 0.82)
        ),
        "screen_amber": make_flat_stylized_mat(
            "Mat_ScreenAmber", (0.85, 0.56, 0.16), 0.03, 12.0, 0.20, 0.0, (0.85, 0.56, 0.16)
        ),
        "led_green": make_flat_stylized_mat(
            "Mat_LedGreen", (0.26, 0.80, 0.42), 0.02, 12.0, 0.20, 0.0, (0.26, 0.80, 0.42)
        ),
        "led_red": make_flat_stylized_mat(
            "Mat_LedRed", (0.84, 0.22, 0.18), 0.02, 12.0, 0.20, 0.0, (0.84, 0.22, 0.18)
        ),
        "stripe_ochre": make_flat_stylized_mat("Mat_StripeOchre", (0.56, 0.44, 0.20), 0.04, 10.0, 0.60),
    }


# ---------------------------------------------------------------------------
# Mesh Primitives (Beveled Stylized Geometry via bmesh)
# ---------------------------------------------------------------------------

def create_beveled_box(
    name: str,
    center: Vector,
    size: tuple[float, float, float],
    mat: bpy.types.Material,
    col: bpy.types.Collection,
    bevel_width: float = 0.02,
    bevel_segments: int = 2,
    rot_z: float = 0.0,
) -> bpy.types.Object:
    sx, sy, sz = size
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1.0)
    bmesh.ops.scale(bm, vec=(sx, sy, sz), verts=bm.verts)
    if bevel_width > 0.0:
        max_b = min(sx, sy, sz) * 0.35
        bw = min(bevel_width, max_b)
        bmesh.ops.bevel(
            bm,
            geom=list(bm.edges),
            offset=bw,
            segments=bevel_segments,
            affect="EDGES",
            clamp_overlap=True,
        )
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = center
    obj.rotation_euler = Euler((0.0, 0.0, rot_z), "XYZ")
    obj.data.materials.append(mat)
    link_object(obj, col)
    return obj


def create_cylinder(
    name: str,
    center: Vector,
    radius: float,
    depth: float,
    mat: bpy.types.Material,
    col: bpy.types.Collection,
    segments: int = 16,
    rot_euler: tuple[float, float, float] = (0.0, 0.0, 0.0),
) -> bpy.types.Object:
    bm = bmesh.new()
    bmesh.ops.create_cone(
        bm,
        cap_ends=True,
        cap_tris=False,
        segments=segments,
        radius1=radius,
        radius2=radius,
        depth=depth,
    )
    mesh = bpy.data.meshes.new(name)
    bm.to_mesh(mesh)
    bm.free()

    obj = bpy.data.objects.new(name, mesh)
    obj.location = center
    obj.rotation_euler = Euler(rot_euler, "XYZ")
    obj.data.materials.append(mat)
    link_object(obj, col)
    return obj


# ---------------------------------------------------------------------------
# Floor Builder (Per-Room Materials + Subtle Guiding Stripes & Airlock Pad)
# ---------------------------------------------------------------------------

def build_floors(
    manifest: dict[str, Any],
    palette: dict[str, bpy.types.Material],
    col_floors: bpy.types.Collection,
) -> None:
    walkable = {(c["gx"], c["gy"]) for c in manifest["cells"] if c.get("walkable")}

    # Group walkable cells by room
    cells_by_room: dict[str, list[tuple[int, int]]] = {}
    room_by_id = {r["roomId"]: r for r in ROOM_SPECS}
    for gx, gy in sorted(walkable):
        r = room_for_cell(gx, gy)
        rid = r["roomId"] if r else "misc"
        cells_by_room.setdefault(rid, []).append((gx, gy))

    for rid, coords in cells_by_room.items():
        spec = room_by_id.get(rid)
        style = spec["floorStyle"] if spec else "terrazzo_corridor"
        mat = make_floor_material(style)

        bm = bmesh.new()
        for gx, gy in coords:
            v0 = bm.verts.new(g2b(gx, gy, 0.0))
            v1 = bm.verts.new(g2b(gx + 1, gy, 0.0))
            v2 = bm.verts.new(g2b(gx + 1, gy + 1, 0.0))
            v3 = bm.verts.new(g2b(gx, gy + 1, 0.0))
            # Counter-clockwise facing +Z (since y is inverted: g2b(gx, gy+1) has smaller y)
            bm.faces.new((v0, v3, v2, v1))
        bmesh.ops.remove_doubles(bm, verts=bm.verts, dist=0.001)

        mesh = bpy.data.meshes.new(f"Floor_{rid}")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(f"Floor_{rid}", mesh)
        obj.data.materials.append(mat)
        link_object(obj, col_floors)

    # Subtle architectural guiding stripe inlays along main corridors & reception
    inlays = [
        # North corridor spine
        ("Inlay_CorridorNorth", Vector((16.5, -4.5, 0.004)), (0.16, 8.2, 0.006)),
        # West corridor spine
        ("Inlay_CorridorWest", Vector((6.5, -12.0, 0.004)), (0.16, 11.2, 0.006)),
        # Hall entrance mat
        ("Inlay_HallMat", Vector((20.5, -7.85, 0.008)), (1.5, 0.85, 0.012)),
    ]
    for name, pos, sz in inlays:
        mat = palette["steel_dark"] if "Mat" in name else palette["stripe_ochre"]
        create_beveled_box(name, pos, sz, mat, col_floors, bevel_width=0.004, bevel_segments=1)

    # Airlock evacuation pad around evacuation_zone_airlock (24, 27)
    create_beveled_box(
        "Airlock_EvacHazardBorder",
        Vector((24.0, -27.5, 0.005)),
        (2.8, 2.0, 0.008),
        palette["hazard"],
        col_floors,
        bevel_width=0.004,
        bevel_segments=1,
    )
    create_beveled_box(
        "Airlock_EvacInnerPad",
        Vector((24.0, -27.5, 0.009)),
        (2.4, 1.6, 0.008),
        palette["steel_dark"],
        col_floors,
        bevel_width=0.004,
        bevel_segments=1,
    )

    # Generator safety perimeter on Server Room floor around (16, 28)
    create_beveled_box(
        "Server_GenHazardBorder",
        Vector((16.5, -28.5, 0.005)),
        (2.1, 1.5, 0.008),
        palette["hazard"],
        col_floors,
        bevel_width=0.004,
        bevel_segments=1,
    )
    create_beveled_box(
        "Server_GenInnerPad",
        Vector((16.5, -28.5, 0.009)),
        (1.75, 1.15, 0.008),
        palette["steel_dark"],
        col_floors,
        bevel_width=0.004,
        bevel_segments=1,
    )


# ---------------------------------------------------------------------------
# Wall & Portal Builder (Two-Tone Paneled Brutalist Walls + South Occlusion Split)
# ---------------------------------------------------------------------------

def _collect_wall_segments(manifest: dict[str, Any]):
    """
    Derive all 1-tile wall segments from manifest walkable cells & edges:
      - Horizontal segments: ('H', gx, gy_line) between (gx, gy_line-1) and (gx, gy_line)
      - Vertical segments:   ('V', gx_line, gy) between (gx_line-1, gy) and (gx_line, gy)
    """
    walkable = {(c["gx"], c["gy"]) for c in manifest["cells"] if c.get("walkable")}

    # Portal cell pairs (doors) — never place solid walls on open/door portal edges
    portal_edges: dict[tuple[tuple[int, int], tuple[int, int]], dict[str, Any]] = {}
    for p in manifest.get("portals", []):
        c0, c1 = p["cells"][0], p["cells"][1]
        a = (c0["gx"], c0["gy"])
        b = (c1["gx"], c1["gy"])
        key = (a, b) if a < b else (b, a)
        portal_edges[key] = p

    # Explicit blocking edges from manifest
    explicit_edges: set[tuple[tuple[int, int], tuple[int, int]]] = set()
    for e in manifest.get("edges", []):
        if not e.get("blocksMovement", False):
            continue
        a = (e["from"]["gx"], e["from"]["gy"])
        b = (e["to"]["gx"], e["to"]["gy"])
        key = (a, b) if a < b else (b, a)
        explicit_edges.add(key)

    h_segs: list[tuple[int, int]] = []  # (gx, gy_line)
    v_segs: list[tuple[int, int]] = []  # (gx_line, gy)

    seen_h: set[tuple[int, int]] = set()
    seen_v: set[tuple[int, int]] = set()

    for gx, gy in walkable:
        # Check 4 neighbors: N(0,-1), S(0,+1), W(-1,0), E(+1,0)
        for dx, dy in ((0, -1), (0, 1), (-1, 0), (1, 0)):
            nx, ny = gx + dx, gy + dy
            a, b = (gx, gy), (nx, ny)
            key = (a, b) if a < b else (b, a)
            if key in portal_edges:
                continue
            is_boundary = (nx, ny) not in walkable
            is_explicit = key in explicit_edges
            if not (is_boundary or is_explicit):
                continue
            if dy != 0:
                gy_line = gy if dy == -1 else gy + 1
                if (gx, gy_line) not in seen_h:
                    seen_h.add((gx, gy_line))
                    h_segs.append((gx, gy_line))
            else:
                gx_line = gx if dx == -1 else gx + 1
                if (gx_line, gy) not in seen_v:
                    seen_v.add((gx_line, gy))
                    v_segs.append((gx_line, gy))

    return h_segs, v_segs, portal_edges


def _south_wall_room_for_h_seg(gx: int, gy_line: int) -> dict[str, Any] | None:
    """
    A horizontal wall at (gx, gy_line) is the south wall of the room immediately
    north of it: cell (gx, gy_line - 1).
    """
    north_room = room_for_cell(gx, gy_line - 1)
    if north_room is None:
        return None
    # Verify (gx, gy_line) is NOT inside the same room (only exterior/south boundary)
    south_room = room_for_cell(gx, gy_line)
    if south_room is not None and south_room["roomId"] == north_room["roomId"]:
        return None
    return north_room


def _add_stylized_wall_run(
    name: str,
    orientation: str,
    fixed: int,
    start: int,
    end: int,
    dado_mat: bpy.types.Material,
    palette: dict[str, bpy.types.Material],
    col: bpy.types.Collection,
) -> None:
    """
    Build a multi-tier stylized architectural wall run:
      1. Baseboard (z=0.00..0.16, slightly proud)
      2. Lower dado panel (z=0.16..1.05, zone-tinted)
      3. Horizontal chair-rail / conduit molding (z=1.05..1.14, proud)
      4. Upper plaster/concrete wall (z=1.14..2.28)
      5. Dark beveled top cap (z=2.28..2.40, slightly proud)
      6. Subtle vertical pilasters every 2 tiles for crisp normal/AO rhythm
    """
    length = float(end - start)
    mid = (start + end) * 0.5
    t = WALL_THICKNESS

    # Slight end-cap overlap so corners join cleanly without gaps
    ext = t * 0.5

    def make_box(suffix: str, z0: float, z1: float, thick: float, mat: bpy.types.Material, bev: float = 0.015):
        zc = (z0 + z1) * 0.5
        zh = z1 - z0
        if orientation == "H":
            pos = Vector((mid, -float(fixed), zc))
            sz = (length + ext * 2.0, thick, zh)
        else:
            pos = Vector((float(fixed), -mid, zc))
            sz = (thick, length + ext * 2.0, zh)
        create_beveled_box(f"{name}_{suffix}", pos, sz, mat, col, bevel_width=bev, bevel_segments=2)

    make_box("Base", 0.00, 0.16, t + 0.03, palette["wall_baseboard"], 0.012)
    make_box("Dado", 0.16, 1.05, t, dado_mat, 0.010)
    make_box("Rail", 1.05, 1.14, t + 0.045, palette["wall_trim"], 0.014)
    make_box("Upper", 1.14, 2.28, t - 0.01, palette["wall_upper"], 0.010)
    make_box("Cap", 2.28, WALL_HEIGHT, t + 0.04, palette["wall_cap"], 0.020)

    # Vertical architectural pilasters every 2 tiles (only on runs >= 2 tiles)
    if end - start >= 2:
        for step in range(start + 1, end, 2):
            if orientation == "H":
                pos = Vector((float(step), -float(fixed), 1.18))
                sz = (0.10, t + 0.04, 2.22)
            else:
                pos = Vector((float(fixed), -float(step), 1.18))
                sz = (t + 0.04, 0.10, 2.22)
            create_beveled_box(
                f"{name}_Pil_{step}", pos, sz, palette["wall_trim"], col, bevel_width=0.012, bevel_segments=1
            )


def _merge_runs(coords: list[tuple[int, int, str]]) -> list[tuple[int, int, int, str]]:
    """Merge contiguous 1-tile segments sharing the same (fixed, group_key)."""
    by_key: dict[tuple[int, str], list[int]] = {}
    for var_c, fixed_c, grp in coords:
        by_key.setdefault((fixed_c, grp), []).append(var_c)

    runs: list[tuple[int, int, int, str]] = []
    for (fixed_c, grp), vals in by_key.items():
        vals = sorted(set(vals))
        s = vals[0]
        p = vals[0]
        for v in vals[1:]:
            if v == p + 1:
                p = v
            else:
                runs.append((fixed_c, s, p + 1, grp))
                s = p = v
        runs.append((fixed_c, s, p + 1, grp))
    return runs


def build_walls_and_doors(
    manifest: dict[str, Any],
    palette: dict[str, bpy.types.Material],
    col_walls_base: bpy.types.Collection,
    col_south_root: bpy.types.Collection,
    col_doors: bpy.types.Collection,
) -> dict[str, bpy.types.Collection]:
    h_segs, v_segs, portal_edges = _collect_wall_segments(manifest)

    # Create room dado materials + south wall collections
    dado_mats: dict[str, bpy.types.Material] = {}
    south_cols: dict[str, bpy.types.Collection] = {}
    for spec in ROOM_SPECS:
        dado_mats[spec["roomId"]] = make_flat_stylized_mat(
            f"Mat_Dado_{spec['roomId']}", spec["wallTint"], variation=0.06, noise_scale=5.0, roughness=0.68
        )
        south_cols[spec["wallObject"]] = get_or_create_collection(spec["wallObject"], col_south_root)

    default_dado = make_flat_stylized_mat("Mat_Dado_Default", (0.29, 0.34, 0.38))

    # Classify horizontal segments into south-wall occlusion groups vs north/base walls
    base_h_items: list[tuple[int, int, str]] = []
    south_h_items: dict[str, list[tuple[int, int, str]]] = {}

    for gx, gy_line in h_segs:
        s_room = _south_wall_room_for_h_seg(gx, gy_line)
        if s_room is not None:
            south_h_items.setdefault(s_room["wallObject"], []).append((gx, gy_line, s_room["roomId"]))
        else:
            # North exterior wall: tint by room immediately south of it
            n_room = room_for_cell(gx, gy_line)
            rid = n_room["roomId"] if n_room else "default"
            base_h_items.append((gx, gy_line, rid))

    # Build base horizontal walls (north boundaries)
    for idx, (gy_line, s, e, rid) in enumerate(_merge_runs(base_h_items)):
        _add_stylized_wall_run(
            f"Wall_BaseH_{idx}_{rid}",
            "H",
            gy_line,
            s,
            e,
            dado_mats.get(rid, default_dado),
            palette,
            col_walls_base,
        )

    # Build 15 south-wall occlusion collections
    for wall_obj_name, items in south_h_items.items():
        col_sw = south_cols[wall_obj_name]
        for idx, (gy_line, s, e, rid) in enumerate(_merge_runs(items)):
            _add_stylized_wall_run(
                f"{wall_obj_name}_Run{idx}",
                "H",
                gy_line,
                s,
                e,
                dado_mats.get(rid, default_dado),
                palette,
                col_sw,
            )

    # Build all vertical walls (always visible in base pass)
    v_items: list[tuple[int, int, str]] = []
    for gx_line, gy in v_segs:
        r_east = room_for_cell(gx_line, gy)
        r_west = room_for_cell(gx_line - 1, gy)
        rid = (r_east or r_west)["roomId"] if (r_east or r_west) else "default"
        v_items.append((gy, gx_line, rid))

    for idx, (gx_line, s, e, rid) in enumerate(_merge_runs(v_items)):
        _add_stylized_wall_run(
            f"Wall_BaseV_{idx}_{rid}",
            "V",
            gx_line,
            s,
            e,
            dado_mats.get(rid, default_dado),
            palette,
            col_walls_base,
        )

    # Build stylized doorframes & thresholds for all portals
    airlock_portals = [
        p for p in manifest.get("portals", []) if p.get("portalId", "").startswith("door_14_15")
    ]
    for p in manifest.get("portals", []):
        pid = p["portalId"]
        c0, c1 = p["cells"][0], p["cells"][1]
        is_airlock = pid.startswith("door_14_15")
        is_horizontal = c0["gx"] == c1["gx"]  # separates north/south cells -> wall runs along X

        if is_horizontal:
            gx = c0["gx"]
            gy_line = max(c0["gy"], c1["gy"])
            cx, cy = gx + 0.5, -float(gy_line)

            # Floor steel threshold (always on base floor!)
            thresh_mat = palette["hazard"] if is_airlock else palette["door_threshold"]
            create_beveled_box(
                f"DoorThresh_{pid}",
                Vector((cx, cy, 0.012)),
                (0.96, 0.30 if is_airlock else 0.24, 0.022),
                thresh_mat,
                col_doors,
                bevel_width=0.006,
                bevel_segments=1,
            )

            # Place door jambs & lintel inside the matching south-wall collection so they fade with it
            s_room = _south_wall_room_for_h_seg(gx, gy_line)
            target_col = south_cols[s_room["wallObject"]] if s_room else col_doors
            frame_mat = palette["airlock_steel"] if is_airlock else palette["door_frame"]
            # For 2-cell airlock, skip inner shared jamb between gx=23 and gx=24
            if not (is_airlock and gx == 24):
                create_beveled_box(
                    f"DoorJambL_{pid}",
                    Vector((gx + 0.06, cy, 1.15)),
                    (0.11, WALL_THICKNESS + 0.06, 2.30),
                    frame_mat,
                    target_col,
                    bevel_width=0.015,
                )
            if not (is_airlock and gx == 23 and len(airlock_portals) >= 2):
                create_beveled_box(
                    f"DoorJambR_{pid}",
                    Vector((gx + 0.94, cy, 1.15)),
                    (0.11, WALL_THICKNESS + 0.06, 2.30),
                    frame_mat,
                    target_col,
                    bevel_width=0.015,
                )
            # Top lintel beam
            create_beveled_box(
                f"DoorLintel_{pid}",
                Vector((cx, cy, 2.26)),
                (1.02, WALL_THICKNESS + 0.07, 0.28),
                frame_mat,
                target_col,
                bevel_width=0.018,
            )
            if is_airlock:
                # Status beacon bar on airlock lintel
                create_beveled_box(
                    f"AirlockBeacon_{pid}",
                    Vector((cx, cy - 0.12, 2.26)),
                    (0.76, 0.04, 0.08),
                    palette["screen_amber"],
                    target_col,
                    bevel_width=0.008,
                    bevel_segments=1,
                )
        else:
            # Vertical doorway (wall runs along Y)
            gx_line = max(c0["gx"], c1["gx"])
            gy = c0["gy"]
            cx, cy = float(gx_line), -(gy + 0.5)
            create_beveled_box(
                f"DoorThresh_{pid}",
                Vector((cx, cy, 0.012)),
                (0.24, 0.96, 0.022),
                palette["door_threshold"],
                col_doors,
                bevel_width=0.006,
                bevel_segments=1,
            )
            create_beveled_box(
                f"DoorJambN_{pid}",
                Vector((cx, -(gy + 0.06), 1.15)),
                (WALL_THICKNESS + 0.06, 0.11, 2.30),
                palette["door_frame"],
                col_doors,
                bevel_width=0.015,
            )
            create_beveled_box(
                f"DoorJambS_{pid}",
                Vector((cx, -(gy + 0.94), 1.15)),
                (WALL_THICKNESS + 0.06, 0.11, 2.30),
                palette["door_frame"],
                col_doors,
                bevel_width=0.015,
            )
            create_beveled_box(
                f"DoorLintel_{pid}",
                Vector((cx, cy, 2.26)),
                (WALL_THICKNESS + 0.07, 1.02, 0.28),
                palette["door_frame"],
                col_doors,
                bevel_width=0.018,
            )

    return south_cols


# ---------------------------------------------------------------------------
# Stylized Prop Builders (Anchors + Room Furniture)
# ---------------------------------------------------------------------------

def _prop_protocol_stand(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    # Heavy steel base + column + angled glowing cyan protocol lectern
    create_beveled_box(f"{name}_Base", pos + Vector((0, 0, 0.05)), (0.58, 0.50, 0.10), pal["steel_dark"], col, 0.018)
    create_beveled_box(f"{name}_Col", pos + Vector((0, 0, 0.55)), (0.20, 0.18, 0.95), pal["steel_mid"], col, 0.016)
    desk = create_beveled_box(
        f"{name}_Desk", pos + Vector((0, -0.02, 1.08)), (0.62, 0.44, 0.10), pal["steel_dark"], col, 0.018
    )
    desk.rotation_euler = Euler((math.radians(22.0), 0.0, 0.0), "XYZ")
    screen = create_beveled_box(
        f"{name}_Slate", pos + Vector((0, -0.03, 1.14)), (0.48, 0.30, 0.03), pal["screen_cyan"], col, 0.006, 1
    )
    screen.rotation_euler = Euler((math.radians(22.0), 0.0, 0.0), "XYZ")


def _prop_trash_bin(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    create_beveled_box(f"{name}_Body", pos + Vector((0, 0, 0.36)), (0.46, 0.40, 0.72), pal["steel_mid"], col, 0.025)
    create_beveled_box(f"{name}_Rim", pos + Vector((0, 0, 0.74)), (0.50, 0.44, 0.06), pal["steel_dark"], col, 0.012)
    create_beveled_box(f"{name}_Slot", pos + Vector((0, -0.14, 0.76)), (0.32, 0.14, 0.05), pal["wall_cap"], col, 0.008)


def _prop_info_terminal(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    # Compact 1-cell dual-screen retro-clinical security terminal
    create_beveled_box(f"{name}_Pedestal", pos + Vector((0, 0, 0.42)), (0.66, 0.54, 0.84), pal["steel_dark"], col, 0.025)
    create_beveled_box(f"{name}_Keyboard", pos + Vector((0, -0.22, 0.86)), (0.62, 0.24, 0.08), pal["steel_mid"], col, 0.012)
    create_beveled_box(f"{name}_MonitorBox", pos + Vector((0, 0.06, 1.16)), (0.68, 0.36, 0.54), pal["steel_mid"], col, 0.022)
    create_beveled_box(f"{name}_ScreenL", pos + Vector((-0.16, -0.13, 1.18)), (0.26, 0.03, 0.32), pal["screen_amber"], col, 0.005, 1)
    create_beveled_box(f"{name}_ScreenR", pos + Vector((0.16, -0.13, 1.18)), (0.26, 0.03, 0.32), pal["screen_cyan"], col, 0.005, 1)
    create_beveled_box(f"{name}_Led", pos + Vector((0.24, -0.13, 0.96)), (0.08, 0.03, 0.04), pal["led_green"], col, 0.004, 1)


def _prop_generator(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    # Hero industrial turbine generator (fits cleanly on 1.6x1.0 footprint at (16, 28))
    create_beveled_box(f"{name}_Skid", pos + Vector((0, 0, 0.09)), (1.58, 0.96, 0.18), pal["steel_dark"], col, 0.02)
    # Main ochre engine housing
    create_beveled_box(f"{name}_Core", pos + Vector((-0.18, 0.0, 0.58)), (0.96, 0.72, 0.82), pal["gen_ochre"], col, 0.035)
    # Horizontal turbine drum on east side
    create_cylinder(
        f"{name}_Turbine",
        pos + Vector((0.46, 0.0, 0.58)),
        0.34,
        0.58,
        pal["gen_olive"],
        col,
        segments=20,
        rot_euler=(0.0, math.radians(90.0), 0.0),
    )
    # Cooling fins along top of housing
    for i in range(4):
        fx = -0.52 + i * 0.22
        create_beveled_box(
            f"{name}_Fin{i}", pos + Vector((fx, 0.0, 1.03)), (0.09, 0.64, 0.14), pal["steel_dark"], col, 0.01
        )
    # Copper busbars + exhaust stack
    create_cylinder(f"{name}_Exhaust", pos + Vector((-0.55, 0.24, 1.24)), 0.08, 0.68, pal["steel_mid"], col, 12)
    create_cylinder(f"{name}_Coil1", pos + Vector((0.12, -0.34, 0.58)), 0.06, 0.56, pal["copper"], col, 10)
    create_cylinder(f"{name}_Coil2", pos + Vector((0.28, -0.34, 0.58)), 0.06, 0.56, pal["copper"], col, 10)
    # Control gauge box on south face
    create_beveled_box(f"{name}_GaugeBox", pos + Vector((-0.26, -0.39, 0.64)), (0.42, 0.10, 0.34), pal["steel_dark"], col, 0.012)
    create_beveled_box(f"{name}_Gauge", pos + Vector((-0.26, -0.44, 0.68)), (0.28, 0.03, 0.14), pal["screen_amber"], col, 0.004, 1)
    create_beveled_box(f"{name}_Led", pos + Vector((-0.34, -0.44, 0.54)), (0.08, 0.03, 0.05), pal["led_green"], col, 0.004, 1)


def _prop_server_diagnostics_rack(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    # Tall retro-sci-fi tape/diagnostics mainframe rack
    create_beveled_box(f"{name}_Frame", pos + Vector((0, 0, 0.92)), (0.76, 0.62, 1.84), pal["steel_dark"], col, 0.025)
    create_beveled_box(f"{name}_Face", pos + Vector((0, -0.29, 0.95)), (0.64, 0.06, 1.62), pal["steel_mid"], col, 0.012)
    # Dual magnetic tape reels
    create_cylinder(
        f"{name}_ReelL", pos + Vector((-0.16, -0.34, 1.46)), 0.13, 0.06, pal["steel_light"], col, 16, (math.radians(90), 0, 0)
    )
    create_cylinder(
        f"{name}_ReelR", pos + Vector((0.16, -0.34, 1.46)), 0.13, 0.06, pal["steel_light"], col, 16, (math.radians(90), 0, 0)
    )
    # Diagnostics screen & status LEDs
    create_beveled_box(f"{name}_Screen", pos + Vector((0, -0.33, 1.02)), (0.48, 0.04, 0.28), pal["screen_cyan"], col, 0.005, 1)
    create_beveled_box(f"{name}_Tray", pos + Vector((0, -0.40, 0.78)), (0.54, 0.22, 0.06), pal["steel_dark"], col, 0.01)
    create_beveled_box(f"{name}_Led1", pos + Vector((-0.18, -0.33, 1.70)), (0.10, 0.03, 0.05), pal["led_green"], col, 0.004, 1)
    create_beveled_box(f"{name}_Led2", pos + Vector((0.02, -0.33, 1.70)), (0.10, 0.03, 0.05), pal["screen_amber"], col, 0.004, 1)


def _prop_locked_cabinet(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    # Heavy reinforced storage locker with glowing amber keypad
    create_beveled_box(f"{name}_Body", pos + Vector((0, 0, 0.85)), (0.86, 0.58, 1.70), pal["steel_mid"], col, 0.025)
    create_beveled_box(f"{name}_DoorL", pos + Vector((-0.20, -0.29, 0.85)), (0.37, 0.05, 1.54), pal["steel_dark"], col, 0.01)
    create_beveled_box(f"{name}_DoorR", pos + Vector((0.20, -0.29, 0.85)), (0.37, 0.05, 1.54), pal["steel_dark"], col, 0.01)
    create_beveled_box(f"{name}_Keypad", pos + Vector((0.12, -0.33, 1.08)), (0.14, 0.04, 0.20), pal["screen_amber"], col, 0.005, 1)
    create_beveled_box(f"{name}_Stripe", pos + Vector((0, -0.30, 1.62)), (0.80, 0.04, 0.08), pal["hazard"], col, 0.005, 1)


def _prop_notice_board(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    # Freestanding institutional notice board with pinned code sheet
    create_beveled_box(f"{name}_LegL", pos + Vector((-0.34, 0, 0.65)), (0.07, 0.40, 1.30), pal["steel_dark"], col, 0.01)
    create_beveled_box(f"{name}_LegR", pos + Vector((0.34, 0, 0.65)), (0.07, 0.40, 1.30), pal["steel_dark"], col, 0.01)
    create_beveled_box(f"{name}_Frame", pos + Vector((0, 0, 1.15)), (0.88, 0.10, 0.68), pal["steel_mid"], col, 0.015)
    create_beveled_box(f"{name}_Cork", pos + Vector((0, -0.05, 1.15)), (0.76, 0.04, 0.56), pal["cork"], col, 0.006, 1)
    # Pinned notices (including highlighted amber code card)
    create_beveled_box(f"{name}_Note1", pos + Vector((-0.20, -0.075, 1.22)), (0.20, 0.02, 0.24), pal["paper"], col, 0.003, 1)
    create_beveled_box(f"{name}_NoteCode", pos + Vector((0.14, -0.078, 1.16)), (0.24, 0.02, 0.26), pal["screen_amber"], col, 0.003, 1)
    create_beveled_box(f"{name}_Note3", pos + Vector((-0.14, -0.075, 0.98)), (0.18, 0.02, 0.14), pal["paper"], col, 0.003, 1)


def _prop_wc_note_stand(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    # Compact utility shelf with visible employee note
    create_beveled_box(f"{name}_Table", pos + Vector((0, 0, 0.42)), (0.56, 0.46, 0.84), pal["steel_light"], col, 0.02)
    create_beveled_box(f"{name}_Clipboard", pos + Vector((0, -0.02, 0.86)), (0.28, 0.34, 0.03), pal["wood_desk"], col, 0.005, 1, 0.18)
    create_beveled_box(f"{name}_Note", pos + Vector((0, -0.02, 0.88)), (0.22, 0.26, 0.02), pal["paper"], col, 0.003, 1, 0.18)


def _prop_bench(name: str, pos: Vector, length: float, along_x: bool, seat_mat: bpy.types.Material, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    sx, sy = (length, 0.46) if along_x else (0.46, length)
    create_beveled_box(f"{name}_Seat", pos + Vector((0, 0, 0.42)), (sx, sy, 0.10), seat_mat, col, 0.02)
    off = length * 0.38
    for sign, tag in ((-1.0, "A"), (1.0, "B")):
        lp = pos + (Vector((sign * off, 0, 0.19)) if along_x else Vector((0, sign * off, 0.19)))
        lsz = (0.10, 0.38, 0.38) if along_x else (0.38, 0.10, 0.38)
        create_beveled_box(f"{name}_Leg{tag}", lp, lsz, pal["steel_dark"], col, 0.01)


def _prop_shelving_unit(name: str, pos: Vector, along_x: bool, pal: dict[str, bpy.types.Material], col: bpy.types.Collection, seed: int = 0):
    sx, sy = (1.65, 0.56) if along_x else (0.56, 1.65)
    # 4 corner posts
    hx, hy = sx * 0.46, sy * 0.46
    for i, (px, py) in enumerate(((-hx, -hy), (hx, -hy), (-hx, hy), (hx, hy))):
        create_beveled_box(f"{name}_P{i}", pos + Vector((px, py, 0.88)), (0.06, 0.06, 1.76), pal["steel_dark"], col, 0.008, 1)
    # 3 shelves
    for s_idx, z in enumerate((0.22, 0.86, 1.50)):
        create_beveled_box(f"{name}_S{s_idx}", pos + Vector((0, 0, z)), (sx, sy, 0.05), pal["steel_mid"], col, 0.008, 1)
    # Stylized supply crates on shelves
    crate_mats = [pal["crate_olive"], pal["crate_rust"], pal["crate_slate"]]
    offsets = [(-0.42, 0.44), (0.36, 0.44), (-0.18, 1.08), (0.42, 1.08), (0.0, 1.70)]
    for ci, (off, cz) in enumerate(offsets):
        cpos = pos + (Vector((off, 0, cz)) if along_x else Vector((0, off, cz)))
        csz = (0.46, 0.40, 0.36) if along_x else (0.40, 0.46, 0.36)
        create_beveled_box(
            f"{name}_C{ci}", cpos, csz, crate_mats[(ci + seed) % len(crate_mats)], col, 0.02, 2
        )


def _prop_locker_bank(name: str, pos: Vector, count: int, along_x: bool, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    unit = 0.56
    for i in range(count):
        off = (i - (count - 1) * 0.5) * unit
        lpos = pos + (Vector((off, 0, 0.88)) if along_x else Vector((0, off, 0.88)))
        lsz = (unit - 0.04, 0.48, 1.76) if along_x else (0.48, unit - 0.04, 1.76)
        mat = pal["steel_mid"] if i % 2 == 0 else pal["steel_dark"]
        create_beveled_box(f"{name}_{i}", lpos, lsz, mat, col, 0.018)


def _prop_potted_plant(name: str, pos: Vector, pal: dict[str, bpy.types.Material], col: bpy.types.Collection):
    create_beveled_box(f"{name}_Pot", pos + Vector((0, 0, 0.26)), (0.48, 0.48, 0.52), pal["steel_mid"], col, 0.025)
    create_cylinder(f"{name}_Stem", pos + Vector((0, 0, 0.68)), 0.05, 0.46, pal["wood_desk"], col, 8)
    for idx, (dx, dy, dz, r) in enumerate(((0, 0, 1.02, 0.28), (-0.16, 0.10, 0.90, 0.20), (0.16, -0.08, 0.92, 0.21))):
        bm = bmesh.new()
        bmesh.ops.create_icosphere(bm, subdivisions=2, radius=r)
        mesh = bpy.data.meshes.new(f"{name}_Leaf{idx}")
        bm.to_mesh(mesh)
        bm.free()
        obj = bpy.data.objects.new(f"{name}_Leaf{idx}", mesh)
        obj.location = pos + Vector((dx, dy, dz))
        obj.data.materials.append(pal["plant_leaf"])
        link_object(obj, col)


def build_anchors_and_props(
    manifest: dict[str, Any],
    pal: dict[str, bpy.types.Material],
    col_props: bpy.types.Collection,
) -> None:
    # 1. Build all manifest anchors dynamically at their exact manifest cell centers
    for a in manifest.get("anchors", []):
        aid = a["anchorId"]
        kind = a["kind"]
        pos = cell_center(a["cell"]["gx"], a["cell"]["gy"], 0.0)

        if kind == "protocol_stand":
            _prop_protocol_stand(f"Anchor_{aid}", pos, pal, col_props)
        elif kind == "trash_bin":
            _prop_trash_bin(f"Anchor_{aid}", pos, pal, col_props)
        elif kind == "info_terminal":
            _prop_info_terminal(f"Anchor_{aid}", pos, pal, col_props)
        elif kind == "generator":
            _prop_generator(f"Anchor_{aid}", pos, pal, col_props)
        elif aid == "task_waiting_code_notice":
            _prop_notice_board(f"Anchor_{aid}", pos, pal, col_props)
        elif aid == "task_storage_cabinet":
            _prop_locked_cabinet(f"Anchor_{aid}", pos, pal, col_props)
        elif aid == "task_server_diagnostics":
            _prop_server_diagnostics_rack(f"Anchor_{aid}", pos, pal, col_props)
        elif aid == "task_wc_male_note":
            _prop_wc_note_stand(f"Anchor_{aid}", pos, pal, col_props)
        # airlock_door_main and evacuation_zone_airlock are architectural (built in walls/floors)

    # 2. Room-specific stylized furniture & storytelling props (all clear of doors & spawns!)

    # 01 Hall (18..22, 2..8): benches along side walls, directory plaque on north wall
    _prop_bench("Hall_BenchW", g2b(18.35, 6.2), 1.8, False, pal["vinyl_teal"], pal, col_props)
    _prop_bench("Hall_BenchE", g2b(22.65, 6.2), 1.8, False, pal["vinyl_teal"], pal, col_props)
    create_beveled_box("Hall_Plaque", g2b(20.5, 2.16, 1.35), (1.4, 0.08, 0.65), pal["steel_dark"], col_props, 0.015)
    create_beveled_box("Hall_PlaqueFace", g2b(20.5, 2.21, 1.35), (1.18, 0.03, 0.48), pal["screen_cyan"], col_props, 0.005, 1)

    # 02 Waiting Room (24..31, 3..14): benches, coffee table, concrete planter
    _prop_bench("Wait_BenchN1", g2b(26.5, 3.45), 2.2, True, pal["vinyl_teal"], pal, col_props)
    _prop_bench("Wait_BenchN2", g2b(29.3, 3.45), 2.2, True, pal["vinyl_teal"], pal, col_props)
    _prop_bench("Wait_BenchE1", g2b(31.5, 6.5), 2.2, False, pal["vinyl_teal"], pal, col_props)
    _prop_bench("Wait_BenchE2", g2b(31.5, 10.5), 2.2, False, pal["vinyl_teal"], pal, col_props)
    create_beveled_box("Wait_TableTop", g2b(27.5, 6.8, 0.44), (1.35, 0.78, 0.08), pal["wood_desk"], col_props, 0.018)
    create_beveled_box("Wait_TableBase", g2b(27.5, 6.8, 0.20), (0.95, 0.48, 0.40), pal["steel_dark"], col_props, 0.015)
    _prop_potted_plant("Wait_Plant", g2b(31.35, 3.65), pal, col_props)

    # 03 Reception (15..23, 9..17): L-shaped reception counter + CRT monitor + planter
    create_beveled_box("Rec_DeskMain", g2b(21.7, 10.4, 0.50), (2.2, 0.72, 1.00), pal["wood_desk"], col_props, 0.025)
    create_beveled_box("Rec_DeskTrim", g2b(21.7, 10.4, 1.02), (2.28, 0.78, 0.06), pal["steel_light"], col_props, 0.014)
    create_beveled_box("Rec_CRT", g2b(21.3, 10.35, 1.24), (0.44, 0.38, 0.38), pal["steel_mid"], col_props, 0.02)
    create_beveled_box("Rec_CRTScreen", g2b(21.3, 10.55, 1.24), (0.34, 0.03, 0.26), pal["screen_cyan"], col_props, 0.005, 1)
    _prop_potted_plant("Rec_Plant", g2b(15.55, 9.65), pal, col_props)

    # 04 Admin Office (20..26, 15..20): executive desk + filing cabinets
    create_beveled_box("Admin_Desk", g2b(25.3, 16.5, 0.40), (1.65, 0.88, 0.80), pal["wood_desk"], col_props, 0.022)
    create_beveled_box("Admin_CRT", g2b(25.6, 16.3, 0.98), (0.42, 0.36, 0.36), pal["steel_mid"], col_props, 0.018)
    create_beveled_box("Admin_Chair", g2b(25.3, 17.55, 0.45), (0.50, 0.50, 0.90), pal["vinyl_rust"], col_props, 0.03)
    for fi in range(3):
        create_beveled_box(
            f"Admin_FileCab{fi}", g2b(21.1 + fi * 0.62, 15.42, 0.68), (0.56, 0.58, 1.36), pal["steel_mid"], col_props, 0.018
        )

    # 05 Security (15..19, 18..25): 5 doors -> keep center completely open! Only corner monitor rack.
    create_beveled_box("Sec_CornerRack", g2b(15.45, 18.45, 0.86), (0.62, 0.56, 1.72), pal["steel_dark"], col_props, 0.02)
    create_beveled_box("Sec_CornerLed", g2b(15.45, 18.74, 1.35), (0.44, 0.03, 0.24), pal["screen_amber"], col_props, 0.005, 1)

    # 06 Server Room (11..20, 26..29): server racks along west & north-west walls (clear of doors 14 & 17)
    for si in range(3):
        create_beveled_box(
            f"Srv_RackW{si}", g2b(11.45, 26.8 + si * 0.92, 0.92), (0.62, 0.78, 1.84), pal["steel_dark"], col_props, 0.02
        )
        create_beveled_box(
            f"Srv_LedW{si}", g2b(11.77, 26.8 + si * 0.92, 1.45), (0.03, 0.45, 0.10), pal["led_green"], col_props, 0.004, 1
        )
    create_beveled_box("Srv_RackN1", g2b(12.6, 26.42, 0.92), (0.78, 0.58, 1.84), pal["steel_dark"], col_props, 0.02)
    create_beveled_box("Srv_LedN1", g2b(12.6, 26.72, 1.45), (0.48, 0.03, 0.12), pal["screen_cyan"], col_props, 0.004, 1)

    # 07 Storage (2..14, 18..25): shelving rows & crates (clear of doors at (6,18), (14,22), (14,26))
    _prop_shelving_unit("Stor_ShelfW1", g2b(2.55, 20.0), False, pal, col_props, seed=0)
    _prop_shelving_unit("Stor_ShelfW2", g2b(2.55, 22.8), False, pal, col_props, seed=1)
    _prop_shelving_unit("Stor_ShelfN1", g2b(4.1, 18.52), True, pal, col_props, seed=2)
    _prop_shelving_unit("Stor_ShelfN2", g2b(10.0, 18.52), True, pal, col_props, seed=0)
    _prop_shelving_unit("Stor_ShelfS1", g2b(5.2, 25.35), True, pal, col_props, seed=1)
    # Cargo pallet in center-west
    create_beveled_box("Stor_Pallet", g2b(5.4, 22.2, 0.07), (1.10, 0.95, 0.14), pal["wood_bench"], col_props, 0.01)
    create_beveled_box("Stor_Box1", g2b(5.15, 22.15, 0.42), (0.50, 0.52, 0.56), pal["crate_olive"], col_props, 0.02)
    create_beveled_box("Stor_Box2", g2b(5.68, 22.30, 0.36), (0.44, 0.44, 0.44), pal["crate_rust"], col_props, 0.02)

    # 08 WC Male (0..4, 12..17) & 09 WC Female (0..4, 6..11): cubicles + sinks
    for prefix, y_base in (("WCM", 12), ("WCF", 6)):
        # Two stall partitions along west wall
        for idx, dy in enumerate((0.8, 2.2)):
            create_beveled_box(
                f"{prefix}_StallDiv{idx}", g2b(0.75, y_base + dy + 0.65, 0.95), (1.35, 0.08, 1.90), pal["steel_light"], col_props, 0.01
            )
            create_beveled_box(
                f"{prefix}_Toilet{idx}", g2b(0.42, y_base + dy, 0.24), (0.52, 0.40, 0.48), pal["ceramic_white"], col_props, 0.04
            )
        # Washbasin counter along north wall
        create_beveled_box(f"{prefix}_SinkCounter", g2b(2.7, y_base + 0.38, 0.42), (1.75, 0.54, 0.84), pal["steel_light"], col_props, 0.02)
        create_beveled_box(f"{prefix}_Basin1", g2b(2.25, y_base + 0.38, 0.85), (0.48, 0.36, 0.06), pal["ceramic_white"], col_props, 0.015)
        create_beveled_box(f"{prefix}_Basin2", g2b(3.15, y_base + 0.38, 0.85), (0.48, 0.36, 0.06), pal["ceramic_white"], col_props, 0.015)

    # 10 Buffet (8..14, 9..17): service counter + dining tables
    create_beveled_box("Buf_Counter", g2b(11.3, 9.52, 0.48), (4.2, 0.78, 0.96), pal["steel_light"], col_props, 0.025)
    create_beveled_box("Buf_CounterTop", g2b(11.3, 9.52, 0.98), (4.28, 0.84, 0.06), pal["steel_dark"], col_props, 0.014)
    create_cylinder("Buf_Urn", g2b(10.0, 9.52, 1.24), 0.18, 0.46, pal["steel_mid"], col_props, 16)
    for ti, ty in enumerate((13.6, 15.8)):
        create_beveled_box(f"Buf_Table{ti}", g2b(12.6, ty, 0.40), (1.50, 0.82, 0.08), pal["wood_bench"], col_props, 0.018)
        create_beveled_box(f"Buf_TBase{ti}", g2b(12.6, ty, 0.20), (0.90, 0.40, 0.40), pal["steel_dark"], col_props, 0.014)
        for si, sx in enumerate((12.2, 13.0)):
            create_cylinder(f"Buf_Stool{ti}_{si}N", g2b(sx, ty - 0.62, 0.24), 0.16, 0.48, pal["vinyl_rust"], col_props, 12)
            create_cylinder(f"Buf_Stool{ti}_{si}S", g2b(sx, ty + 0.62, 0.24), 0.16, 0.48, pal["vinyl_rust"], col_props, 12)

    # 11 Wardrobe (8..14, 0..8): steel locker banks + changing benches
    _prop_locker_bank("Ward_LockersW", g2b(8.42, 4.0), 8, False, pal, col_props)
    _prop_locker_bank("Ward_LockersN", g2b(11.5, 0.42), 7, True, pal, col_props)
    _prop_bench("Ward_Bench1", g2b(10.2, 2.6), 1.9, True, pal["wood_bench"], pal, col_props)
    _prop_bench("Ward_Bench2", g2b(13.2, 2.6), 1.9, True, pal["wood_bench"], pal, col_props)

    # 14 Inspection (20..26, 21..25): walkthrough scanner arch + X-ray luggage belt
    # Scanner arch at x=23.5, y=23.4 (clear gap through center!)
    create_beveled_box("Insp_ArchL", g2b(22.75, 23.4, 1.05), (0.24, 0.56, 2.10), pal["steel_mid"], col_props, 0.02)
    create_beveled_box("Insp_ArchR", g2b(24.25, 23.4, 1.05), (0.24, 0.56, 2.10), pal["steel_mid"], col_props, 0.02)
    create_beveled_box("Insp_ArchTop", g2b(23.5, 23.4, 2.04), (1.78, 0.60, 0.24), pal["steel_dark"], col_props, 0.02)
    create_beveled_box("Insp_ArchLed", g2b(23.5, 23.71, 2.04), (0.90, 0.03, 0.08), pal["led_green"], col_props, 0.005, 1)
    # X-ray conveyor along east wall
    create_beveled_box("Insp_Belt", g2b(26.15, 23.3, 0.38), (0.82, 2.40, 0.76), pal["steel_dark"], col_props, 0.02)
    create_beveled_box("Insp_Tunnel", g2b(26.15, 23.3, 0.94), (0.86, 1.05, 0.62), pal["steel_mid"], col_props, 0.025)

    # 15 Airlock (21..26, 26..29): decontamination pressure tanks along west & east walls
    for side, gx_t in (("W", 21.48), ("E", 26.52)):
        for ti, gy_t in enumerate((27.0, 28.0, 29.0)):
            create_cylinder(f"Air_Tank_{side}{ti}", g2b(gx_t, gy_t, 0.85), 0.24, 1.70, pal["airlock_steel"], col_props, 16)
            create_cylinder(f"Air_Cap_{side}{ti}", g2b(gx_t, gy_t, 1.72), 0.14, 0.14, pal["gen_ochre"], col_props, 12)


# ---------------------------------------------------------------------------
# Camera & Lighting Setup (Exact Oblique Calibration)
# ---------------------------------------------------------------------------

def setup_camera_and_lighting(manifest: dict[str, Any]) -> bpy.types.Object:
    proj = manifest["visuals"]["projection"]
    origin_x = float(proj["originX"])
    origin_y = float(proj["originY"])
    tile_w = float(proj["tileWidth"])
    tile_d = float(proj["tileDepth"])

    ortho_scale = CANVAS_W / tile_w  # 2240 / 64 = 35.0
    pitch = math.acos(tile_d / tile_w)  # arccos(40/64) = 0.89566479 rad

    # Screen center (CANVAS_W/2, CANVAS_H/2) maps to floor point (cx_grid, cy_grid)
    cx_grid = (CANVAS_W * 0.5 - origin_x) / tile_w   # 16.0
    cy_grid = (CANVAS_H * 0.5 - origin_y) / tile_d   # 13.5

    target = Vector((cx_grid, -cy_grid, 0.0))
    cam_pos = target + Vector((0.0, -CAMERA_DISTANCE * math.sin(pitch), CAMERA_DISTANCE * math.cos(pitch)))

    cam_data = bpy.data.cameras.new("Floor1_OrthoCam")
    cam_data.type = "ORTHO"
    cam_data.ortho_scale = ortho_scale
    cam_data.clip_start = 0.1
    cam_data.clip_end = 200.0

    cam_obj = bpy.data.objects.new("Floor1_OrthoCam", cam_data)
    cam_obj.location = cam_pos
    cam_obj.rotation_euler = Euler((pitch, 0.0, 0.0), "XYZ")
    bpy.context.scene.collection.objects.link(cam_obj)
    bpy.context.scene.camera = cam_obj

    # Soft directional + ambient world light (used ONLY for south-wall overlays & viewport preview)
    world = bpy.data.worlds.new("Floor1_World")
    world.use_nodes = True
    bg = world.node_tree.nodes.get("Background")
    if bg:
        bg.inputs["Color"].default_value = (0.38, 0.42, 0.46, 1.0)
        bg.inputs["Strength"].default_value = 0.65
    bpy.context.scene.world = world

    sun_data = bpy.data.lights.new("SouthWall_KeySun", type="SUN")
    sun_data.energy = 2.4
    sun_data.color = (0.98, 0.96, 0.92)
    sun_obj = bpy.data.objects.new("SouthWall_KeySun", sun_data)
    sun_obj.rotation_euler = Euler((math.radians(38.0), math.radians(-18.0), math.radians(15.0)), "XYZ")
    bpy.context.scene.collection.objects.link(sun_obj)

    return cam_obj


# ---------------------------------------------------------------------------
# Override Shaders (Normal, AO, Height)
# ---------------------------------------------------------------------------

def build_normal_override_mat() -> bpy.types.Material:
    """
    Calibrated to PixiRenderer.ts & existing floor-1-normal.png:
      Floor (0,0,+1)           -> RGB (0.5, 0.5, 1.0)
      South-facing wall (0,-1,0) -> RGB (0.5, 1.0, 0.5)
    Formula: ((nx)*0.5 + 0.5, (-ny)*0.5 + 0.5, (nz)*0.5 + 0.5)
    """
    mat = bpy.data.materials.new("Override_Normal")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Normal"], sep.inputs["Vector"])

    def map_ch(sock, mul: float, add: float, x_pos: int, y_pos: int):
        n = nt.nodes.new("ShaderNodeMath")
        n.operation = "MULTIPLY_ADD"
        n.use_clamp = True
        n.location = (x_pos, y_pos)
        n.inputs[1].default_value = mul
        n.inputs[2].default_value = add
        nt.links.new(sock, n.inputs[0])
        return n.outputs["Value"]

    rx = map_ch(sep.outputs["X"], 0.5, 0.5, 0, 120)
    ry = map_ch(sep.outputs["Y"], -0.5, 0.5, 0, 0)
    rz = map_ch(sep.outputs["Z"], 0.5, 0.5, 0, -120)

    comb = nt.nodes.new("ShaderNodeCombineColor")
    comb.location = (220, 0)
    nt.links.new(rx, comb.inputs["Red"])
    nt.links.new(ry, comb.inputs["Green"])
    nt.links.new(rz, comb.inputs["Blue"])

    emis = nt.nodes.new("ShaderNodeEmission")
    emis.location = (420, 0)
    emis.inputs["Strength"].default_value = 1.0
    nt.links.new(comb.outputs["Color"], emis.inputs["Color"])

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (620, 0)
    nt.links.new(emis.outputs["Emission"], out.inputs["Surface"])
    return mat


def build_ao_override_mat() -> bpy.types.Material:
    mat = bpy.data.materials.new("Override_AO")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    ao = nt.nodes.new("ShaderNodeAmbientOcclusion")
    ao.samples = 16
    ao.inside = False
    ao.only_local = False
    ao.inputs["Distance"].default_value = 0.85

    power = nt.nodes.new("ShaderNodeMath")
    power.operation = "POWER"
    power.use_clamp = True
    power.location = (180, 0)
    power.inputs[1].default_value = 1.35
    nt.links.new(ao.outputs["AO"], power.inputs[0])

    comb = nt.nodes.new("ShaderNodeCombineColor")
    comb.location = (360, 0)
    nt.links.new(power.outputs["Value"], comb.inputs["Red"])
    nt.links.new(power.outputs["Value"], comb.inputs["Green"])
    nt.links.new(power.outputs["Value"], comb.inputs["Blue"])

    emis = nt.nodes.new("ShaderNodeEmission")
    emis.location = (540, 0)
    emis.inputs["Strength"].default_value = 1.0
    nt.links.new(comb.outputs["Color"], emis.inputs["Color"])

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (740, 0)
    nt.links.new(emis.outputs["Emission"], out.inputs["Surface"])
    return mat


def build_height_override_mat() -> bpy.types.Material:
    mat = bpy.data.materials.new("Override_Height")
    mat.use_nodes = True
    nt = mat.node_tree
    nt.nodes.clear()

    geom = nt.nodes.new("ShaderNodeNewGeometry")
    sep = nt.nodes.new("ShaderNodeSeparateXYZ")
    nt.links.new(geom.outputs["Position"], sep.inputs["Vector"])

    div = nt.nodes.new("ShaderNodeMath")
    div.operation = "DIVIDE"
    div.use_clamp = True
    div.location = (180, 0)
    div.inputs[1].default_value = WALL_HEIGHT
    nt.links.new(sep.outputs["Z"], div.inputs[0])

    comb = nt.nodes.new("ShaderNodeCombineColor")
    comb.location = (360, 0)
    nt.links.new(div.outputs["Value"], comb.inputs["Red"])
    nt.links.new(div.outputs["Value"], comb.inputs["Green"])
    nt.links.new(div.outputs["Value"], comb.inputs["Blue"])

    emis = nt.nodes.new("ShaderNodeEmission")
    emis.location = (540, 0)
    emis.inputs["Strength"].default_value = 1.0
    nt.links.new(comb.outputs["Color"], emis.inputs["Color"])

    out = nt.nodes.new("ShaderNodeOutputMaterial")
    out.location = (740, 0)
    nt.links.new(emis.outputs["Emission"], out.inputs["Surface"])
    return mat


# ---------------------------------------------------------------------------
# Rendering & Pillow-Free NumPy Packing / Auto-Cropping
# ---------------------------------------------------------------------------

def configure_render_engine(samples: int) -> None:
    scene = bpy.context.scene
    scene.render.engine = "BLENDER_EEVEE_NEXT"
    scene.eevee.taa_render_samples = samples
    scene.render.resolution_x = CANVAS_W
    scene.render.resolution_y = CANVAS_H
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "PNG"
    scene.render.image_settings.color_mode = "RGBA"
    scene.render.image_settings.color_depth = "8"
    scene.render.image_settings.compression = 15
    scene.view_settings.look = "None"
    scene.view_settings.exposure = 0.0
    scene.view_settings.gamma = 1.0


def _set_collection_render_visible(col: bpy.types.Collection, visible: bool) -> None:
    col.hide_render = not visible
    col.hide_viewport = not visible
    for child in col.children:
        _set_collection_render_visible(child, visible)


def _load_rgba_array(filepath: Path) -> np.ndarray:
    """Load PNG via bpy.data.images into float32 array (H, W, 4), top-down row order."""
    img = bpy.data.images.load(str(filepath), check_existing=False)
    img.colorspace_settings.name = "Non-Color"
    w, h = img.size[0], img.size[1]
    buf = np.empty(w * h * 4, dtype=np.float32)
    img.pixels.foreach_get(buf)
    bpy.data.images.remove(img)
    arr = buf.reshape((h, w, 4))
    return arr[::-1].copy()  # Flip from Blender bottom-up to standard top-down


def _save_rgba_array(arr_top_down: np.ndarray, filepath: Path) -> None:
    """Save float32 (H, W, 4) top-down array verbatim to PNG via bpy.data.images (zero Pillow, no gamma shift)."""
    h, w, _ = arr_top_down.shape
    flipped = np.ascontiguousarray(arr_top_down[::-1], dtype=np.float32)
    img = bpy.data.images.new(name=f"TmpSave_{filepath.stem}", width=w, height=h, alpha=True, float_buffer=False)
    img.colorspace_settings.name = "Non-Color"
    img.pixels.foreach_set(flipped.ravel())
    img.filepath_raw = str(filepath)
    img.file_format = "PNG"

    scene = bpy.context.scene
    prev_vt = scene.view_settings.view_transform
    scene.view_settings.view_transform = "Raw"
    img.save()
    scene.view_settings.view_transform = prev_vt
    bpy.data.images.remove(img)


def pack_data_texture(ao_path: Path, height_path: Path, data_out: Path) -> None:
    ao = _load_rgba_array(ao_path)
    ht = _load_rgba_array(height_path)
    out = np.zeros_like(ao)
    out[:, :, 0] = np.clip(ao[:, :, 0], 0.0, 1.0)       # R = AO
    out[:, :, 1] = np.clip(ht[:, :, 0], 0.0, 1.0)       # G = Height
    out[:, :, 2] = 0.0                                  # B = 0
    out[:, :, 3] = 1.0                                  # A = 1
    _save_rgba_array(out, data_out)


def render_all_passes(
    out_dir: Path,
    col_base_all: list[bpy.types.Collection],
    col_south_root: bpy.types.Collection,
    south_cols: dict[str, bpy.types.Collection],
    skip_walls: bool = False,
) -> None:
    scene = bpy.context.scene
    vl = scene.view_layers[0]

    out_dir.mkdir(parents=True, exist_ok=True)
    walls_dir = out_dir / "walls"
    walls_dir.mkdir(parents=True, exist_ok=True)

    # --- Base passes: hide all 15 south walls, show floors + base walls + doors + props ---
    for c in col_base_all:
        _set_collection_render_visible(c, True)
    _set_collection_render_visible(col_south_root, False)
    scene.render.film_transparent = False
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.04, 0.05, 0.06, 1.0)

    # 1. Albedo (unlit stylized diffuse)
    set_material_lighting_mode(lit=False)
    vl.material_override = None
    scene.view_settings.view_transform = "Standard"
    scene.render.filepath = str(out_dir / "floor-1-albedo.png")
    bpy.ops.render.render(write_still=True)

    # 2. Normal (Raw linear)
    mat_norm = build_normal_override_mat()
    vl.material_override = mat_norm
    scene.view_settings.view_transform = "Raw"
    scene.render.filepath = str(out_dir / "floor-1-normal.png")
    bpy.ops.render.render(write_still=True)

    # 3. AO (Raw linear)
    mat_ao = build_ao_override_mat()
    vl.material_override = mat_ao
    scene.view_settings.view_transform = "Raw"
    scene.render.filepath = str(out_dir / "floor-1-ao.png")
    bpy.ops.render.render(write_still=True)

    # 4. Height (Raw linear)
    mat_ht = build_height_override_mat()
    vl.material_override = mat_ht
    scene.view_settings.view_transform = "Raw"
    scene.render.filepath = str(out_dir / "floor-1-height.png")
    bpy.ops.render.render(write_still=True)

    # 5. Pack floor-1-data.png (R=AO, G=Height, B=0, A=1)
    vl.material_override = None
    pack_data_texture(out_dir / "floor-1-ao.png", out_dir / "floor-1-height.png", out_dir / "floor-1-data.png")

    # --- South-wall occlusion overlays (15 transparent auto-cropped PNGs) ---
    if skip_walls:
        return

    for c in col_base_all:
        _set_collection_render_visible(c, False)
    col_south_root.hide_render = False
    col_south_root.hide_viewport = False
    for sw_col in south_cols.values():
        _set_collection_render_visible(sw_col, False)

    set_material_lighting_mode(lit=True)
    scene.render.film_transparent = True
    scene.view_settings.view_transform = "Standard"
    scene.world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.38, 0.42, 0.46, 1.0)

    crop_map: dict[str, dict[str, int]] = {}
    room_by_num = {r["roomNum"]: r for r in ROOM_SPECS}
    tmp_full = out_dir / "_tmp_south_wall_full.png"

    for spec in sorted(ROOM_SPECS, key=lambda r: r["roomNum"]):
        wname = spec["wallObject"]
        sw_col = south_cols[wname]
        _set_collection_render_visible(sw_col, True)

        scene.render.filepath = str(tmp_full)
        bpy.ops.render.render(write_still=True)

        arr = _load_rgba_array(tmp_full)
        alpha_mask = arr[:, :, 3] > 0.01
        ys, xs = np.where(alpha_mask)

        tex_filename = Path(spec["texture"]).name
        out_wall_path = walls_dir / tex_filename

        if len(xs) > 0 and len(ys) > 0:
            pad = 2
            x0 = max(0, int(xs.min()) - pad)
            y0 = max(0, int(ys.min()) - pad)
            x1 = min(CANVAS_W, int(xs.max()) + 1 + pad)
            y1 = min(CANVAS_H, int(ys.max()) + 1 + pad)
            cropped = arr[y0:y1, x0:x1, :]
            _save_rgba_array(cropped, out_wall_path)
            crop_map[wname] = {
                "offsetX": x0,
                "offsetY": y0,
                "width": x1 - x0,
                "height": y1 - y0,
                "canvasWidth": CANVAS_W,
                "canvasHeight": CANVAS_H,
            }
        else:
            # Empty fallback
            _save_rgba_array(np.zeros((4, 4, 4), dtype=np.float32), out_wall_path)
            crop_map[wname] = {
                "offsetX": 0,
                "offsetY": 0,
                "width": 4,
                "height": 4,
                "canvasWidth": CANVAS_W,
                "canvasHeight": CANVAS_H,
            }

        _set_collection_render_visible(sw_col, False)

    if tmp_full.exists():
        tmp_full.unlink()

    # Write floor-1-walls-crop.json & floor-1-occlusion.json
    (out_dir / "floor-1-walls-crop.json").write_text(
        json.dumps(crop_map, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    occlusion_list: list[dict[str, Any]] = []
    for rnum in OCCLUSION_ORDER:
        spec = room_by_num[rnum]
        crop = crop_map[spec["wallObject"]]
        occlusion_list.append(
            {
                "roomNum": spec["roomNum"],
                "roomId": spec["roomId"],
                "wallObject": spec["wallObject"],
                "texture": spec["texture"],
                "triggerRects": [
                    {"minX": r[0], "minY": r[1], "maxX": r[2], "maxY": r[3]} for r in spec["rects"]
                ],
                "fadeAlpha": 0.18,
                "offsetX": crop["offsetX"],
                "offsetY": crop["offsetY"],
                "width": crop["width"],
                "height": crop["height"],
            }
        )
    (out_dir / "floor-1-occlusion.json").write_text(
        json.dumps(occlusion_list, ensure_ascii=False, indent=2) + "\n", encoding="utf-8"
    )

    # Restore full scene visibility for saved .blend preview
    for c in col_base_all:
        _set_collection_render_visible(c, True)
    _set_collection_render_visible(col_south_root, True)
    set_material_lighting_mode(lit=True)


def sync_to_repo(out_dir: Path, repo_root: Path) -> None:
    targets = [
        repo_root / "content" / "floors" / "floor-1",
        repo_root / "client" / "public" / "rooms" / "floor-1",
    ]
    files = [
        "floor-1-albedo.png",
        "floor-1-normal.png",
        "floor-1-ao.png",
        "floor-1-height.png",
        "floor-1-data.png",
        "floor-1-walls-crop.json",
        "floor-1-occlusion.json",
    ]
    for tgt in targets:
        tgt.mkdir(parents=True, exist_ok=True)
        for fname in files:
            src = out_dir / fname
            if src.exists():
                shutil.copy2(src, tgt / fname)
        walls_src = out_dir / "walls"
        if walls_src.exists():
            walls_tgt = tgt / "walls"
            walls_tgt.mkdir(parents=True, exist_ok=True)
            for wf in walls_src.glob("*.png"):
                shutil.copy2(wf, walls_tgt / wf.name)
    print(f"[Mnemosin] Synced Floor 1 renders into {targets[0]} and {targets[1]}")


# ---------------------------------------------------------------------------
# Main Entrypoint
# ---------------------------------------------------------------------------

def main() -> None:
    args = parse_args()
    manifest_path = args.manifest.resolve()
    out_dir = args.out.resolve()

    if not manifest_path.exists():
        raise FileNotFoundError(f"Manifest not found: {manifest_path}")

    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    print(
        f"[Mnemosin] Loaded manifest: {manifest.get('floorId')} "
        f"(edges={len(manifest.get('edges', []))}, portals={len(manifest.get('portals', []))}, "
        f"anchors={len(manifest.get('anchors', []))})"
    )

    clear_scene()
    MATERIAL_CACHE.clear()

    col_floors = get_or_create_collection("01_Floors")
    col_walls_base = get_or_create_collection("02_Walls_Base")
    col_doors = get_or_create_collection("03_Doors_Thresholds")
    col_props = get_or_create_collection("04_Props_Anchors")
    col_south_root = get_or_create_collection("05_Walls_South_Occlusion")

    palette = build_shared_palette()
    build_floors(manifest, palette, col_floors)
    south_cols = build_walls_and_doors(manifest, palette, col_walls_base, col_south_root, col_doors)
    build_anchors_and_props(manifest, palette, col_props)

    setup_camera_and_lighting(manifest)
    configure_render_engine(args.samples)

    out_dir.mkdir(parents=True, exist_ok=True)
    blend_path = out_dir / "floor-1-stylized.blend"

    if not args.blend_only:
        render_all_passes(
            out_dir=out_dir,
            col_base_all=[col_floors, col_walls_base, col_doors, col_props],
            col_south_root=col_south_root,
            south_cols=south_cols,
            skip_walls=args.skip_walls,
        )

    bpy.ops.wm.save_as_mainfile(filepath=str(blend_path))
    print(f"[Mnemosin] Saved scene: {blend_path}")

    if args.sync_repo is not None and not args.blend_only:
        sync_to_repo(out_dir, args.sync_repo.resolve())

    print("[Mnemosin] Floor 1 stylized pipeline complete!")


if __name__ == "__main__":
    main()
