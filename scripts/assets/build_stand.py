"""
Models the cymbal stand and writes it as a GLB with baked ambient occlusion. Deterministic.

    /Applications/Blender.app/Contents/MacOS/Blender -b --python scripts/assets/build_stand.py
    ... -- --preview /tmp/stand.png      also renders a contact sheet to check the shapes

public/models/stand.glb    three meshes, no materials, metres, Y up after export, compressed with
                           gltfpack (Meshopt and quantisation; fetched with `pnpm dlx`):
    top    upper felt, washer and wing nut.        Origin: where the felt rests on the cymbal
    seat   lower felt, cup, sleeve and upper tube. Origin: where the felt meets the underside
    base   lower tube, ferrule and flat legs.      Origin: on the floor, under the cymbal
Vertex colour (gltfpack drops custom attributes, so the data travels as COLOR_0):
    r      part / 5: 0 chrome, 1 wool felt, 2 nylon, 3 threaded rod, 4 cast metal, 5 rubber
    g      ambient occlusion among the parts themselves, 0 = fully hidden
    b      compression weight of the two felts at the bell

The web scene slides `top` and `seat` to the mounting hole of the current cymbal; the upper
tube slides inside `base`. Sizes are those of common 8 mm hardware.
"""

import math
import os
import subprocess
import sys
import tempfile

import bmesh
import bpy
import numpy as np
from mathutils import Matrix, Vector
from mathutils.bvhtree import BVHTree

ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT = os.path.join(ROOT, "public", "models", "stand.glb")

CHROME, FELT, NYLON, THREAD, CAST, RUBBER = range(6)

# Height of the cymbal above the floor: `FLOOR_DEPTH` in src/scenes/cymbal/studio.ts
CYMBAL_HEIGHT = 1.1
# Feet of the tripod: `STAND_FEET` in src/scenes/cymbal/studio.ts (web z is minus Blender y)
FOOT_RADIUS = 0.36
FOOT_ANGLES = (-30, -150, -270)
FELT_RADIUS = 0.017
FELT_HEIGHT = 0.0105
AO_REACH = 0.032
AO_RAYS = 128


# --- Mesh helpers ---------------------------------------------------------------------------


def rounded(points, steps=4):
    """Rounds the corners of a polyline of (r, z, fillet radius) into arcs."""
    out = []
    count = len(points)
    for i, (r, z, radius) in enumerate(points):
        if radius <= 0 or i == 0 or i == count - 1:
            out.append((r, z))
            continue
        here = Vector((r, z))
        before = Vector(points[i - 1][:2]) - here
        after = Vector(points[i + 1][:2]) - here
        angle = before.angle(after)
        reach = min(radius / math.tan(angle / 2), before.length * 0.49, after.length * 0.49)
        start = here + before.normalized() * reach
        end = here + after.normalized() * reach
        for k in range(steps + 1):
            t = k / steps
            # Quadratic Bezier through the corner: close enough to an arc at this size
            p = start.lerp(here, t).lerp(here.lerp(end, t), t)
            out.append((p.x, p.y))
    return out


def new_object(name, bm, part):
    mesh = bpy.data.meshes.new(name)
    bmesh.ops.recalc_face_normals(bm, faces=bm.faces)
    bm.to_mesh(mesh)
    bm.free()
    for polygon in mesh.polygons:
        polygon.use_smooth = True
    attribute = mesh.attributes.new("_PART", "FLOAT", "POINT")
    attribute.data.foreach_set("value", [float(part)] * len(mesh.vertices))
    obj = bpy.data.objects.new(name, mesh)
    bpy.context.scene.collection.objects.link(obj)
    return obj


def lathe(name, profile, part, segments=32, closed=False, max_len=0.05):
    """Revolves a (r, z) outline around Z. Open outlines must start and end on the axis."""
    points = []
    outline = list(profile) + ([profile[0]] if closed else [])
    for a, b in zip(outline, outline[1:]):
        pieces = max(1, math.ceil(math.dist(a, b) / max_len))
        points.extend((a[0] + (b[0] - a[0]) * k / pieces, a[1] + (b[1] - a[1]) * k / pieces) for k in range(pieces))
    if not closed:
        points.append(outline[-1])

    bm = bmesh.new()
    rings = []
    for r, z in points:
        if r < 1e-7:
            rings.append([bm.verts.new((0, 0, z))])
        else:
            rings.append(
                [
                    bm.verts.new((r * math.cos(2 * math.pi * s / segments), r * math.sin(2 * math.pi * s / segments), z))
                    for s in range(segments)
                ]
            )
    pairs = list(zip(rings, rings[1:])) + ([(rings[-1], rings[0])] if closed else [])
    for lower, upper in pairs:
        for s in range(segments):
            t = (s + 1) % segments
            if len(lower) == 1 and len(upper) == 1:
                continue
            if len(lower) == 1:
                bm.faces.new((lower[0], upper[t], upper[s]))
            elif len(upper) == 1:
                bm.faces.new((lower[s], lower[t], upper[0]))
            else:
                bm.faces.new((lower[s], lower[t], upper[t], upper[s]))
    return new_object(name, bm, part)


def solid(name, corners, part, segments=32):
    """A solid of revolution from a rounded outline of (r, z, fillet) that starts and ends on the axis."""
    return lathe(name, rounded(corners), part, segments)


def ring(name, corners, part, segments=32):
    """A hollow solid of revolution: the rounded outline closes on itself."""
    return lathe(name, rounded(corners + [corners[0]])[:-1], part, segments, closed=True)


def rod(name, radius, z0, z1, part, fillet=0.0006, segments=24):
    return solid(name, [(0, z0, 0), (radius, z0, fillet), (radius, z1, fillet), (0, z1, 0)], part, segments)


def apply_modifier(obj, kind, **settings):
    modifier = obj.modifiers.new(kind.lower(), kind)
    for key, value in settings.items():
        setattr(modifier, key, value)
    bpy.context.view_layer.objects.active = obj
    bpy.ops.object.modifier_apply(modifier=modifier.name)


def plate(name, outline, thickness, part, bevel=0.0009, smooth=2):
    """A flat piece cut from an outline in the XZ plane, with softened edges."""
    # Corner cutting, twice: the drawn polygon becomes a smooth cast outline
    for _ in range(smooth):
        cut = []
        for (ax, az), (bx, bz) in zip(outline, outline[1:] + outline[:1]):
            cut.append((ax * 0.75 + bx * 0.25, az * 0.75 + bz * 0.25))
            cut.append((ax * 0.25 + bx * 0.75, az * 0.25 + bz * 0.75))
        outline = cut
    bm = bmesh.new()
    bm.faces.new([bm.verts.new((x, 0, z)) for x, z in outline])
    obj = new_object(name, bm, part)
    apply_modifier(obj, "SOLIDIFY", thickness=thickness, offset=0)
    apply_modifier(obj, "BEVEL", width=bevel, segments=3, limit_method="ANGLE", angle_limit=math.radians(60))
    return obj


def shoe():
    """Slip-on rubber foot. Narrow at the mouth, with a broader flat tread."""
    bm = bmesh.new()
    bmesh.ops.create_cube(bm, size=1)
    for v in bm.verts:
        x, y, z = v.co
        v.co = (FOOT_RADIUS + x * 0.048, y * (0.022 + x * 0.006 - z * 0.004),
                (z + 0.5) * (0.025 + x * 0.003))
    obj = new_object("shoe", bm, RUBBER)
    apply_modifier(obj, "BEVEL", width=0.005, segments=5)
    return obj


def bake_transform(obj):
    obj.data.transform(obj.matrix_world)
    obj.matrix_world = Matrix.Identity(4)


def join(name, objects):
    bpy.context.view_layer.update()
    for obj in objects:
        bake_transform(obj)
    bpy.ops.object.select_all(action="DESELECT")
    for obj in objects:
        obj.select_set(True)
    bpy.context.view_layer.objects.active = objects[0]
    bpy.ops.object.join()
    joined = bpy.context.view_layer.objects.active
    joined.name = name
    joined.data.name = name
    # Keep flat faces flat next to their small fillets
    apply_modifier(joined, "WEIGHTED_NORMAL", weight=60, keep_sharp=False)
    return joined


# --- Parts ------------------------------------------------------------------------------------


def felt(name, z0):
    """A wool felt washer: soft shoulders, a slight barrel, a hole for the sleeve."""
    z1 = z0 + FELT_HEIGHT
    mid = (z0 + z1) / 2
    obj = ring(
        name,
        [
            (0.0052, z0, 0.0008),
            (0.012, z0, 0),
            (FELT_RADIUS - 0.0003, z0, 0.0012),
            (FELT_RADIUS + 0.0001, mid, 0.004),
            (FELT_RADIUS - 0.0002, z1, 0.001),
            (0.012, z1, 0),
            (0.0052, z1, 0.0008),
        ],
        FELT,
        segments=128,
    )
    # Keep the contact edge level; the opposite shoulder bulges around the washer.
    for v in obj.data.vertices:
        x, y, z = v.co
        a = math.atan2(y, x) + (0.7 if z0 < 0 else 0)
        edge = max(0, (math.hypot(x, y) - 0.010) / 0.007)
        ripple = math.sin(7*a) + 0.6*math.cos(13*a) + 0.5*math.sin(37*a + z*1200)
        v.co.xy *= 1 + edge * (ripple * 0.008 + math.sin(53*a + 3600*z) * 0.004)
        bulge = 0.00115 if z0 == 0 else -0.00015
        v.co.z += edge * (0.00011 * ripple + (bulge + 0.00026 * math.sin(3*a)) * abs(z) / FELT_HEIGHT)
    return obj


def cast_ear(name, side):
    """Pressed thumb pad with a rolled perimeter and a twist along its length."""
    bm = bmesh.new()
    # Distance along ear, bottom, top and half thickness in mm.
    stations = [(3, 1, 9.6, 2.8), (6.2, 1, 9, 2.3), (9, 1.4, 10.1, 1.8),
                (12, 2.7, 13.4, 1.6), (15, 5, 16, 1.55), (17, 7.5, 16.8, 1.6),
                (18.2, 10.3, 16.3, 1.45), (18.9, 12.5, 15.1, 1), (19, 13.5, 14.2, 0.4)]
    previous = None
    for x, low, high, width in stations:
        section = []
        for i in range(24):
            angle = i * math.pi / 12
            c, s = math.cos(angle), math.sin(angle)
            h = math.copysign(abs(s)**0.55, s)
            z = (low + high + (high - low)*h) / 2
            y = math.copysign(abs(c)**0.5, c) * width * (0.76 + 0.52*h*h)
            y += (x - 3) * h * 0.085 + 0.009 * (x - 10)**2
            section.append(bm.verts.new((side*x*0.00084, side*y*0.00088, z*0.00082)))
        if previous is None:
            bm.faces.new(section)
        else:
            for i in range(len(section)):
                bm.faces.new((previous[i-1], previous[i], section[i], section[i-1]))
        previous = section
    bm.faces.new(previous)
    obj = new_object(name, bm, CAST)
    apply_modifier(obj, "SUBSURF", levels=1)
    return obj


def wing_nut(name):
    """A cast wing nut along +Z from the origin: a tapered hub and two ears that sweep up and out."""
    hub = solid(
        f"{name}-hub",
        [(0, 0, 0), (0.0076, 0, 0.00045), (0.0076, 0.0011, 0.00035),
         (0.0067, 0.0016, 0.0003), (0.0064, 0.004, 0.002), (0.0058, 0.0098, 0.001),
         (0.0044, 0.0105, 0.0006), (0.0038, 0.010, 0.00015), (0, 0.010, 0)],
        CAST,
        segments=32,
    )
    return [hub, cast_ear(f"{name}-ear-r", 1), cast_ear(f"{name}-ear-l", -1)]


def placed(objects, matrix):
    bpy.context.view_layer.update()
    for obj in objects:
        obj.matrix_world = matrix @ obj.matrix_world
    return objects


def build_top():
    z = FELT_HEIGHT
    washer = ring("top-washer", [(0.0045, z, 0), (0.010, z, 0.00035),
                  (0.010, z+0.0013, 0.0004), (0.0045, z+0.0013, 0)], CHROME, 48)
    nut = placed(wing_nut("wing-nut"), Matrix.Translation((0, 0, z+0.0013)) @ Matrix.Rotation(math.radians(-18), 4, "Z"))
    return join("top", [felt("top-felt", 0.0), washer, *nut])


def build_seat():
    parts = [felt("seat-felt", -FELT_HEIGHT)]
    z = -FELT_HEIGHT
    # Cup washer: a pressed steel dish, its rim turned up around the felt
    parts.append(
        ring(
            "cup",
            [
                (0.0046, z, 0),
                (0.0185, z, 0.0005),
                (0.0202, z + 0.0018, 0.0005),
                (0.0212, z + 0.0016, 0.0006),
                (0.0198, z - 0.0016, 0.002),
                (0.0090, z - 0.0042, 0.002),
                (0.0046, z - 0.0042, 0),
            ],
            CHROME,
            segments=48,
        )
    )
    # Nylon sleeve through the hole, so bronze never touches steel
    parts.append(ring("sleeve", [(0.0040, z, 0), (0.0058, z, 0.0004), (0.0058, 0.0105, 0.0006), (0.0040, 0.0105, 0)], NYLON, 32))
    # Threaded rod up through everything, ending in a chamfered tip above the wing nut
    # M8 x 1.25 helical crest, with a runout just below the chamfer.
    shaft = [(0, -0.030), (0.004, -0.030), (0.004, 0.019)]
    shaft.extend((0.004, 0.02 + i * 0.00125 / 10) for i in range(73))
    shaft.extend([(0.0035, 0.0294), (0.0031, 0.0295), (0, 0.0295)])
    screw = lathe("thread", shaft, THREAD, 40)
    for v in screw.data.vertices:
        x, y, height = v.co
        if 0.0195 < height < 0.029:
            phase = (height / 0.00125 - math.atan2(y, x) / math.tau) % 1
            cut = min(1, max(0, (0.43 - abs(phase - 0.5)) * 2.9))
            v.co.xy *= 1 - 0.16 * cut
    parts.append(screw)
    # Fixed, radiused neck under the cup. Allow the full range of bell heights
    # inside the ferrule without exposing the end of the half-inch tube.
    parts.append(solid("neck", [(0, -0.038, 0), (0.0078, -0.038, 0.0007),
                       (0.0078, -0.034, 0.001), (0.0065, -0.027, 0.004),
                       (0.009, -0.017, 0.003), (0.009, z-0.0042, 0.0007),
                       (0, z-0.0042, 0)], CAST, 40))
    parts.append(rod("upper-tube", 0.00635, -0.61, -0.036, CHROME, segments=36))
    return join("seat", parts)


def build_base():
    parts = [
        lathe("lower-tube", [(0, 0.052), (0.009525, 0.052), (0.009525, 0.061),
              (0.009525, 0.595), (0.009525, 0.61), (0, 0.61)], CHROME, 36),
        ring("ferrule", [(0.007, 0.600, 0), (0.012, 0.600, 0.0013),
              (0.012, 0.615, 0.001), (0.0116, 0.6156, 0.00018),
              (0.012, 0.6162, 0.00018), (0.012, 0.619, 0.0014),
              (0.008, 0.625, 0.001), (0.007, 0.625, 0)], CAST),
        rod("bushing", 0.00765, 0.623, 0.6265, NYLON),
        solid("socket", [(0, 0.006, 0), (0.022, 0.006, 0.003),
              (0.022, 0.040, 0.004), (0.013, 0.050, 0.004),
              (0.013, 0.058, 0.0015), (0, 0.058, 0)], CAST, 40),
    ]
    # Three single steel blades set on edge. The taller shoulder carries the
    # load into the socket. The last 20 mm disappear into a moulded rubber shoe.
    blade = [(0.013, 0.011), (0.038, 0.011), (0.31, 0.005), (FOOT_RADIUS, 0.005),
             (FOOT_RADIUS, 0.020), (0.31, 0.020), (0.085, 0.027),
             (0.052, 0.030), (0.031, 0.041), (0.013, 0.041)]
    for degrees in FOOT_ANGLES:
        leg = plate("blade", blade, 0.005, CHROME, bevel=0.0011, smooth=1)
        parts.extend(placed([leg, shoe()], Matrix.Rotation(math.radians(degrees), 4, "Z")))
    return join("base", parts)


# --- Ambient occlusion ------------------------------------------------------------------------


def bake_occlusion(objects, occluders):
    """
    Per-vertex occlusion by ray casting: the share of a cosine-weighted hemisphere left open within
    `AO_REACH`. Only what is that close counts; the rest is the business of the lighting.
    """
    bpy.context.view_layer.update()
    vertices = []
    triangles = []
    for obj in [*objects, *occluders]:
        mesh = obj.data
        mesh.calc_loop_triangles()
        offset = len(vertices)
        vertices.extend(obj.matrix_world @ v.co for v in mesh.vertices)
        triangles.extend(tuple(offset + i for i in tri.vertices) for tri in mesh.loop_triangles)
    tree = BVHTree.FromPolygons(vertices, triangles)

    # Fixed directions around +Z, denser towards the normal
    golden = math.pi * (3 - math.sqrt(5))
    directions = []
    for k in range(AO_RAYS):
        cos_theta = math.sqrt(1 - (k + 0.5) / AO_RAYS)
        sin_theta = math.sqrt(1 - cos_theta * cos_theta)
        directions.append(Vector((math.cos(golden * k) * sin_theta, math.sin(golden * k) * sin_theta, cos_theta)))

    up = Vector((0, 0, 1))
    for obj in objects:
        mesh = obj.data
        rotation = obj.matrix_world.to_quaternion()
        values = []
        for vertex in mesh.vertices:
            normal = (rotation @ vertex.normal).normalized()
            origin = obj.matrix_world @ vertex.co + normal * 0.0002
            frame = up.rotation_difference(normal)
            open_share = 0.0
            for direction in directions:
                hit = tree.ray_cast(origin, frame @ direction, AO_REACH)
                # A surface at the very end of the reach hardly counts
                open_share += 1.0 if hit[0] is None else (hit[3] / AO_REACH) ** 2
            values.append(open_share / AO_RAYS)
        part = [0.0] * len(mesh.vertices)
        mesh.attributes["_PART"].data.foreach_get("value", part)
        packed = mesh.color_attributes.new("data", "FLOAT_COLOR", "POINT")
        colours = []
        for v, p, a in zip(mesh.vertices, part, values):
            contact = max(0, 1 - abs(v.co.z) / FELT_HEIGHT) if p == FELT else 0
            colours.extend((p / 5, a, contact, 1.0))
        packed.data.foreach_set("color", colours)
        mesh.color_attributes.active_color = packed
        mesh.color_attributes.render_color_index = mesh.color_attributes.find("data")
    for obj in occluders:
        bpy.data.objects.remove(obj)


def bake_finish():
    """Seamless 24 mm swatch: drawn lines, polishing variation and fine cast grain."""
    rng = np.random.default_rng(621)
    n = 256
    x, y = np.meshgrid(np.fft.fftfreq(n), np.fft.fftfreq(n))

    def grain(sx, sy):
        signal = np.fft.fft2(rng.standard_normal((n, n)))
        filtered = np.fft.ifft2(signal * np.exp(-((sx * x)**2 + (sy * y)**2))).real
        return (filtered - filtered.mean()) / filtered.std()

    drawn = grain(3, 92) + 0.38 * grain(5, 28)
    slope = np.roll(drawn, 1, axis=1) - drawn
    polish = grain(29, 46) + 0.32 * grain(9, 10)
    tile = np.stack((slope / slope.std(), polish, grain(2, 2)), axis=-1)
    rgba = np.ones((n, n, 4), dtype=np.float32)
    rgba[:, :, :3] = np.round(np.clip(0.5 + 0.16 * tile, 0, 1) * 31) / 31
    image = bpy.data.images.new("hardware", width=n, height=n, alpha=False)
    image.colorspace_settings.name = "Non-Color"
    image.pixels.foreach_set(rgba.ravel())
    image.filepath_raw = os.path.join(ROOT, "public", "textures", "hardware.png")
    image.file_format = "PNG"
    image.save()


# --- Preview ----------------------------------------------------------------------------------


def preview(path, objects):
    """Renders the assembled stand with plain materials: a check of the shapes, not of the look."""
    scene = bpy.context.scene

    def material(name, colour, metallic, roughness):
        mat = bpy.data.materials.new(name)
        mat.use_nodes = True
        shader = mat.node_tree.nodes["Principled BSDF"]
        shader.inputs["Base Color"].default_value = (*colour, 1)
        shader.inputs["Metallic"].default_value = metallic
        shader.inputs["Roughness"].default_value = roughness
        return mat

    looks = [
        material("chrome", (0.8, 0.8, 0.82), 1, 0.12),
        material("felt", (0.62, 0.6, 0.56), 0, 0.95),
        material("nylon", (0.02, 0.02, 0.02), 0, 0.45),
        material("thread", (0.7, 0.7, 0.72), 1, 0.35),
        material("cast", (0.6, 0.6, 0.62), 1, 0.3),
        material("rubber", (0.025, 0.025, 0.025), 0, 0.8),
    ]
    for obj in objects:
        mesh = obj.data
        for look in looks:
            mesh.materials.append(look)
        part = [0.0] * len(mesh.vertices)
        mesh.attributes["_PART"].data.foreach_get("value", part)
        for polygon in mesh.polygons:
            polygon.material_index = int(round(part[polygon.vertices[0]]))

    scene.render.engine = "CYCLES"
    world = bpy.data.worlds.new("world")
    scene.world = world
    world.use_nodes = True
    world.node_tree.nodes["Background"].inputs["Color"].default_value = (0.35, 0.35, 0.37, 1)
    bpy.ops.mesh.primitive_plane_add(size=6)
    bpy.context.object.data.materials.append(material("floor", (0.2, 0.19, 0.18), 0, 0.6))
    bpy.ops.object.light_add(type="AREA", location=(1.2, -1.5, 2.2))
    light = bpy.context.object
    light.data.energy = 600
    light.data.size = 1.2
    light.rotation_euler = (Vector((0, 0, 0.9)) - light.location).to_track_quat("-Z", "Y").to_euler()

    camera = bpy.data.objects.new("camera", bpy.data.cameras.new("camera"))
    scene.collection.objects.link(camera)
    scene.camera = camera
    scene.cycles.samples = 48
    scene.cycles.use_denoising = True
    scene.render.resolution_x = 900
    scene.render.resolution_y = 900
    shots = {
        "top": ((0.11, -0.2, CYMBAL_HEIGHT + 0.11), (0, 0, CYMBAL_HEIGHT + 0.005), 60),
        "seat": ((0.1, -0.17, CYMBAL_HEIGHT - 0.09), (0, 0, CYMBAL_HEIGHT - 0.02), 60),
        "ferrule": ((0.14, -0.2, 0.70), (0, 0, 0.61), 60),
        "base": ((0.65, -0.85, 0.49), (0, 0, 0.04), 45),
    }
    stem, extension = os.path.splitext(path)
    for name, (position, target, lens) in shots.items():
        camera.location = position
        camera.data.lens = lens
        camera.rotation_euler = (Vector(target) - Vector(position)).to_track_quat("-Z", "Y").to_euler()
        scene.render.filepath = f"{stem}-{name}{extension}"
        bpy.ops.render.render(write_still=True)


# --- Main -------------------------------------------------------------------------------------

bpy.ops.wm.read_factory_settings(use_empty=True)
bake_finish()
top, seat, base = build_top(), build_seat(), build_base()

# Assemble around a stand-in for the cymbal, so the felts know they are pressed against something
plate_half = 0.0008
seat.location = (0, 0, CYMBAL_HEIGHT - plate_half)
top.location = (0, 0, CYMBAL_HEIGHT + plate_half)
bell = lathe("bell", [(0.0064, CYMBAL_HEIGHT - plate_half), (0.07, CYMBAL_HEIGHT - plate_half - 0.004), (0.07, CYMBAL_HEIGHT + plate_half - 0.004), (0.0064, CYMBAL_HEIGHT + plate_half)], CHROME, closed=True)
bm = bmesh.new()
bmesh.ops.create_grid(bm, size=3)
ground = new_object("ground", bm, CHROME)
bpy.context.view_layer.update()
bake_occlusion([top, seat, base], [bell, ground])

arguments = sys.argv[sys.argv.index("--") + 1 :] if "--" in sys.argv else []
os.makedirs(os.path.dirname(OUT), exist_ok=True)
for obj in (top, seat, base):
    obj.location = (0, 0, 0)
bpy.ops.object.select_all(action="DESELECT")
for obj in (top, seat, base):
    obj.select_set(True)
raw = os.path.join(tempfile.mkdtemp(prefix="stand-"), "stand.glb")
bpy.ops.export_scene.gltf(
    filepath=raw,
    export_format="GLB",
    use_selection=True,
    export_materials="NONE",
    export_vertex_color="ACTIVE",
    export_active_vertex_color_when_no_material=True,
    export_texcoords=False,
    export_yup=True,
)
subprocess.run(
    ["pnpm", "dlx", "gltfpack@0.24.0", "-i", raw, "-o", OUT, "-cc", "-kn", "-vp", "16", "-vn", "12", "-vc", "8"],
    check=True,
    cwd=ROOT,
)
triangles = sum(sum(len(p.vertices) - 2 for p in obj.data.polygons) for obj in (top, seat, base))
print(f"[build_stand] wrote {OUT}: {triangles} triangles, {os.path.getsize(OUT) / 1024:.0f} kB")

if "--preview" in arguments:
    seat.location = (0, 0, CYMBAL_HEIGHT - plate_half)
    top.location = (0, 0, CYMBAL_HEIGHT + plate_half)
    preview(arguments[arguments.index("--preview") + 1], [top, seat, base])
