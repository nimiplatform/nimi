"""GNM head deformation and GLB round-trip checks."""

from importlib.util import find_spec
import json
import os
from pathlib import Path
import struct
import sys
import tempfile
import unittest


def setUpModule():
    for name in ("gnm", "gnm-head"):
        root = str(Path(__file__).parent / name)
        sys.path.insert(0, root)
        unittest.addModuleCleanup(sys.path.remove, root)


@unittest.skipUnless(find_spec("numpy"), "requires NumPy")
class HeadRigTests(unittest.TestCase):
    def test_inactive_expression_and_misplaced_gaze(self):
        import numpy as np
        from rig import _check_expressions

        # Left and right eyeballs, lids, then lower and upper lips. Sub-micrometre noise is
        # present on the eyeballs of the original basis.
        groups = {name: np.isin(np.arange(6), ids) for name, ids in {
            "left_eye": [0], "right_eye": [1], "eye_sockets": [2, 3],
            "lower_lip": [4], "upper_lip": [5], "skin_exterior": [2, 3, 4, 5], "left": [0, 2], "right": [1, 3],
        }.items()}
        names = ["eyes_look_up_l", "eyes_look_down_r", "jaw_drop"]
        deltas = np.zeros((3, 6, 3), np.float32)
        deltas[0, 0, 0] = 8e-7
        deltas[0, 2, 1], deltas[1, 3, 1], deltas[2, 4, 1] = 0.002, -0.004, -0.02
        _check_expressions(names, deltas, groups)
        wrong = deltas.copy()
        wrong[2, 4, 1] = -1e-7
        wrong[2, 2, 1] = -0.009
        with self.assertRaisesRegex(ValueError, "jaw_drop"):
            _check_expressions(names, wrong, groups)
        for channel, vertex, distance in [(2, 4, 0), (0, 0, 0.008), (1, 3, 0), (2, 4, np.nan)]:
            with self.subTest(channel=channel, vertex=vertex, distance=distance):
                bad = deltas.copy()
                bad[channel, vertex, 1] = distance
                if channel == 1:
                    bad[channel, 2, 1] = 0.004  # Only the opposite eyelid responds.
                with self.assertRaisesRegex(ValueError, names[channel]):
                    _check_expressions(names, bad, groups)

    @unittest.skipUnless(os.environ.get("NIMI_GNM_TEST_MODELS"), "requires GNM v4 models")
    def test_real_basis_and_skinning_survive_material_split(self):
        import numpy as np
        from gnm.shape import gnm_numpy
        from rig import export_head

        models = Path(os.environ["NIMI_GNM_TEST_MODELS"]) / "gnm-v4/v4_0"
        head = gnm_numpy.GNM.from_custom_file(models / "gnm_head.npz")
        xr = models / "gnm_openxr_head.npz"
        identity = np.zeros(head.identity_dim, np.float32)
        identity[0] = 0.5
        with tempfile.TemporaryDirectory() as directory:
            raw = export_head(head, xr, identity, Path(directory) / "head.glb").read_bytes()
        length, = struct.unpack_from("<I", raw, 12)
        doc = json.loads(raw[20:20 + length])

        def read(ref):
            accessor = doc["accessors"][ref]
            view = doc["bufferViews"][accessor["bufferView"]]
            dtype = np.dtype({5121: "u1", 5125: "<u4", 5126: "<f4"}[accessor["componentType"]])
            values = np.frombuffer(raw, dtype, view["byteLength"] // dtype.itemsize,
                                   28 + length + view["byteOffset"])
            return values.reshape(accessor["count"], -1)

        pivots = head.joint_positions_bind_pose(identity)
        inverse = read(doc["skins"][0]["inverseBindMatrices"]).reshape(4, 4, 4)
        np.testing.assert_allclose(inverse[:, 3, :3], pivots[0] - pivots, atol=1e-7)
        mesh, = doc["meshes"]
        tiles = head.triangle_udim_tiles
        self.assertEqual(len(mesh["primitives"]), 7)
        weights = np.zeros_like(head.skinning_weights.T)
        vertices = np.full_like(head.template_vertex_positions, np.nan)
        with np.load(xr) as source:
            self.assertEqual(mesh["extras"]["targetNames"], source["expression_names"].tolist())
            expected = source["expression_basis"]
        offsets = np.full_like(expected, np.nan)
        for tile, primitive in enumerate(mesh["primitives"], 1001):
            attrs = primitive["attributes"]
            indices = read(primitive["indices"]).ravel()
            original = head.triangles[tiles == tile].ravel()
            position = read(attrs["POSITION"])
            ids = np.full(len(position), -1, dtype=np.int32)
            ids[indices] = original
            self.assertTrue((ids >= 0).all())
            np.testing.assert_array_equal(ids[indices], original)
            vertices[ids] = position
            np.add.at(weights, (ids[:, None], read(attrs["JOINTS_0"])), read(attrs["WEIGHTS_0"]))
            for channel, target in enumerate(primitive["targets"]):
                offsets[channel, ids] = read(target["POSITION"])
        # The exporter seats the lower dental arch behind the fitted cheeks.
        neutral = head(identity=identity) - pivots[0]
        fixed = ~head.vertex_group_mask("lower_teeth_and_gums")
        np.testing.assert_allclose(vertices[fixed], neutral[fixed], atol=1e-7)
        np.testing.assert_array_equal(weights, head.skinning_weights.T)
        np.testing.assert_array_equal(offsets, expected)
        movement = np.linalg.norm(offsets, axis=2)
        self.assertTrue((movement.max(axis=1) > 1e-6).all())
        self.assertLess(movement[14:22, head.vertex_group_mask("eyes")].max(), 1e-6)
        for i, side in enumerate(("left", "right")):
            lids = head.vertex_group_mask(side, "&eye_sockets", "&skin_exterior")
            self.assertTrue((movement[12+i:22:2, lids].max(axis=1) > 0.001).all())
