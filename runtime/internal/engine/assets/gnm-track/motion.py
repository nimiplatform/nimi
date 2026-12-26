"""Map a fitted performance to the portable XR_ANDROID_face_tracking timeline."""

import json
from pathlib import Path

from ai_edge_litert.interpreter import Interpreter
import numpy as np
from scipy.spatial.transform import Rotation

from gnm.shape.conversion.openxr.pca_to_openxr.eye_look_converter import EyeLookConverter


class FaceMapper:
    def __init__(self, mapper_path, mapper_metadata_path):
        metadata = json.loads(Path(mapper_metadata_path).read_text(encoding="utf-8"))
        self.eyes = EyeLookConverter(metadata["output_expression_names"])
        self.net = Interpreter(model_path=str(mapper_path), num_threads=1)
        self.net.allocate_tensors()
        self.source = self.net.get_input_details()[0]["index"]
        self.target = self.net.get_output_details()[0]["index"]

    def weights(self, expression, rotations):
        rows = []
        for row in np.ascontiguousarray(expression, dtype=np.float32):
            self.net.set_tensor(self.source, row[None])
            self.net.invoke()
            rows.append(self.net.get_tensor(self.target)[0])
        return self.eyes(np.array(rows), rotations[:, 2], rotations[:, 3])

    def motion(self, capture):
        valid = capture["valid"]
        # All untracked frames retain their exact time but have no pose.
        rotations = capture["rotations"][valid]
        weights = self.weights(capture["expr"][valid], rotations)
        # Convert from camera axes to an upright +Z rest pose, independently
        # of the initial frame. The receiver distributes this rotation once.
        basis = Rotation.from_matrix(np.diag([1.0, -1.0, -1.0]))
        heads = (
            basis * Rotation.from_rotvec(rotations[:, 0]) * Rotation.from_rotvec(rotations[:, 1])
        ).as_rotvec()

        frames = []
        i = 0
        for pts, tracked in zip(capture["pts"], valid, strict=True):
            frame = {"pts": int(pts), "status": "tracked" if tracked else "untracked"}
            if tracked:
                frame.update(
                    weights=weights[i].tolist(),
                    headRotVec=heads[i].tolist(),
                    leftEyeRotVec=rotations[i, 2].tolist(),
                    rightEyeRotVec=rotations[i, 3].tolist(),
                )
                i += 1
            frames.append(frame)
        num, den = capture["timebase"]
        return {
            "version": 1,
            "timeBase": {"num": int(num), "den": int(den)},
            "durationTicks": int(capture["duration"]),
            "frames": frames,
        }
