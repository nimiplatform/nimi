"""Resolve one usable portrait before running the single-person fitter."""

import numpy as np

from gnm.prediction.predictors.core import rectangle, region_of_interest, sliding_window
from gnm.prediction.predictors.detectors import detector, iterative_detector, nms


def detect_single(glr, image):
    frame = rectangle.Rectangle.from_image(image)
    # The largest and smallest windows cover a portrait and adjacent subjects.
    # Score tight landmark bounds, not the overlapping search windows.
    rois = sliding_window.prepare_multiscale_sliding_window_rois(
        frame, glr.roi_size, roi_size_ratios=(0.70, 1.0), overlap=0.38, padding=0.0
    )
    rois = (*rois, region_of_interest.ROI.from_image(
        image, glr.roi_size, 0.0, framing_policy=glr.roi_framing_policy
    ))
    result = glr.predict_from_rois(np.broadcast_to(image, (len(rois), *image.shape)), rois)
    candidates = []
    for points, sigmas in zip(result.image_coordinates, result.normalized_sigmas, strict=True):
        visible = frame.contains(points)
        if visible.mean() < 0.5:
            continue
        # GLR returns uncertainties relative to the crop. Reject unreliable
        # regressions even on a blank image, where it still predicts points.
        uncertainty = float(np.median(sigmas[visible]))
        if uncertainty <= 0.04:
            candidates.append(detector.BoundingBox.from_points(
                points[visible], confidence=1.0 / (1.0 + uncertainty)
            ))
    if not candidates:
        raise ValueError("AI_FACE_TARGET_MISSING")
    if len(nms.nms(candidates, threshold=0.20)) > 1:
        raise ValueError("AI_FACE_TARGET_AMBIGUOUS")
    return iterative_detector.IterativeDetector(model=glr)
