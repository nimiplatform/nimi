"""Single-invocation CPU portrait fitting for the Runtime vision host."""

from functools import partial
from io import BytesIO
import json
from pathlib import Path
import sys

# The host runs Python in isolated mode. Import only the verified Driver bundle.
if __name__ == "__main__":
    sys.path.insert(0, str(Path(__file__).resolve().parent))

import jax
import numpy as np
from PIL import Image, ImageOps
from detector import detect_single
from rig import export_head
from gnm.prediction import gnm_loader
from gnm.prediction.fitter import collection, first_order_fitter, forward, parameters
from gnm.prediction.fitter.losses import face_losses
from gnm.prediction.fitter.processors import (
    box, gmr, image_io, intrinsics, landmark_weights, landmarks, pnp_initializer,
)
from gnm.prediction.fitter.scenarios import collection_builder, presets, scenario
from gnm.prediction.predictors.backends import tflite
from gnm.prediction.predictors.core import region_of_interest
from gnm.prediction.predictors.gmr import GMRModel
from gnm.prediction.predictors.landmarks import LandmarkModel
from gnm.prediction.predictors.metadata import inference_metadata
from gnm.shape import gnm_jax, gnm_numpy


def probe_environment():
    """Run a CPU computation while preparing the immutable dependency profile."""
    import importlib.metadata
    import platform
    import struct
    import sysconfig

    value = jax.numpy.ones(1).sum()
    print(json.dumps({
        "python_version": platform.python_version(),
        "python_implementation": platform.python_implementation(),
        "python_cache_tag": sys.implementation.cache_tag,
        "python_soabi": sysconfig.get_config_var("SOABI") or "",
        "python_platform": sys.platform,
        "python_machine": platform.machine(),
        "python_pointer_bits": struct.calcsize("P") * 8,
        "device": value.device.platform,
        "device_name": value.device.device_kind,
        "allocation": float(value),
        "installed_distributions": sorted(
            f"{d.metadata['Name']}=={d.version}"
            for d in importlib.metadata.distributions() if d.metadata["Name"]
        ),
    }))


def _predictor(model_type, model, metadata_path):
    metadata = inference_metadata.InferenceMetadata.from_proto_json_dict(
        json.loads(metadata_path.read_text(encoding="utf-8"))
    )
    backend = tflite.TFLiteBackend.from_path(
        model, options=tflite.TFLiteOptions(accelerator="cpu", num_threads=6)
    )
    return model_type(
        backend=backend,
        metadata=metadata,
        signature=(metadata.default_signature if model_type is LandmarkModel
                   else "inference_with_camera_to_image"),
        roi_framing_policy=region_of_interest.ROIFramingPolicy.FIT_ASPECT_RATIO,
    )


def _fit(image, detector, head, glr, regressor):
    builder = collection_builder.CollectionBuilder.from_scenario(
        scenario.Scenario.SINGLE_PERSON_IMAGE, gnm_np=head,
        image_processor=image_io.ImageProcessor.from_images([image]),
    )
    observations = collection.Collection()
    params = parameters.FittingParameters()
    stages = (
        builder.processors[0],
        box.IndependentImageBoxProcessor(detector=detector),
        landmarks.DenseLandmarksProcessor(model=glr, refinement_steps=0),
        *builder.processors[1:],
        landmark_weights.OutOfFrameWeightsProcessor(),
        intrinsics.IntrinsicsFromImageSizeProcessor(),
        gmr.GMRProcessor(model=regressor, gnm_np=head),
        pnp_initializer.GNMPnPInitializer(gnm_np=head),
        first_order_fitter.FirstOrderFitter(
            stages=presets.single_image_preset(),
            forward_fn=partial(forward.landmark_fitting_forward, gnm_jnp=gnm_jax.GNM.from_gnm(head)),
            losses=face_losses.build_face_loss(gnm_np=head),
            verbose=False,
        ),
    )
    for stage in stages:
        observations, params = stage.process(observations, params)
        if isinstance(stage, box.IndependentImageBoxProcessor) and not observations.boxes.mask.any():
            raise ValueError("AI_FACE_TARGET_MISSING")
    return np.asarray(params.gnm.identity.value).ravel()


def main(width, height, glr_model, glr_metadata, gmr_model, gmr_metadata, head_path, xr_path, output):
    try:
        with Image.open(BytesIO(sys.stdin.buffer.read()), formats=("JPEG", "PNG")) as source:
            image = np.asarray(ImageOps.exif_transpose(source).convert("RGB"))
        if image.shape[:2] != (int(height), int(width)):
            return "AI_INPUT_INVALID"
    except (OSError, ValueError):
        return "AI_INPUT_INVALID"

    try:
        glr = _predictor(LandmarkModel, glr_model, Path(glr_metadata))
        regressor = _predictor(GMRModel, gmr_model, Path(gmr_metadata))
        head = gnm_numpy.GNM.from_custom_file(head_path)
        gnm_loader.register_fitter_vertex_groups(head)
    except (OSError, ValueError, TypeError, RuntimeError, KeyError):
        return "AI_LOCAL_EXECUTION_LOAD_FAILED"

    try:
        detector = detect_single(glr, image)
        identity = _fit(image, detector, head, glr, regressor)
    except ValueError as exc:
        if str(exc) in ("AI_FACE_TARGET_MISSING", "AI_FACE_TARGET_AMBIGUOUS"):
            return str(exc)
        raise
    try:
        export_head(head, xr_path, identity, output)
    except (OSError, ValueError, KeyError):
        return "AI_OUTPUT_INVALID"
    return None


if __name__ == "__main__":
    failure = main(*sys.argv[1:])
    if failure:
        print(failure)
        sys.exit(1)
