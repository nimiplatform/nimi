# Modified for Nimi: omit remote and directory-based model discovery.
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

"""GNM model loading helpers with prediction vertex group registration."""

from collections.abc import Sequence
import io
from typing import Final

from etils import epath
from gnm.shape import gnm_numpy
from gnm.shape import gnm_xnp
import numpy as np

FITTER_HEAD_VERTEX_GROUP_NAMES: Final[tuple[str, ...]] = (
    "eyelid_shrinkwrap",
    "eyelid_keepabove",
    "eyelid_thickness",
    "sclera_exteriors",
    "corneas",
    "tongue_tip",
    "tongue_middle",
    "tongue_back",
)

COMPATIBLE_MAJOR_VERSIONS: Final[tuple[gnm_numpy.GNMMajorVersion, ...]] = (
    gnm_numpy.GNMMajorVersion.V3,
    gnm_numpy.GNMMajorVersion.V4,
)

_PACKAGE_NAME: Final[str] = __package__ or "gnm.prediction"
_DEFAULT_VERTEX_GROUPS_DIR: Final[epath.Path] = (
    epath.resource_path(_PACKAGE_NAME) / "data" / "fitter" / "vertex_groups"
)


def register_fitter_vertex_groups(
    gnm_model: gnm_xnp.GNM,
    *,
    group_names: Sequence[str] = FITTER_HEAD_VERTEX_GROUP_NAMES,
    vertex_groups_dir: epath.PathLike = _DEFAULT_VERTEX_GROUPS_DIR,
) -> None:
  """Registers missing prediction/fitter vertex groups via `add_vertex_group`.

  Loads each `<name>.npz` from `vertex_groups_dir`, validates variant, major
  version, and vertex count against `gnm_model`, and calls
  `gnm_model.add_vertex_group(name, weights)` for any group not already present
  in `gnm_model.vertex_group_names`. Idempotent: pre-existing groups (such as
  GNM V2 bundled eyelid groups) are preserved unchanged.

  Args:
    gnm_model: GNM model instance (`gnm_numpy.GNM` or `gnm_jax.GNM`) to mutate
      via `GNM.add_vertex_group`.
    group_names: Ordered sequence of group names to load and register.
    vertex_groups_dir: Directory containing `<name>.npz` files. Defaults to
      `gnm/prediction/data/fitter/vertex_groups/`.

  Raises:
    FileNotFoundError: If `<name>.npz` does not exist in the resolved
      directory.
    ValueError: If `gnm_model.variant` does not match the packaged variant,
      if `gnm_model.major_version` is not in `COMPATIBLE_MAJOR_VERSIONS`,
      or if `gnm_model.num_vertices` does not match the packaged weight
      array length.
  """
  resolved_dir = epath.Path(vertex_groups_dir)

  for group_name in group_names:
    file_path = resolved_dir / f"{group_name}.npz"
    if not file_path.is_file():
      raise FileNotFoundError(
          f'Vertex group file "{file_path}" not found. Ensure the'
          " corresponding .npz asset is included in data dependencies."
      )

    with io.BytesIO(file_path.read_bytes()) as buffer:
      with np.load(buffer, allow_pickle=False) as archive:
        packaged_variant = gnm_numpy.GNMVariant(str(archive["variant"]))
        raw_weights = np.asarray(archive[group_name], dtype=np.float32)

    if gnm_model.variant != packaged_variant:
      raise ValueError(
          f'Vertex group "{group_name}" requires GNM variant'
          f" {packaged_variant}, got {gnm_model.variant}."
      )
    if gnm_model.major_version not in COMPATIBLE_MAJOR_VERSIONS:
      raise ValueError(
          f'Vertex group "{group_name}" is only compatible with major versions'
          f" {COMPATIBLE_MAJOR_VERSIONS}, got {gnm_model.major_version}"
          f" (version {gnm_model.version})."
      )
    if raw_weights.ndim != 1 or raw_weights.shape[0] != gnm_model.num_vertices:
      raise ValueError(
          f'Vertex group "{group_name}" has shape {raw_weights.shape},'
          f" expected 1D array of length {gnm_model.num_vertices}."
      )

    if group_name in gnm_model.vertex_group_names:
      continue

    gnm_model.add_vertex_group(
        group_name,
        gnm_model.xnp.asarray(raw_weights, dtype=np.float32),
    )
