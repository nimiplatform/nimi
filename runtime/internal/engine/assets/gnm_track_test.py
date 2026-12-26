"""GNM presentation timing, fitting and raw landmark regressions."""

from fractions import Fraction
from importlib.util import find_spec
from io import BytesIO
from itertools import product
from pathlib import Path
import sys
import unittest


def setUpModule():
    assets = Path(__file__).parent
    for name in ("gnm", "gnm-track"):
        root = str(assets / name)
        sys.path.insert(0, root)
        unittest.addModuleCleanup(sys.path.remove, root)


def video_source(*, bframes=3, start=0, hold=1024, gap_at=26, audio=False,
                 fragmented=False, pixel_aspect=None, rotation=0):
    import av
    import numpy as np

    buf = BytesIO()
    options = {"movie_timescale": "10240"}
    if fragmented:
        options["movflags"] = "frag_keyframe+delay_moov"
    with av.open(buf, "w", format="mp4", options=options) as output:
        if audio:
            sound = output.add_stream("aac", rate=8000)
            sound.layout = "mono"
        stream = output.add_stream("libx264", rate=10)
        stream.width, stream.height = 48, 32
        if pixel_aspect is not None:
            stream.codec_context.sample_aspect_ratio = pixel_aspect
        if rotation:
            stream.set_display_rotation(rotation)
        stream.time_base = stream.codec_context.time_base = Fraction(1, 10240)
        stream.options = {"bf": str(bframes), "b_strategy": "0", "g": "26"}
        image = np.zeros((32, 48, 3), dtype=np.uint8)
        image[:8, :16] = 255
        for i in range(30):
            frame = av.VideoFrame.from_ndarray(image, format="rgb24")
            frame.pts = start + i * 1024 + (3072 if i >= gap_at else 0)
            output.mux(stream.encode(frame))
        packets = stream.encode()
        packets[-1].duration = hold
        output.mux(packets)
        if audio:
            silent = np.zeros((1, 40000), dtype=np.float32)
            sample = av.AudioFrame.from_ndarray(silent, format="fltp", layout="mono")
            sample.sample_rate = 8000
            output.mux(sound.encode(sample))
            output.mux(sound.encode())
    buf.seek(0)
    return buf


@unittest.skipUnless(find_spec("av") and find_spec("numpy"), "requires PyAV and NumPy")
class VideoTimingTests(unittest.TestCase):
    def test_pixel_aspect_is_applied_before_display_rotation(self):
        import numpy as np
        from video import decode

        square = decode(video_source(pixel_aspect=Fraction(1)))[0][0]
        np.testing.assert_array_equal(square, decode(video_source())[0][0])
        for ratio, width in ((Fraction(2), 96), (Fraction(1, 2), 24)):
            with self.subTest(ratio=ratio):
                frames, pts, base, duration = decode(video_source(pixel_aspect=ratio))
                self.assertEqual(frames[0].shape, (32, width, 3))
                self.assertEqual(np.count_nonzero(frames[0][0, :, 0] > 128), width // 3)
                rotated = decode(video_source(pixel_aspect=ratio, rotation=90))
                np.testing.assert_array_equal(rotated[0][0], np.rot90(frames[0]))
                np.testing.assert_array_equal(rotated[1], pts)
                self.assertEqual(rotated[2:], (base, duration))
        with self.assertRaisesRegex(ValueError, "dimensions"):
            decode(video_source(pixel_aspect=Fraction(3)))

    def test_display_matrix_rotates_then_mirrors(self):
        import av
        import numpy as np
        from video import decode

        source = video_source().getvalue()

        def remux(degrees=0, horizontal=False, vertical=False, matrix=None):
            buf = BytesIO()
            with av.open(BytesIO(source)) as src, av.open(buf, "w", format="mp4") as dst:
                stream = src.streams.video[0]
                out = dst.add_stream_from_template(stream)
                if matrix is None:
                    out.set_display_rotation(degrees, hflip=horizontal, vflip=vertical)
                else:
                    out.set_display_matrix(matrix)
                for packet in src.demux(stream):
                    if packet.pts is not None:
                        packet.stream = out
                        dst.mux(packet)
            buf.seek(0)
            return buf

        original = decode(BytesIO(source))[0][0]
        for angle, h, v in product(range(0, 360, 90), (False, True), (False, True)):
            with self.subTest(angle=angle, horizontal=h, vertical=v):
                expected = np.rot90(original, angle // 90)
                if h:
                    expected = np.fliplr(expected)
                if v:
                    expected = np.flipud(expected)
                np.testing.assert_array_equal(decode(remux(angle, h, v))[0][0], expected)
        # Shear with a reported rotation of zero must not pass as upright.
        shear = (65536, 0, 0, 8192, 65536, 0, 0, 0, 1073741824)
        with self.assertRaisesRegex(ValueError, "display matrix"):
            decode(remux(matrix=shear))

    def test_reordered_video_with_nonzero_origin_and_longer_audio(self):
        from video import decode

        # The B-frame encoding attaches the 4096-tick gap to the last
        # presentation frame's packet. Its actual hold is only 1024 ticks.
        for options in ({}, {"bframes": 0}, {"start": 30720}, {"audio": True},
                        {"gap_at": 29}, {"start": 30720, "fragmented": True}):
            with self.subTest(options=options):
                frames, pts, timebase, duration = decode(video_source(**options))
                start = options.get("start", 0)
                self.assertEqual(len(frames), 30)
                self.assertEqual(timebase, (1, 10240))
                self.assertEqual((pts[0], pts[-1], duration), (start, start + 32768, 33792))
                if options.get("gap_at", 26) == 26:
                    self.assertEqual(pts[26] - pts[25], 4096)

    def test_invalid_edit_rate_is_rejected(self):
        from video import decode

        data = bytearray(video_source().getvalue())
        rate = data.index(b"elst") + 20
        data[rate:rate + 4] = (2 << 16).to_bytes(4, "big")
        with self.assertRaises(ValueError):
            decode(BytesIO(data))

    def test_edit_preroll_is_not_a_missing_presentation_frame(self):
        from video import decode

        data = bytearray(video_source(bframes=0).getvalue())
        entry = data.index(b"elst") + 12
        # Show 16 frames starting three samples past the first keyframe.
        data[entry:entry + 4] = (16 * 1024).to_bytes(4, "big")
        data[entry + 4:entry + 8] = (3 * 1024).to_bytes(4, "big")
        frames, pts, _, duration = decode(BytesIO(data))
        self.assertEqual((len(frames), pts[0], pts[-1], duration), (16, 0, 15360, 16384))

    def test_fragment_without_its_declared_video_samples_is_rejected(self):
        from video import decode

        for bframes, audio in product((0, 3), (False, True)):
            with self.subTest(bframes=bframes, audio=audio):
                data = video_source(fragmented=True, bframes=bframes, audio=audio).getvalue()
                frames, pts, _, duration = decode(BytesIO(data))
                self.assertEqual((len(frames), pts[-1], duration), (30, 32768, 33792))
                # Keep the final moof, drop the entire following mdat.
                truncated = data[:data.rindex(b"mdat") - 4]
                self.assertEqual(truncated.count(b"moof"), 2)
                with self.assertRaisesRegex(ValueError, "Incomplete video timeline"):
                    decode(BytesIO(truncated))


gnm_dependencies = all(find_spec(name) for name in (
    "numpy", "scipy", "jax", "jaxtyping", "cv2", "typeguard", "etils", "absl"
))


@unittest.skipUnless(gnm_dependencies and find_spec("torch"), "requires GNM tracking profile")
class SolverTests(unittest.TestCase):
    @unittest.skipUnless(find_spec("av"), "requires PyAV")
    def test_last_hold_does_not_rescale_observed_intervals(self):
        import numpy as np
        from solver import _relative_intervals
        from video import decode

        _, base, _, duration = decode(video_source(bframes=0))
        _, held, _, extended = decode(video_source(bframes=0, hold=4096))
        self.assertEqual(extended - duration, 3072)
        np.testing.assert_array_equal(held, base)
        valid = np.ones(len(base), dtype=bool)
        dt, _ = _relative_intervals(base, valid)
        np.testing.assert_array_equal(dt, _relative_intervals(held, valid)[0])
        self.assertAlmostEqual(dt.mean(), 1.0, places=6)
        self.assertEqual(dt[25], 4 * dt[0])
        self.assertEqual(len(_relative_intervals(base[:1], valid[:1])[0]), 0)

    def test_sparse_and_dense_chunks_fit_every_observation_once(self):
        import numpy as np
        from solver import _chunks

        for rows, count in ((np.arange(0, 300, 2), 3), (np.arange(300), 5),
                            (np.arange(65), 1), (np.arange(66), 2), (np.arange(1), 1)):
            chunks = list(_chunks(rows))
            self.assertEqual(len(chunks), count)
            np.testing.assert_array_equal(np.concatenate([r[n:] for r, n in chunks]), rows)

    def test_missing_frames_break_velocity_and_acceleration_gradients(self):
        import numpy as np
        import torch
        from face_torch import temporal_losses
        from solver import _relative_intervals

        valid = np.array([True, True, True, False, True, False, True, True, True])
        pts = np.array([0, 1, 2, 3, 4, 5, 100, 101, 102])
        pairs = np.flatnonzero(valid)[:-1]
        dt, adjacent = (torch.from_numpy(v[pairs]) for v in _relative_intervals(pts, valid))
        torch.testing.assert_close(dt, torch.ones(6))

        def losses(values):
            x = torch.tensor(values, dtype=torch.float32, requires_grad=True)
            terms = temporal_losses(
                x[:, None, None, None], x[:, None], x[:, None, None], torch.ones(1),
                dt, adjacent,
            )
            sum(terms.values()).backward()
            self.assertGreater(terms["temporal_vertex_acceleration"].item(), 0)
            self.assertEqual(x.grad[3].item(), 0)
            return terms, x.grad

        baseline = losses([0, 1, 3, 4, 5, 6, 7])
        moved = losses([0, 1, 3, -90, 105, 106, 107])
        torch.testing.assert_close(moved, baseline)


@unittest.skipUnless(gnm_dependencies, "requires GNM landmark dependencies")
class LandmarkTests(unittest.TestCase):
    def test_failed_pnp_keeps_current_gmr_pose_after_occlusion(self):
        import numpy as np
        from scipy.spatial.transform import Rotation
        from gnm.prediction.fitter.camera import Camera
        from gnm.prediction.fitter.parameters import GNMParameters
        from gnm.prediction.fitter.initialization.pnp import PnPResult
        from gnm.prediction.fitter.processors.pnp_initializer import _apply_gnm_pnp_alignment

        rotations = np.zeros((1, 3, 1, 4, 3), dtype=np.float32)
        rotations[0, 2, 0, 0, 0] = -0.35
        rotations[0, 2, 0, 2, 1] = 0.3
        translation = np.zeros((1, 3, 1, 3), dtype=np.float32)
        translation[0, 2, 0] = [1, 3, 5]
        params = GNMParameters.create(
            identity=np.zeros((1, 1)), expression=np.zeros((1, 3, 1)),
            rotations=rotations, translation=translation,
        )
        camera = Camera.create(image_size=(48, 32))
        for angle in (0.2, 0.7):
            with self.subTest(angle=angle):
                pnp = PnPResult(
                    rotations=Rotation.from_euler("x", [[angle], [0], [0]]).as_matrix()[None, :, None],
                    translations=np.array([[7, 8, 9], [0, 0, 0], [0, 0, 0]])[None, :, None],
                    valid_mask=np.array([True, False, False])[None, :, None],
                )
                result = _apply_gnm_pnp_alignment(
                    params, camera, pnp, view_weights=np.array([[[1.], [0.], [1.]]]),
                    initialize_translations=True, initialize_rotations=True,
                )
                np.testing.assert_allclose(result.rotations.value[0, 0, 0, 0], [angle, 0, 0], atol=1e-6)
                np.testing.assert_array_equal(result.translation.value[0, 0, 0], [7, 8, 9])
                np.testing.assert_array_equal(result.rotations.value[0, 2], rotations[0, 2])
                np.testing.assert_array_equal(result.translation.value[0, 2], translation[0, 2])

    def test_nonfinite_prediction_fails_before_candidate_filtering(self):
        import numpy as np
        from gnm.prediction.predictors.landmarks import LandmarkDecoder
        from gnm.prediction.predictors.metadata.landmark_metadata import LandmarkMetadata

        decoder = LandmarkDecoder(metadata=LandmarkMetadata(
            image_key="image", coordinates_key="points", variances_key="variance"
        ))
        batch = {"points": np.zeros((2, 4, 2)), "variance": np.full((2, 4), 10000.)}
        self.assertEqual(decoder(batch).sigmas[0, 0, 0], 100.)
        for key, value in (("points", np.nan), ("variance", np.inf), ("variance", -np.inf)):
            with self.subTest(key=key, value=value):
                broken = batch[key].copy()
                broken[1] = value
                with self.assertRaises(ArithmeticError):
                    decoder({**batch, key: broken})
