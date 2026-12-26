"""One local H.264 performance to a source-timed, portable face track."""

from io import BytesIO
import json
from pathlib import Path
import sys

if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import av
import numpy as np
import torch
from detector import detect_single
from motion import FaceMapper
from solver import runs, solve
from video import decode
from gnm.prediction import gnm_loader
from gnm.prediction.fitter import bounding_box, collection, parameters
from gnm.prediction.fitter.processors import (
    box, gmr, image_io, intrinsics, landmark_weights, landmarks, pnp_initializer,
)
from gnm.prediction.fitter.scenarios import collection_builder, scenario
from gnm.prediction.predictors.backends import tflite
from gnm.prediction.predictors.core import region_of_interest
from gnm.prediction.predictors.detectors import sliding_window_detector
from gnm.prediction.predictors.gmr import GMRModel
from gnm.prediction.predictors.landmarks import LandmarkModel
from gnm.prediction.predictors.metadata import inference_metadata
from gnm.prediction.predictors.trackers import landmark_tracker
from gnm.shape import gnm_numpy


def _predictor(model_type, path, metadata_path):
    metadata = inference_metadata.InferenceMetadata.from_proto_json_dict(
        json.loads(Path(metadata_path).read_text(encoding="utf-8"))
    )
    backend = tflite.TFLiteBackend.from_path(path, options=tflite.TFLiteOptions(accelerator="gpu"))
    return model_type(
        backend=backend, metadata=metadata,
        signature=(metadata.default_signature if model_type is LandmarkModel
                   else "inference_with_camera_to_image"),
        roi_framing_policy=region_of_interest.ROIFramingPolicy.FIT_ASPECT_RATIO,
    )


def _tracked_boxes(glr, frames):
    visible = np.ones(len(frames), dtype=bool)
    for i, image in enumerate(frames):
        try:
            detect_single(glr, image)
        except ValueError as exc:
            if str(exc) != "AI_FACE_TARGET_MISSING":
                raise
            visible[i] = False
    xyxy = np.full((len(frames), 4), np.nan, dtype=np.float32)
    for first, end in runs(visible):
        tracker = landmark_tracker.LandmarkTracker(
            model=glr, detector=sliding_window_detector.SlidingWindowDetector(model=glr),
            verbose=False,
        )
        tubes = tracker.track_in_video(np.stack(frames[first:end]))
        if tubes:
            for i, rect in enumerate(tubes[0].boxes, start=first):
                if rect is not None:
                    xyxy[i] = rect.xyxy
    mask = np.isfinite(xyxy).all(axis=1)
    if not mask.any():
        raise ValueError("AI_FACE_TARGET_MISSING")
    return bounding_box.BoundingBox.create(xyxy=xyxy[None, :, None, :], mask=mask[None, :, None])


def _initialize(head, glr, regressor, frames):
    boxes = _tracked_boxes(glr, frames)
    builder = collection_builder.CollectionBuilder.from_scenario(
        scenario.Scenario.SINGLE_PERSON_VIDEO, gnm_np=head,
        image_processor=image_io.ImageProcessor.from_images(frames),
    )
    observations, params = collection.Collection(), parameters.FittingParameters()
    for stage in (
        builder.processors[0],
        box.ConstantBoxProcessor(boxes=boxes),
        landmarks.DenseLandmarksProcessor(model=glr, refinement_steps=1),
        *builder.processors[1:],
        landmark_weights.OutOfFrameWeightsProcessor(),
        intrinsics.IntrinsicsFromImageSizeProcessor(),
        gmr.GMRProcessor(model=regressor, gnm_np=head),
        pnp_initializer.GNMPnPInitializer(gnm_np=head),
    ):
        observations, params = stage.process(observations, params)
    return observations, params


def main(glr_model, glr_metadata, gmr_model, gmr_metadata, head_path, mapper_path, mapper_metadata, output):
    try:
        with BytesIO(sys.stdin.buffer.read()) as source:
            frames, pts, timebase, duration = decode(source)
    except (av.error.FFmpegError, OSError, ValueError, OverflowError):
        return "AI_INPUT_INVALID"

    try:
        torch.cuda.init()
        head = gnm_numpy.GNM.from_custom_file(head_path)
        gnm_loader.register_fitter_vertex_groups(head)
        glr = _predictor(LandmarkModel, glr_model, glr_metadata)
        regressor = _predictor(GMRModel, gmr_model, gmr_metadata)
        mapper = FaceMapper(mapper_path, mapper_metadata)
    except (OSError, ValueError, TypeError, RuntimeError, KeyError):
        return "AI_LOCAL_EXECUTION_LOAD_FAILED"

    try:
        observations, params = _initialize(head, glr, regressor, frames)
    except ValueError as exc:
        if str(exc) in ("AI_FACE_TARGET_MISSING", "AI_FACE_TARGET_AMBIGUOUS"):
            return str(exc)
        raise
    indices = glr.decoder.metadata.landmark_indices
    valid = np.asarray(observations.boxes.mask).ravel()
    del frames, glr, regressor
    with torch.cuda.stream(torch.cuda.Stream()):
        expression, rotations = solve(head, observations, params, valid, indices, pts)
    try:
        track = mapper.motion(dict(expr=expression, rotations=rotations, valid=valid,
                                   pts=pts, timebase=timebase, duration=duration))
        Path(output).write_text(json.dumps(track, allow_nan=False, separators=(",", ":")), encoding="utf-8")
    except (ValueError, OSError):
        return "AI_OUTPUT_INVALID"
    return None


if __name__ == "__main__":
    failure = main(*sys.argv[1:])
    if failure:
        print(failure)
        sys.exit(1)
