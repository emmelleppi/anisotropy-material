"""
Builds the photo studio the cymbal reflects, renders it all around with Cycles and writes it
prefiltered for the material. Deterministic apart from the render noise left after denoising.

    /Applications/Blender.app/Contents/MacOS/Blender -b --python scripts/assets/bake_studio_env.py

public/textures/studio-env.png   512 x 512, RGB, no mips.
    Six equirectangular levels stacked top to bottom, each half the size of the one above and
    blurred twice as wide: level L is a Gaussian of sigma 0.03 * 2^L radians. Blurring happens
    here, in linear light, so a small bright lamp keeps its energy when a rough surface smears it.
    Encoding: stored = sqrt(radiance / 32), dithered so the dark walls do not band. Direction to texel, in the axes of the web scene
    (Y up, the default camera looks towards -Z):
        u = atan2(x, -z) / 2pi + 0.5        v = acos(y) / pi

Blender axes below: Z up, the default camera of the web scene stands on the -Y side.
"""

import math
import os
import tempfile

import bpy
import numpy as np
from mathutils import Vector

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "public", "textures", "studio-env.png")
OUT_IRRADIANCE = os.path.join(ROOT, "src", "scenes", "cymbal", "studioIrradiance.ts")

RENDER_WIDTH = 1024
LEVEL0_WIDTH = 512
LEVELS = 6
SIGMA0 = 0.03
MAX_RADIANCE = 32.0
SAMPLES = 384

# Height of the cymbal above the floor, and the room around it
CYMBAL_HEIGHT = 1.1
ROOM = (3.0, 3.5, 3.4)  # half width (X), half depth (Y), full height


def web(x, y, z):
    """A direction in the axes of the web scene, as a Blender vector."""
    return Vector((x, -z, y))


def material(name, color=None, emission=None, strength=0.0):
    mat = bpy.data.materials.new(name)
    mat.use_nodes = True
    nodes = mat.node_tree.nodes
    nodes.clear()
    out = nodes.new("ShaderNodeOutputMaterial")
    if emission is not None:
        shader = nodes.new("ShaderNodeEmission")
        shader.inputs["Color"].default_value = (*emission, 1)
        shader.inputs["Strength"].default_value = strength
    else:
        shader = nodes.new("ShaderNodeBsdfDiffuse")
        shader.inputs["Color"].default_value = (*color, 1)
    mat.node_tree.links.new(shader.outputs[0], out.inputs["Surface"])
    return mat


def panel(name, position, width, height, emission, strength, aim=(0, 0, 0)):
    """A rectangular light facing `aim`, its height running in the vertical plane through it."""
    bpy.ops.mesh.primitive_plane_add(size=1, location=position)
    obj = bpy.context.object
    obj.name = name
    obj.scale = (width, height, 1)
    direction = Vector(aim) - Vector(position)
    obj.rotation_euler = direction.to_track_quat("Z", "Y").to_euler()
    obj.data.materials.append(material(name, emission=emission, strength=strength))
    return obj


def box(name, position, size, mat):
    bpy.ops.mesh.primitive_cube_add(size=1, location=position)
    obj = bpy.context.object
    obj.name = name
    obj.scale = size
    obj.data.materials.append(mat)
    return obj


def build_studio():
    bpy.ops.wm.read_factory_settings(use_empty=True)
    floor_z = -CYMBAL_HEIGHT
    ceiling_z = floor_z + ROOM[2]
    mid_z = (floor_z + ceiling_z) / 2

    wall = material("wall", color=(0.13, 0.13, 0.14))
    wood = material("floor", color=(0.065, 0.065, 0.07))
    black = material("black", color=(0.012, 0.012, 0.012))

    box("floor", (0, 0, floor_z - 0.05), (ROOM[0] * 2, ROOM[1] * 2, 0.1), wood)
    box("ceiling", (0, 0, ceiling_z + 0.05), (ROOM[0] * 2, ROOM[1] * 2, 0.1), wall)
    box("wall-left", (-ROOM[0] - 0.05, 0, mid_z), (0.1, ROOM[1] * 2, ROOM[2]), wall)
    box("wall-right", (ROOM[0] + 0.05, 0, mid_z), (0.1, ROOM[1] * 2, ROOM[2]), wall)
    box("wall-back", (0, ROOM[1] + 0.05, mid_z), (ROOM[0] * 2, 0.1, ROOM[2]), wall)
    box("wall-front", (0, -ROOM[1] - 0.05, mid_z), (ROOM[0] * 2, 0.1, ROOM[2]), wall)

    # A large silk behind and left. A hot centre with two softer shoulders gives the
    # bronze a continuous sweep of light, with enough angular contrast to read tooling.
    key = web(-0.54, 0.86, -0.68).normalized() * 1.9
    for i, (width, height, power) in enumerate(((2.15, 2.45, 0.52), (1.28, 2.1, 1.65), (0.55, 1.85, 4.2))):
        panel(f"silk-{i}", key * (1 - 0.012 * i), width, height, (1, 0.985, 0.96), power)

    # Vertical cards span the horizon: a cylinder reflects the lower half of the room
    # when photographed from above. Leave black gaps to describe its curvature.
    for name, x, z, width, power in (
        ("left", -1.65, 0.65, 0.88, 2.6), ("left-edge", -1.8, -0.15, 0.18, 5.2),
        ("right", 1.65, -0.55, 0.46, 3.9), ("right-fill", 1.6, 0.8, 1.0, 0.76),
        ("front", -0.28, 1.72, 0.58, 1.35), ("rear", 0.62, -1.8, 0.86, 0.34),
    ):
        panel(name, web(x, 0.15, z), width, 2.4, (0.93, 0.96, 1), power, aim=(0, 0, 0.15))
    panel("overhead", web(0.4, 2.18, 0.2), 2.8, 1.65, (1, 0.99, 0.97), 0.32)
    # White boards laid outside the tripod. From above, the tubes mostly mirror
    # the floor, especially near their base where they lose the vertical cards.
    bounce = material("white-board", color=(0.88, 0.89, 0.9))
    for x, y, w, h in ((-0.82, 0, 0.48, 2.4), (0.76, 0.2, 0.28, 2.0),
                       (0, 1.08, 0.54, 0.98), (0.22, -0.98, 0.38, 0.78)):
        box("bounce", (x, y, floor_z + 0.006), (w, h, 0.01), bounce)

    # Stands and a boom arm: dark shapes that break up the reflections like the gear in a real room
    for x, y in ((-1.3, 1.6), (1.7, 1.1), (-0.9, -2.2)):
        bpy.ops.mesh.primitive_cylinder_add(radius=0.018, depth=2.0, location=(x, y, floor_z + 1.0))
        bpy.context.object.data.materials.append(black)
    box("boom", (1.2, 1.35, 0.75), (1.1, 0.02, 0.02), black)


def render_panorama():
    scene = bpy.context.scene
    world = bpy.data.worlds.new("world")
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0, 0, 0, 1)
    scene.world = world

    camera_data = bpy.data.cameras.new("panorama")
    camera_data.type = "PANO"
    camera_data.panorama_type = "EQUIRECTANGULAR"
    camera = bpy.data.objects.new("panorama", camera_data)
    # Looks along +Y with Z up: the centre of the picture is the -Z of the web scene
    camera.rotation_euler = (math.radians(90), 0, 0)
    scene.collection.objects.link(camera)
    scene.camera = camera

    scene.render.engine = "CYCLES"
    scene.cycles.samples = SAMPLES
    scene.cycles.use_denoising = True
    scene.cycles.seed = 7
    scene.render.resolution_x = RENDER_WIDTH
    scene.render.resolution_y = RENDER_WIDTH // 2
    scene.render.resolution_percentage = 100
    scene.render.image_settings.file_format = "OPEN_EXR"
    scene.render.image_settings.color_depth = "32"
    path = os.path.join(tempfile.mkdtemp(prefix="studio-env-"), "panorama.exr")
    scene.render.filepath = path
    bpy.ops.render.render(write_still=True)

    image = bpy.data.images.load(path)
    pixels = np.empty(RENDER_WIDTH * (RENDER_WIDTH // 2) * 4, dtype=np.float32)
    image.pixels.foreach_get(pixels)
    # Blender stores rows bottom-up
    return pixels.reshape(RENDER_WIDTH // 2, RENDER_WIDTH, 4)[::-1, :, :3].astype(np.float64)


def gaussian(sigma_px):
    radius = max(1, int(math.ceil(sigma_px * 3)))
    x = np.arange(-radius, radius + 1)
    kernel = np.exp(-0.5 * (x / max(sigma_px, 1e-6)) ** 2)
    return kernel / kernel.sum()


def blur_sphere(image, sigma):
    """Gaussian blur of an equirectangular image by `sigma` radians, wrapping around."""
    height, width, _ = image.shape
    texel = math.pi / height
    # Across latitudes, with the poles held
    kernel = gaussian(sigma / texel)
    pad = len(kernel) // 2
    padded = np.pad(image, ((pad, pad), (0, 0), (0, 0)), mode="edge")
    vertical = np.zeros_like(image)
    for i, w in enumerate(kernel):
        vertical += w * padded[i : i + height]
    # Around each latitude: the same angle covers more texels towards the poles
    out = np.empty_like(image)
    freq = np.fft.rfftfreq(width)
    for row in range(height):
        polar = (row + 0.5) * texel
        sigma_px = sigma / (texel * max(math.sin(polar), 1e-3))
        response = np.exp(-2 * (math.pi * freq * sigma_px) ** 2)
        out[row] = np.fft.irfft(np.fft.rfft(vertical[row], axis=0) * response[:, None], width, axis=0)
    return np.maximum(out, 0)


def downsample(image, factor):
    height, width, channels = image.shape
    return image.reshape(height // factor, factor, width // factor, factor, channels).mean(axis=(1, 3))


def build_atlas(panorama):
    base = downsample(panorama, RENDER_WIDTH // LEVEL0_WIDTH)
    atlas = np.zeros((LEVEL0_WIDTH, LEVEL0_WIDTH, 3))
    top = 0
    for level in range(LEVELS):
        blurred = downsample(blur_sphere(base, SIGMA0 * 2**level), 2**level)
        h, w, _ = blurred.shape
        atlas[top : top + h, :w] = blurred
        top += h
    encoded = np.sqrt(np.clip(atlas / MAX_RADIANCE, 0, 1))
    # Dither the 8-bit quantisation: the walls sit on a handful of codes
    noise = np.random.default_rng(11).random(encoded.shape)
    return np.clip(np.floor(encoded * 255 + noise) / 255, 0, 1)


def irradiance_harmonics(panorama):
    """
    The light a matt surface gathers, as nine spherical-harmonic colours in the axes of the web
    scene. The cosine lobe and the 1 / pi of a Lambertian surface are folded in, with the constants
    of the basis: the shader only has to multiply by the polynomial terms and by the albedo.
    """
    height, width, _ = panorama.shape
    v = (np.arange(height) + 0.5) / height
    u = (np.arange(width) + 0.5) / width
    polar = np.pi * v[:, None]
    azimuth = 2 * np.pi * (u[None, :] - 0.5)
    x = np.sin(polar) * np.sin(azimuth)
    y = np.cos(polar) * np.ones_like(azimuth)
    z = -np.sin(polar) * np.cos(azimuth)
    solid_angle = (np.pi / height) * (2 * np.pi / width) * np.sin(polar) * np.ones_like(azimuth)
    basis = [
        (0.282095, np.ones_like(x), 1.0),
        (0.488603, y, 2 / 3),
        (0.488603, z, 2 / 3),
        (0.488603, x, 2 / 3),
        (1.092548, x * y, 1 / 4),
        (1.092548, y * z, 1 / 4),
        (0.315392, 3 * z * z - 1, 1 / 4),
        (1.092548, x * z, 1 / 4),
        (0.546274, x * x - y * y, 1 / 4),
    ]
    rows = []
    for constant, polynomial, lobe in basis:
        weight = (constant * polynomial * solid_angle)[:, :, None]
        rows.append((panorama * weight).sum(axis=(0, 1)) * constant * lobe)
    return rows


def save_irradiance(rows):
    terms = ["1", "y", "z", "x", "x * y", "y * z", "3 * z * z - 1", "x * z", "x * x - y * y"]
    lines = [
        "/**",
        " * Generated by `scripts/assets/bake_studio_env.py` (`pnpm bake:env`): do not edit.",
        " * Radiance of a white matt surface facing (x, y, z) in the baked studio: the sum of each",
        " * colour times its polynomial term, in the order noted beside it.",
        " */",
        "export const STUDIO_IRRADIANCE: readonly (readonly [number, number, number])[] = [",
    ]
    for row, term in zip(rows, terms):
        lines.append(f"  [{row[0]:.5f}, {row[1]:.5f}, {row[2]:.5f}], // {term}")
    lines.append("];")
    with open(OUT_IRRADIANCE, "w") as handle:
        handle.write("\n".join(lines) + "\n")


def save(atlas):
    size = atlas.shape[0]
    rgba = np.concatenate([atlas[::-1], np.ones((size, size, 1))], axis=-1)
    image = bpy.data.images.new("studio-env", width=size, height=size, alpha=False, float_buffer=False)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(rgba.astype(np.float32).ravel())
    image.filepath_raw = OUT
    image.file_format = "PNG"
    image.save()


build_studio()
panorama = render_panorama()
peak = np.unravel_index(panorama.sum(axis=-1).argmax(), panorama.shape[:2])
print(f"[bake_studio_env] peak radiance {panorama.max():.1f} at u={peak[1] / RENDER_WIDTH:.3f} v={peak[0] / (RENDER_WIDTH // 2):.3f}")
print(f"[bake_studio_env] mean radiance {panorama.mean():.4f}, clipped texels {(panorama.max(axis=-1) > MAX_RADIANCE).mean() * 100:.3f}%")
save(build_atlas(panorama))
save_irradiance(irradiance_harmonics(panorama))
print(f"[bake_studio_env] wrote {OUT}")
