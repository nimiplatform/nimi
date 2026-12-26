# Modified for Nimi: omit frame-index trajectory interpolation and smoothing.
# Copyright 2026 Google LLC
#
# Licensed under the Apache License, Version 2.0 (the "License");
# you may not use this file except in compliance with the License.
# You may obtain a copy of the License at
#
#     https://www.apache.org/licenses/LICENSE-2.0
#
# Unless required by applicable law or agreed to in writing, software
# distributed under the License is distributed on an "AS IS" BASIS,
# WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
# See the License for the specific language governing permissions and
# limitations under the License.

"""Perspective-n-Point (PnP) algorithms for rigid 2D-to-3D spatial alignment.

Provides functions to estimate rigid 3D-to-2D camera poses or relative spatial
alignments from correspondences between 3D points and 2D landmark
observations using Perspective-n-Point (PnP) solvers.
"""

from collections.abc import Iterator
import dataclasses

import cv2
from gnm.prediction.fitter import camera as camera_module
from gnm.prediction.fitter import correspondences as correspondences_module
from gnm.prediction.fitter import parameters as param_module
from gnm.shape import gnm_numpy
import jax.numpy as jnp
import jaxtyping as jt
import numpy as np

# OpenCV's cv2.solvePnP / cv2.solvePnPRansac requires at least 4 2D-3D
# correspondences to uniquely determine a 6-DoF rigid pose.
_MIN_LANDMARKS_FOR_SOLVE_PNP = 4


@dataclasses.dataclass(frozen=True, kw_only=True)
class SolvePnPParams:
  """Configuration parameters for OpenCV PnP / PnP-RANSAC solvers.

  Attributes:
    use_ransac: Whether to use cv2.solvePnPRansac instead of cv2.solvePnP.
    iterations_count: Number of RANSAC iterations when use_ransac is True.
    reprojection_error: RANSAC inlier threshold in pixels.
    confidence: RANSAC confidence probability in (0, 1).
  """

  use_ransac: bool = True
  iterations_count: int = 100
  reprojection_error: float = 8.0
  confidence: float = 0.99


@dataclasses.dataclass(frozen=True, kw_only=True)
class PnPResult:
  """Batched OpenCV object-to-camera PnP solution `(p_cam = R @ p_obj + t)`.

  Attributes:
    rotations: Leading-dims x (3, 3) rotation matrices.
    translations: Leading-dims x (3,) translation vectors.
    valid_mask: Leading-dims boolean mask indicating PnP success.
  """

  rotations: jt.Float[np.ndarray, "... 3 3"]
  translations: jt.Float[np.ndarray, "... 3"]
  valid_mask: jt.Bool[np.ndarray, "..."]


@dataclasses.dataclass(frozen=True, kw_only=True)
class PnPSingleFrameResult:
  """Result of single-frame PnP estimation.

  Attributes:
    success: Whether PnP estimation succeeded.
    rotation: (3, 3) rotation matrix from world to camera frame.
    translation: (3,) translation vector from world to camera frame.
  """

  success: bool
  rotation: jt.Float[np.ndarray, "3 3"]
  translation: jt.Float[np.ndarray, "3"]


def iter_posed_landmarks_3d(
    gnm_np: gnm_numpy.GNM,
    gnm_params: param_module.GNMParameters,
    correspondences: correspondences_module.CorrespondencesProtocol,
    *,
    include_pose: bool = True,
    batch_size: int | None = 64,
) -> Iterator[tuple[int, int, jt.Float[np.ndarray, "chunk L 3"]]]:
  """Yields `(start_index, end_index, landmarks_3d_chunk)` over `(P * F)`.

  Args:
    gnm_np: GNM model instance (NumPy backend).
    gnm_params: GNM parameters container providing shape and identity.
    correspondences: Correspondence mapping from vertices to landmarks.
    include_pose: Whether to apply root rotations and root translations. When
      False, evaluates in neutral/bind pose with zero rotations and translation.
    batch_size: Maximum chunk size when evaluating the GNM model across
      (num_people * num_frames). If None, evaluates all instances at once.

  Yields:
    Tuples of (start_index, end_index, landmarks_3d_chunk).

  Raises:
    ValueError: If `batch_size is not None and batch_size <= 0`.
  """
  if batch_size is not None and batch_size <= 0:
    raise ValueError(
        f"batch_size must be a positive integer or None, got {batch_size}."
    )

  for batch in param_module.iter_parameter_batches(
      gnm_params, batch_size=batch_size
  ):
    if include_pose:
      rotations = batch["rotations"]
      translation = batch["translation"]
    else:
      rotations = batch["rotations"].copy()
      rotations[..., 0, :] = 0.0
      translation = np.zeros_like(batch["translation"])

    vertices_3d = gnm_np(
        batch["identity"],
        batch["expression"],
        rotations,
        translation,
    )
    chunk_vertices = np.asarray(vertices_3d, dtype=np.float32)
    chunk_len = batch["end_index"] - batch["start_index"]
    if chunk_vertices.ndim == 2:
      chunk_vertices = np.broadcast_to(
          chunk_vertices, (chunk_len, *chunk_vertices.shape)
      )
    chunk_points_3d = np.asarray(
        correspondences.apply(jnp.asarray(chunk_vertices, dtype=jnp.float32)),
        dtype=np.float32,
    )
    chunk_points_3d = chunk_points_3d.reshape(chunk_len, -1, 3)
    yield batch["start_index"], batch["end_index"], chunk_points_3d


def extrinsics_from_pnp_single_frame(
    landmarks_2d: jt.Float[jt.ArrayLike, "num_landmarks 2"],
    weights: jt.Float[jt.ArrayLike, "num_landmarks"],
    landmarks_3d: jt.Float[jt.ArrayLike, "num_landmarks 3"],
    camera: camera_module.Camera,
    min_landmarks: int = _MIN_LANDMARKS_FOR_SOLVE_PNP,
    *,
    mask: jt.Bool[jt.ArrayLike, "num_landmarks"] | None = None,
    solve_params: SolvePnPParams = SolvePnPParams(),
) -> PnPSingleFrameResult:
  """Estimates world-to-camera pose for a single frame via PnP.

  Args:
    landmarks_2d: 2D landmark coordinates (num_landmarks, 2).
    weights: Landmark confidence weights (num_landmarks,).
    landmarks_3d: 3D template landmarks (num_landmarks, 3).
    camera: Camera instance defining projection intrinsics and distortion.
    min_landmarks: Minimum required valid landmarks.
    mask: Optional boolean landmark validity mask (num_landmarks,).
    solve_params: SolvePnP solver parameters.

  Returns:
    PnPSingleFrameResult containing (success, rotation, translation).
  """
  points_2d = np.asarray(landmarks_2d, dtype=np.float64)
  points_3d = np.asarray(landmarks_3d, dtype=np.float64)
  weight_array = np.asarray(weights, dtype=np.float64)

  valid_landmarks_mask = weight_array > 0.0
  if mask is not None:
    valid_landmarks_mask = valid_landmarks_mask & np.asarray(mask, dtype=bool)

  image_size_arr = np.asarray(
      camera.image_size.value, dtype=np.float64
  ).reshape(-1)[:2]
  width, height = float(image_size_arr[0]), float(image_size_arr[1])
  inside_bounds = (
      (points_2d[:, 0] >= 0.0)
      & (points_2d[:, 0] < width)
      & (points_2d[:, 1] >= 0.0)
      & (points_2d[:, 1] < height)
  )
  valid_landmarks_mask = valid_landmarks_mask & inside_bounds

  if np.count_nonzero(valid_landmarks_mask) < min_landmarks:
    return PnPSingleFrameResult(
        success=False,
        rotation=np.eye(3, dtype=np.float64),
        translation=np.zeros((3,), dtype=np.float64),
    )

  object_points = points_3d[valid_landmarks_mask]
  image_points = points_2d[valid_landmarks_mask].copy()

  _, intrinsic_matrix_jnp = camera.get_opencv_matrices()
  intrinsic_matrix = (
      np.asarray(intrinsic_matrix_jnp, dtype=np.float64)
      .reshape(-1, 3, 3)[0]
      .copy()
  )

  skew = float(intrinsic_matrix[0, 1])
  if abs(skew) > 0.0:
    fy = max(abs(float(intrinsic_matrix[1, 1])), 1e-7)
    cy = float(intrinsic_matrix[1, 2])
    image_points[:, 0] = (
        image_points[:, 0] - skew * (image_points[:, 1] - cy) / fy
    )
    intrinsic_matrix[0, 1] = 0.0

  distortion_coefficients = np.zeros((4, 1), dtype=np.float64)

  try:
    if solve_params.use_ransac:
      success, rotation_vector, translation_vector, _ = cv2.solvePnPRansac(
          object_points,
          image_points,
          intrinsic_matrix,
          distortion_coefficients,
          iterationsCount=solve_params.iterations_count,
          reprojectionError=solve_params.reprojection_error,
          confidence=solve_params.confidence,
          flags=cv2.SOLVEPNP_EPNP,
      )
    else:
      success, rotation_vector, translation_vector = cv2.solvePnP(
          object_points,
          image_points,
          intrinsic_matrix,
          distortion_coefficients,
          flags=cv2.SOLVEPNP_EPNP,
      )
  except cv2.error:
    success = False
    rotation_vector = np.zeros((3, 1), dtype=np.float64)
    translation_vector = np.zeros((3, 1), dtype=np.float64)

  if not success:
    return PnPSingleFrameResult(
        success=False,
        rotation=np.eye(3, dtype=np.float64),
        translation=np.zeros((3,), dtype=np.float64),
    )

  rotation_matrix = cv2.Rodrigues(rotation_vector)[0]
  translation = translation_vector.reshape(3)
  return PnPSingleFrameResult(
      success=True,
      rotation=rotation_matrix,
      translation=translation,
  )
