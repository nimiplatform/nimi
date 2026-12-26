"""Export a fitted GNM v4 HEAD identity as a self-contained glTF 2.0 rig.

Based on Google GNM 69a73d4e, Apache-2.0 (see google/LICENSE). The same
bind-pose and material split as gnm.shape and openxr_avatar are used here
without the studio camera, Mitsuba, or a fifth, static joint.
"""

import json
from pathlib import Path
import struct

import numpy as np


def _check_expressions(names, deltas, groups):
    # Distances are in metres. The reference basis has sub-micrometre
    # round-off even on vertices that are stationary during gaze.
    tolerance = 1e-6
    eyes = groups["left_eye"] | groups["right_eye"]
    eyelids = groups["skin_exterior"] & groups["eye_sockets"]
    for name, delta, distance in zip(names, deltas, np.linalg.norm(deltas, axis=2), strict=True):
        peak = distance.max()
        if not np.isfinite(peak) or peak <= tolerance:
            raise ValueError(f"Invalid expression displacement for {name}")
        if name == "jaw_drop":
            # A jaw drop must open the lips in the model's +Y-up frame.
            # Global displacement alone also accepts a mislabeled brow basis.
            lower = np.median(delta[groups["lower_lip"], 1])
            upper = np.median(delta[groups["upper_lip"], 1])
            if not (lower < -tolerance and upper - lower > tolerance):
                raise ValueError("jaw_drop does not open the mouth")
        if name.startswith(("eyes_look_", "eyes_closed_")):
            if distance[eyes].max() > tolerance:
                raise ValueError(f"{name} must leave eyeball motion to the eye joints")
            side = "left" if name.endswith("_l") else "right"
            if distance[eyelids & groups[side]].max() <= tolerance:
                raise ValueError(f"Missing {side} eyelid response to {name}")


def _regions(groups, triangles):
    # GNM UDIM tiles 1001 through 1007. All corners must belong to a region.
    tiles = {
        "skin": groups["skin"],
        "left_eye_interior": groups["left_eye"] & groups["eye_interiors"],
        "left_cornea": groups["left_eye"] & groups["eye_exteriors"],
        "right_eye_interior": groups["right_eye"] & groups["eye_interiors"],
        "right_cornea": groups["right_eye"] & groups["eye_exteriors"],
        "teeth_and_gums": groups["upper_teeth_and_gums"] | groups["lower_teeth_and_gums"],
        "tongue": groups["tongue"],
    }
    claimed = np.zeros(len(triangles), dtype=bool)
    for name, mask in tiles.items():
        faces = mask[triangles].all(axis=1)
        if not faces.any() or (claimed & faces).any():
            raise ValueError(f"Missing or overlapping UDIM region {name}")
        claimed |= faces
        yield name, triangles[faces]
    if not claimed.all():
        raise ValueError("Triangles outside HEAD UDIM regions")


def _colors(groups):
    # Linear RGB. The iris and pupil lie underneath a separate clear cornea.
    colors = np.empty((len(groups["skin"]), 3), dtype=np.float32)
    colors[:] = (0.58, 0.34, 0.245)
    # Ambient light would otherwise illuminate the nostril cavities like cheeks.
    interior = groups["skin"] & ~groups["skin_exterior"] & ~groups["eye_sockets"]
    colors[interior] = (0.09, 0.027, 0.02)
    colors[groups["upper_lip"] | groups["lower_lip"]] = (0.43, 0.135, 0.12)
    colors[groups["mouth_sock"]] = (0.09, 0.013, 0.015)
    colors[groups["eyes"]] = (0.86, 0.845, 0.795)
    colors[groups["irises"]] = (0.085, 0.055, 0.033)
    colors[groups["pupils"]] = (0.003, 0.003, 0.004)
    colors[groups["gums"]] = (0.45, 0.12, 0.105)
    colors[groups["teeth"]] = (0.87, 0.79, 0.635)
    colors[groups["tongue"]] = (0.53, 0.125, 0.145)
    return colors


def _normals(vertices, triangles):
    a, b, c = vertices[triangles.T]
    area = np.cross(b - a, c - a)
    normals = np.zeros_like(vertices)
    np.add.at(normals, triangles, area[:, None, :])
    lengths = np.linalg.norm(normals, axis=1, keepdims=True)
    if np.any(lengths == 0):
        raise ValueError("Cannot compute normals for degenerate geometry")
    return normals / lengths


def _penetration(points, surface):
    """Lower arch depth beyond the lip/cheek surface along anatomical +Z."""
    lo, hi = surface.min(axis=1), surface.max(axis=1)
    near = ((hi[:, :2] >= points[:, :2].min(axis=0)) &
            (lo[:, :2] <= points[:, :2].max(axis=0))).all(axis=1)
    lo, hi = lo[near], hi[near]
    x, y = points[:, 0:1], points[:, 1:2]
    i, j = np.nonzero((lo[:, 0] <= x) & (x <= hi[:, 0]) & (lo[:, 1] <= y) & (y <= hi[:, 1]))
    a, b, c = surface[near][j].transpose(1, 0, 2)
    ab, ac, ap = b - a, c - a, points[i] - a

    def det(p, q):
        return p[:, 0] * q[:, 1] - p[:, 1] * q[:, 0]

    area = det(ab, ac)
    u, v = det(ap, ac), det(ab, ap)
    hit = (area > 0) & (u >= 0) & (v >= 0) & (u + v <= area)
    depth = a[hit, 2] + (u * ab[:, 2] + v * ac[:, 2])[hit] / area[hit]
    outer = np.full(len(points), -np.inf)
    np.maximum.at(outer, i[hit], depth)
    return np.where(np.isfinite(outer), np.maximum(0, points[:, 2] - outer), 0)


def _seat_lower_arch(vertices, triangles, groups, left, right):
    """Fit the lower dental arch once so the moving cheeks clear the gums."""
    arch = np.flatnonzero(groups["lower_teeth_and_gums"])
    skin = triangles[groups["skin_exterior"][triangles].all(axis=1)]
    overlap = np.zeros(len(arch))
    for offset in (left, right, left + right):
        posed = vertices + offset
        overlap = np.maximum(overlap, _penetration(posed[arch], posed[skin]))
    contact = overlap > 0
    if contact.any():
        # Leave 0.2 mm clearance between triangulated surfaces. Taper the
        # displacement by at most 0.5 mm per mm to avoid creases at the edge.
        distance = np.linalg.norm(vertices[arch, None] - vertices[arch[contact]], axis=2)
        shift = (overlap[contact] + 0.0002 - 0.5 * distance).max(axis=1)
        vertices[arch, 2] -= np.maximum(0, shift)


class _Buffer:
    def __init__(self):
        self.data = bytearray()
        self.views = []
        self.accessors = []

    def append(self, data, kind, *, bounds=False):
        if kind == "SCALAR":
            data = data.astype("<u4")
            component = 5125
        elif data.dtype == np.uint8:
            component = 5121
        else:
            data = data.astype("<f4", copy=False)
            if not np.isfinite(data).all():
                raise ValueError("Non-finite value in exported geometry")
            component = 5126
        view = {"buffer": 0, "byteOffset": len(self.data), "byteLength": data.nbytes}
        if kind != "MAT4":
            view["target"] = 34963 if kind == "SCALAR" else 34962
        accessor = {"bufferView": len(self.views), "componentType": component,
                    "count": len(data), "type": kind}
        if bounds:
            accessor.update(min=data.min(axis=0).tolist(), max=data.max(axis=0).tolist())
        self.data.extend(data.tobytes())
        self.views.append(view)
        self.accessors.append(accessor)
        return len(self.accessors) - 1

    def write(self, path, document):
        document.update(buffers=[{"byteLength": len(self.data)}],
                        bufferViews=self.views, accessors=self.accessors)
        meta = json.dumps(document, separators=(",", ":"), allow_nan=False).encode()
        meta += b" " * (-len(meta) % 4)
        # All accessors are 32-bit or packed VEC4 bytes, hence 4-byte aligned.
        with path.open("wb") as out:
            out.write(struct.pack("<4sIII4s", b"glTF", 2, 28 + len(meta) + len(self.data),
                                  len(meta), b"JSON"))
            out.write(meta)
            out.write(struct.pack("<I4s", len(self.data), b"BIN\0"))
            out.write(self.data)


def export_head(head, openxr_path, identity: np.ndarray, output_path) -> Path:
    """Write one neutral, skinned character from fitted HEAD coefficients."""
    if identity.shape != (253,) or identity.dtype.kind != "f" or not np.isfinite(identity).all():
        raise ValueError("Expected a finite, floating-point HEAD identity of shape (253,)")
    # The Driver has matched the two immutable topologies. Reuse the fitted
    # HEAD, taking only the named expression offsets from OPENXR_HEAD.
    with np.load(openxr_path, allow_pickle=False) as xr:
        names = xr["expression_names"].tolist()
        deltas = xr["expression_basis"]
    groups = dict(zip(head.vertex_group_names, head.vertex_groups > 0.5, strict=True))
    _check_expressions(names, deltas, groups)
    weights = head.skinning_weights.T
    if not np.allclose(weights.sum(axis=1), 1, atol=1e-6, rtol=0):
        raise ValueError("Invalid skinning weights")
    for joint, name in enumerate(("left_eye", "right_eye"), start=2):
        if not np.allclose(weights[groups[name], joint], 1, atol=1e-6, rtol=0):
            raise ValueError(f"Invalid {name} joint binding")
    triangles = head.triangles
    identity = identity.astype(np.float32, copy=False)
    vertices = head.template_vertex_positions + np.einsum("i,ivc->vc", identity, head.vertex_identity_basis)
    joints = head.template_joint_positions + np.einsum("i,ijc->jc", identity, head.joint_identity_basis)
    vertices -= joints[0]
    joints -= joints[0]

    nodes = []
    for i, (name, parent) in enumerate(zip(head.joint_names, head.joint_parent_indices)):
        offset = joints[i] if parent < 0 else joints[i] - joints[parent]
        nodes.append({"name": name, "translation": offset.tolist()})
        if parent >= 0:
            nodes[parent].setdefault("children", []).append(i)
    nodes.append({"name": "face", "mesh": 0, "skin": 0})
    buffer = _Buffer()
    # glTF stores matrix entries in column-major order.
    inverse = np.tile(np.eye(4, dtype=np.float32), (4, 1, 1))
    inverse[:, 3, :3] = -joints
    skin = {"joints": [0, 1, 2, 3], "skeleton": 0,
            "inverseBindMatrices": buffer.append(inverse, "MAT4")}

    _seat_lower_arch(vertices, triangles, groups,
                     deltas[names.index("lip_corner_puller_l")], deltas[names.index("lip_corner_puller_r")])
    normals = _normals(vertices, triangles)
    colors = _colors(groups)
    joint_indices = np.where(weights > 0, np.arange(4, dtype=np.uint8), np.uint8(0))
    materials, primitives = [], []
    for name, faces in _regions(groups, triangles):
        indices, local = np.unique(faces.flatten(), return_inverse=True)
        cornea = name.endswith("_cornea")
        pbr = {"metallicFactor": 0, "roughnessFactor": 0.16 if cornea else 0.65}
        material = {"name": name, "pbrMetallicRoughness": pbr}
        if cornea:
            material["alphaMode"] = "BLEND"
            pbr["baseColorFactor"] = [1, 1, 1, 0.055]
        attributes = {
            "POSITION": buffer.append(vertices[indices], "VEC3", bounds=True),
            "NORMAL": buffer.append(normals[indices], "VEC3"),
            "COLOR_0": buffer.append(colors[indices], "VEC3"),
            "JOINTS_0": buffer.append(joint_indices[indices], "VEC4"),
            "WEIGHTS_0": buffer.append(weights[indices], "VEC4"),
        }
        targets = [{"POSITION": buffer.append(delta[indices], "VEC3", bounds=True)}
                   for delta in deltas]
        primitives.append({"attributes": attributes, "material": len(materials),
                           "indices": buffer.append(local, "SCALAR"), "targets": targets})
        materials.append(material)

    output = Path(output_path)
    buffer.write(output, {
        "asset": {"version": "2.0"},
        "scene": 0,
        "scenes": [{"nodes": [0, 4]}],
        "nodes": nodes,
        "skins": [skin],
        "meshes": [{"extras": {"targetNames": names}, "primitives": primitives}],
        "materials": materials,
    })
    return output
