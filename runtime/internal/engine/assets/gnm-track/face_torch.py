# SPDX-License-Identifier: Apache-2.0
# Adapted from alisson-anjos/ComfyUI-MFM gnm_face_torch.py, commit
# 342f8514b977938a80e21ffb2bbe223c2c9d0759. License in MFM-LICENSE.
# Google GNM model and fitter terms, Copyright 2026 Google LLC.
# Changes: remove PnP, export, UI and optimizer. Use the upstream
# model and its registered vertex groups. Avoid host copies during graph capture. Normalize
# velocity and acceleration by the relative source frame intervals.
import math
from gnm.shape.gnm_numpy import GNM

import numpy as np
from scipy import spatial
import torch
import torch.nn as nn

# Exact LIP_EDGE_LOOPS (8, 58) from gnm/prediction/fitter/losses/sticky_lips.py
_LIP_EDGE_LOOPS = np.array(
    [
        [10701, 10699, 10697, 10694, 10695, 11884, 11912, 11856],
        [10700, 10698, 10696, 10693, 10692, 11885, 11913, 11857],
        [10714, 10793, 10794, 10738, 10737, 11887, 11915, 11859],
        [10715, 10792, 10795, 10740, 10741, 11888, 11916, 11860],
        [10716, 10790, 10796, 10744, 10743, 11890, 11918, 11862],
        [10717, 10791, 10797, 10746, 10747, 11892, 11920, 11864],
        [10720, 10799, 10798, 10750, 10749, 11894, 11922, 11866],
        [10719, 10800, 10802, 10767, 10768, 11906, 11934, 11878],
        [10718, 10801, 10803, 10765, 10764, 11904, 11932, 11876],
        [10733, 10806, 10805, 10762, 10761, 11902, 11930, 11874],
        [10732, 10807, 10804, 10758, 10759, 11900, 11928, 11872],
        [10731, 10779, 10777, 10752, 10753, 11897, 11924, 11868],
        [10734, 10778, 10776, 10755, 10754, 11896, 11925, 11869],
        [10711, 10710, 10709, 10708, 10707, 11880, 11908, 11852],
        [12276, 12272, 12285, 12282, 12275, 12277, 12278, 12348],
        [4583, 4582, 4581, 4580, 4579, 5752, 5780, 5724],
        [4606, 4650, 4648, 4627, 4626, 5768, 5797, 5741],
        [4603, 4651, 4649, 4624, 4625, 5769, 5796, 5740],
        [4604, 4679, 4676, 4630, 4631, 5772, 5800, 5744],
        [4605, 4678, 4677, 4634, 4633, 5774, 5802, 5746],
        [4590, 4673, 4675, 4637, 4636, 5776, 5804, 5748],
        [4591, 4672, 4674, 4639, 4640, 5778, 5806, 5750],
        [4592, 4671, 4670, 4622, 4621, 5766, 5794, 5738],
        [4589, 4663, 4669, 4618, 4619, 5764, 5792, 5736],
        [4588, 4662, 4668, 4616, 4615, 5762, 5790, 5734],
        [4587, 4664, 4667, 4612, 4613, 5760, 5788, 5732],
        [4586, 4665, 4666, 4610, 4609, 5759, 5787, 5731],
        [4572, 4570, 4568, 4565, 4564, 5757, 5785, 5729],
        [4573, 4571, 4569, 4566, 4567, 5756, 5784, 5728],
        [5155, 5156, 5157, 5158, 4608, 5754, 5783, 5727],
        [4602, 4699, 4693, 4653, 4607, 5755, 5782, 5726],
        [4597, 4696, 4694, 4652, 4611, 5758, 5786, 5730],
        [4596, 4695, 4698, 4654, 4614, 5761, 5789, 5733],
        [4601, 4697, 4680, 4655, 4617, 5763, 5791, 5735],
        [4600, 4682, 4681, 4656, 4620, 5765, 5793, 5737],
        [4599, 4683, 4684, 4657, 4623, 5767, 5795, 5739],
        [4598, 4685, 4686, 4658, 4641, 5779, 5807, 5751],
        [4595, 4687, 4688, 4659, 4638, 5777, 5805, 5749],
        [4594, 4690, 4689, 4660, 4635, 5775, 5803, 5747],
        [4593, 4691, 4692, 4661, 4632, 5773, 5801, 5745],
        [4585, 4643, 4645, 4647, 4628, 5770, 5799, 5743],
        [4584, 4642, 4644, 4646, 4629, 5771, 5798, 5742],
        [4574, 4575, 4576, 4577, 4578, 5753, 5781, 5725],
        [12270, 12284, 12271, 12280, 12281, 12265, 12264, 12347],
        [10702, 10703, 10704, 10705, 10706, 11881, 11909, 11853],
        [10712, 10770, 10772, 10774, 10757, 11899, 11926, 11870],
        [10713, 10771, 10773, 10775, 10756, 11898, 11927, 11871],
        [10721, 10819, 10820, 10789, 10760, 11901, 11929, 11873],
        [10722, 10818, 10817, 10788, 10763, 11903, 11931, 11875],
        [10723, 10815, 10816, 10787, 10766, 11905, 11933, 11877],
        [10726, 10813, 10814, 10786, 10769, 11907, 11935, 11879],
        [10727, 10811, 10812, 10785, 10751, 11895, 11923, 11867],
        [10728, 10810, 10809, 10784, 10748, 11893, 11921, 11865],
        [10729, 10825, 10808, 10783, 10745, 11891, 11919, 11863],
        [10724, 10823, 10826, 10782, 10742, 11889, 11917, 11861],
        [10725, 10824, 10822, 10780, 10739, 11886, 11914, 11858],
        [10730, 10827, 10821, 10781, 10735, 11883, 11910, 11854],
        [11283, 11284, 11285, 11286, 10736, 11882, 11911, 11855],
    ],
    dtype=np.int32,
).T
_HALF_LIP_W = _LIP_EDGE_LOOPS.shape[1] // 2
DEFAULT_UPPER_LIP_GRID = _LIP_EDGE_LOOPS[:, :_HALF_LIP_W][1:-2, 5:-5]
DEFAULT_LOWER_LIP_GRID = _LIP_EDGE_LOOPS[:, _HALF_LIP_W:][1:-2, 5:-5]

_SCLERA_SIDE_INDICES = {"left": (17094, 17067), "right": (17480, 17453)}
_CORNEAL_APEX_INDEX = {"left": 17303, "right": 17689}
_LIMBUS_POINT_INDEX = {"left": 17179, "right": 17565}

_FP32_EPS = float(torch.finfo(torch.float32).eps)


# --------------------------------------------------------------------------
# Zero-safe differentiable math primitives
# --------------------------------------------------------------------------

def axis_angle_to_rotmat_torch(aa: torch.Tensor) -> torch.Tensor:
    """Zero-safe differentiable Rodrigues: (..., 3) -> (..., 3, 3)."""
    x, y, z = aa[..., 0], aa[..., 1], aa[..., 2]
    sq = x * x + y * y + z * z
    small = sq < 1e-8
    safe_sq = torch.where(small, torch.ones_like(sq), sq)
    theta = torch.sqrt(safe_sq)
    c1 = torch.where(small, 1.0 - sq / 6.0, torch.sin(theta) / theta)
    c2 = torch.where(small, 0.5 - sq / 24.0, (1.0 - torch.cos(theta)) / safe_sq)

    zero = torch.zeros_like(x)
    K = torch.stack(
        [
            torch.stack([zero, -z, y], dim=-1),
            torch.stack([z, zero, -x], dim=-1),
            torch.stack([-y, x, zero], dim=-1),
        ],
        dim=-2,
    )
    eye = torch.eye(3, dtype=aa.dtype, device=aa.device).expand_as(K)
    return eye + c1[..., None, None] * K + c2[..., None, None] * (K @ K)


def safe_div_torch(num: torch.Tensor, den: torch.Tensor, eps: float = _FP32_EPS) -> torch.Tensor:
    safe_den = torch.where(den.abs() < eps, torch.where(den < 0, -eps, eps), den)
    return num / safe_den


def safe_norm_torch(x: torch.Tensor, dim: int = -1, keepdim: bool = False, eps: float = _FP32_EPS) -> torch.Tensor:
    sq = (x * x).sum(dim=dim, keepdim=keepdim)
    safe_sq = sq.clamp_min(eps * eps)
    return torch.where(sq > 0, torch.sqrt(safe_sq), torch.zeros_like(sq))


def safe_normalize_torch(x: torch.Tensor, dim: int = -1, eps: float = _FP32_EPS) -> torch.Tensor:
    n = safe_norm_torch(x, dim=dim, keepdim=True, eps=eps)
    safe_n = torch.where(n > 0, n, torch.ones_like(n))
    return torch.where(n > 0, x / safe_n, torch.zeros_like(x))


def safe_angle_between_torch(a: torch.Tensor, b: torch.Tensor, eps: float = _FP32_EPS):
    dot_raw = (a * b).sum(dim=-1)
    ua = safe_normalize_torch(a, dim=-1, eps=eps)
    ub = safe_normalize_torch(b, dim=-1, eps=eps)
    cn = safe_norm_torch(torch.linalg.cross(ua, ub, dim=-1), dim=-1, eps=eps)
    ud = (ua * ub).sum(dim=-1)
    is_zero = (cn * cn + ud * ud) <= 0.0
    sc = torch.where(is_zero, torch.zeros_like(cn), cn)
    sd = torch.where(is_zero, torch.ones_like(ud), ud)
    ang = torch.atan2(sc, sd)
    return torch.where(is_zero, torch.zeros_like(ang), ang), dot_raw


def compute_vertex_normals_subset(vertices: torch.Tensor, local_tris: torch.Tensor, n_verts: int) -> torch.Tensor:
    """Angle-weighted unit vertex normals on a compact vertex subset (..., Vsub, 3)."""
    v0 = vertices[..., local_tris[:, 0], :]
    v1 = vertices[..., local_tris[:, 1], :]
    v2 = vertices[..., local_tris[:, 2], :]

    e01 = v1 - v0
    e02 = v2 - v0
    e12 = v2 - v1

    eps = 1e-12
    fn = safe_normalize_torch(torch.linalg.cross(e01, e02, dim=-1), dim=-1, eps=eps)
    u01 = safe_normalize_torch(e01, dim=-1, eps=eps)
    u02 = safe_normalize_torch(e02, dim=-1, eps=eps)
    u12 = safe_normalize_torch(e12, dim=-1, eps=eps)

    a0 = 2.0 * torch.asin((0.5 * safe_norm_torch(u01 - u02, dim=-1, eps=eps)).clamp(0.0, 1.0 - 1e-7))
    a1 = 2.0 * torch.asin((0.5 * safe_norm_torch(-u01 - u12, dim=-1, eps=eps)).clamp(0.0, 1.0 - 1e-7))
    a2 = 2.0 * torch.asin((0.5 * safe_norm_torch(-u02 + u12, dim=-1, eps=eps)).clamp(0.0, 1.0 - 1e-7))

    bshape = vertices.shape[:-2]
    vnorm = torch.zeros((*bshape, n_verts, 3), dtype=vertices.dtype, device=vertices.device)
    for c_idx, ang in enumerate((a0, a1, a2)):
        wfn = ang.unsqueeze(-1) * fn
        idx = local_tris[:, c_idx]
        vnorm.index_add_(-2, idx, wfn)

    norms = safe_norm_torch(vnorm, dim=-1, keepdim=True, eps=eps)
    unit = vnorm / norms.clamp_min(eps)
    fb = torch.zeros_like(vnorm)
    fb[..., 0] = 1.0
    return torch.where(norms <= eps, fb, unit)


class GNMHeadTorch(nn.Module):
    """Differentiable GNM head using the same model as the GLR/GMR initialization."""

    def __init__(self, head: GNM):
        super().__init__()
        self.parents = head.joint_parent_indices.tolist()
        self.num_joints = len(self.parents)
        self.num_vertices = head.num_vertices
        for name, array in (
            ("template", head.template_vertex_positions),
            ("id_basis", head.vertex_identity_basis),
            ("expr_basis", head.expression_basis),
            ("joint_template", head.template_joint_positions),
            ("joint_id_basis", head.joint_identity_basis),
            ("skinning_weights", head.skinning_weights),
            ("pose_correctives", head.pose_correctives_regressor),
        ):
            self.register_buffer(name, torch.as_tensor(array, dtype=torch.float32, device="cuda"))
        self.register_buffer("eye3", torch.eye(3, dtype=torch.float32, device="cuda"))
        self.register_buffer("eye4_bot", torch.tensor([0.0, 0.0, 0.0, 1.0], device="cuda"))

    def forward(
        self,
        identity: torch.Tensor,
        expression: torch.Tensor,
        rotations: torch.Tensor,
        translation: torch.Tensor,
    ) -> tuple[torch.Tensor, torch.Tensor, torch.Tensor]:
        """Batched forward pass.

        Args:
          identity: (B, I) or (1, I)
          expression: (B, E)
          rotations: (B, J, 3) axis-angle
          translation: (B, 3)
        Returns:
          (vertices (B, V, 3), joint_transforms (B, J, 4, 4), just_expression_vertices (B, V, 3))
        """
        B = expression.shape[0]
        if identity.shape[0] == 1 and B > 1:
            id_verts = self.template + torch.einsum("i,ivc->vc", identity[0], self.id_basis)
            just_expr = id_verts.unsqueeze(0) + torch.einsum("be,evc->bvc", expression, self.expr_basis)
            bind_j0 = self.joint_template + torch.einsum("i,ijc->jc", identity[0], self.joint_id_basis)
            bind_joints = bind_j0.unsqueeze(0).expand(B, -1, -1)
        else:
            id_verts = self.template + torch.einsum("bi,ivc->bvc", identity, self.id_basis)
            just_expr = id_verts + torch.einsum("be,evc->bvc", expression, self.expr_basis)
            bind_joints = self.joint_template + torch.einsum("bi,ijc->bjc", identity, self.joint_id_basis)

        Rm = axis_angle_to_rotmat_torch(rotations)  # (B, J, 3, 3)

        v_posed = just_expr
        if self.pose_correctives is not None:
            feats = (Rm - self.eye3).reshape(B, -1)  # (B, J*9)
            v_posed = just_expr + (feats @ self.pose_correctives).reshape(B, self.num_vertices, 3)

        # Forward kinematics (J=4: neck -> head -> left_eye, right_eye)
        world_t: list[torch.Tensor] = []
        bot = self.eye4_bot.view(1, 1, 4).expand(B, 1, 4)
        for j in range(self.num_joints):
            p = self.parents[j]
            if p < 0:
                tj = bind_joints[:, j] + translation
            else:
                tj = bind_joints[:, j] - bind_joints[:, p]
            top = torch.cat([Rm[:, j], tj.unsqueeze(-1)], dim=-1)
            Tj = torch.cat([top, bot], dim=-2)
            world_t.append(Tj if p < 0 else world_t[p] @ Tj)
        joint_transforms = torch.stack(world_t, dim=1)  # (B, J, 4, 4)

        Rw = joint_transforms[..., :3, :3]  # (B, J, 3, 3)
        tw = joint_transforms[..., :3, 3]   # (B, J, 3)
        tb = tw - torch.einsum("bjmn,bjn->bjm", Rw, bind_joints)

        # Skinning: blend per-joint transforms (much faster via einsum on matmul)
        Rv = torch.einsum("jv,bjmn->bvmn", self.skinning_weights, Rw)
        tv = torch.einsum("jv,bjm->bvm", self.skinning_weights, tb)
        vertices = torch.einsum("bvmn,bvn->bvm", Rv, v_posed) + tv

        return vertices, joint_transforms, just_expr

def _compute_outward_hull_triangles(group_verts: np.ndarray, group_idx: np.ndarray) -> np.ndarray:
    hull = spatial.ConvexHull(group_verts)
    simplices = np.asarray(hull.simplices, dtype=np.int32).copy()
    centroid = np.mean(group_verts[np.unique(simplices)], axis=0)
    v0 = group_verts[simplices[:, 0]]
    v1 = group_verts[simplices[:, 1]]
    v2 = group_verts[simplices[:, 2]]
    fn = np.cross(v1 - v0, v2 - v0)
    inward = np.sum(fn * (v0 - centroid), axis=-1) < 0.0
    simplices[inward, 1], simplices[inward, 2] = simplices[inward, 2].copy(), simplices[inward, 1].copy()
    return group_idx[simplices]


def _furthest_point_sample(points: np.ndarray, count: int) -> np.ndarray:
    n = points.shape[0]
    if count >= n:
        return np.arange(n, dtype=np.int32)
    if count <= 1:
        return np.array([0], dtype=np.int32)
    dists = spatial.distance.cdist(points, points, metric="euclidean")
    i0, i1 = divmod(int(np.argmax(dists)), n)
    sel = [int(i0), int(i1)]
    min_d = np.minimum(dists[:, i0], dists[:, i1])
    while len(sel) < count:
        nxt = int(np.argmax(min_d))
        sel.append(nxt)
        min_d = np.minimum(min_d, dists[:, nxt])
    return np.asarray(sel, dtype=np.int32)


class FaceLossTorch:
    """PyTorch implementation of Google GNM v4 `build_face_loss`."""

    def __init__(self, head: GNM):
        dev = torch.device("cuda")
        self.device = dev

        # Identity prior weights (teeth-dominant components get 100.0)
        id_w = np.ones(head.identity_dim, dtype=np.float32)
        matched = set()
        for i, name in enumerate(head.identity_names):
            if "teeth" in name.lower():
                id_w[i] = 100.0
                matched.add(i)
        if "teeth" in head.vertex_group_names:
            t_mask = head.vertex_group_mask("teeth")
            tot_disp = np.linalg.norm(head.vertex_identity_basis, axis=(1, 2))
            grp_disp = np.linalg.norm(head.vertex_identity_basis[:, t_mask, :], axis=(1, 2))
            for i in range(head.identity_dim):
                if i not in matched and tot_disp[i] > 1e-6 and grp_disp[i] / tot_disp[i] > 0.5:
                    id_w[i] = 100.0
        self.id_comp_weights = torch.from_numpy(id_w).to(dev)

        # Head/neck pose prior joint index
        if "head" in head.joint_names:
            self.pose_prior_idx = head.joint_names.index("head")
        elif "neck" in head.joint_names:
            self.pose_prior_idx = head.joint_names.index("neck")
        else:
            self.pose_prior_idx = None

        # Temporal rotation joint weights
        jw = []
        for jn in head.joint_names:
            ln = jn.lower()
            jw.append(0.1 if "eye" in ln else (1.0 if "jaw" in ln else 10.0))
        self.temporal_joint_weights = torch.tensor(jw, dtype=torch.float32, device=dev)


        # Sticky lips precomputation (compact vertex subset for incident triangles)
        upper_g = DEFAULT_UPPER_LIP_GRID.astype(np.int64)
        lower_g = DEFAULT_LOWER_LIP_GRID.astype(np.int64)
        lip_verts = np.union1d(upper_g.ravel(), lower_g.ravel())
        inc_mask = np.any(np.isin(head.triangles, lip_verts), axis=-1)
        inc_tris = head.triangles[inc_mask].astype(np.int64)
        sub_verts, inv = np.unique(inc_tris.ravel(), return_inverse=True)
        local_tris = inv.reshape(inc_tris.shape)
        self.sl_sub_verts = torch.from_numpy(sub_verts).to(dev)
        self.sl_local_tris = torch.from_numpy(local_tris).to(dev)
        # Map upper/lower grid vertex IDs into sub_verts local indices
        self.sl_upper_local = torch.from_numpy(np.searchsorted(sub_verts, upper_g)).to(dev)
        self.sl_lower_local = torch.from_numpy(np.searchsorted(sub_verts, lower_g)).to(dev)
        self.sl_gap = 0.0015

        # Eyeball collision precomputation
        self.eyeball_data = []
        for kind, grp_name, offset in (
            ("contact", "eyelid_shrinkwrap", -0.0002),
            ("intersection", "eyelid_keepabove", 0.001),
        ):
            all_chk = head.vertex_group_indices(grp_name)
            for side in ("left", "right"):
                side_idx = head.vertex_group_indices(side)
                chk = np.intersect1d(side_idx, all_chk).astype(np.int64)
                self.eyeball_data.append(
                    {
                        "kind": kind,
                        "offset": offset,
                        "sclera": torch.tensor(_SCLERA_SIDE_INDICES[side], dtype=torch.long, device=dev),
                        "apex": _CORNEAL_APEX_INDEX[side],
                        "limbus": _LIMBUS_POINT_INDEX[side],
                        "check": torch.from_numpy(chk).to(dev),
                    }
                )

        # Convex hull intersection precomputation
        avail = set(head.vertex_group_names) | set(head.mesh_component_names)
        mouth_groups = ("upper_lip_region", "lower_lip_region", "left_cheek_region", "right_cheek_region")
        self.hull_tests = []
        for cands, tname in (
            (("lower_teeth_and_gums", "lower_teeth"), "lower_teeth_intersection"),
            (("upper_teeth_and_gums", "upper_teeth"), "upper_teeth_intersection"),
        ):
            grp = next((g for g in cands if g in avail), None)
            if grp is not None:
                self.hull_tests.append(self._build_hull_test(head, grp, mouth_groups, 192, 1e8, tname))

        tongue_groups = [g for g in ("tongue_tip", "tongue_middle", "tongue_back") if g in avail]
        if not tongue_groups and "tongue" in avail:
            tongue_groups = ["tongue"]
        for grp in tongue_groups:
            self.hull_tests.append(self._build_hull_test(head, grp, mouth_groups, 400, 1e5, f"{grp}_intersection"))

    def _build_hull_test(self, head: GNM, hull_grp: str, query_grps, q_count: int, weight: float, name: str):
        tmpl = head.template_vertex_positions
        h_idx = head.vertex_group_indices(hull_grp)
        h_tris = _compute_outward_hull_triangles(tmpl[h_idx], h_idx)
        h_uniq = np.unique(h_tris)
        q_idx = head.vertex_group_indices(*query_grps)
        if len(q_idx) > q_count:
            q_idx = q_idx[_furthest_point_sample(tmpl[q_idx], q_count)]
        dev = self.device
        return {
            "name": name,
            "weight": weight,
            "padding": 0.002,
            "hull_tris": torch.from_numpy(h_tris.astype(np.int64)).to(dev),
            "hull_verts": torch.from_numpy(h_uniq.astype(np.int64)).to(dev),
            "query_idx": torch.from_numpy(q_idx.astype(np.int64)).to(dev),
        }

    def sticky_lips(self, vertices: torch.Tensor) -> torch.Tensor:
        """Exact port of sticky_lips_loss (..., V, 3)."""
        sub_v = vertices[..., self.sl_sub_verts, :]  # (..., Vs, 3)
        sub_vd = sub_v.detach()
        bshape = sub_v.shape[:-2]

        Hu, Wu = self.sl_upper_local.shape
        Hl, Wl = self.sl_lower_local.shape

        up_d = sub_vd[..., self.sl_upper_local, :].reshape(*bshape, -1, 3)
        lo_d = sub_vd[..., self.sl_lower_local, :].reshape(*bshape, -1, 3)
        dists_sq = torch.sum((up_d.unsqueeze(-2) - lo_d.unsqueeze(-3)) ** 2, dim=-1)
        grid = dists_sq.reshape(*bshape, Hu, Wu, Hl, Wl)

        min_lo = grid.amin(dim=(-2, -1))  # (..., Hu, Wu)
        min_up = grid.amin(dim=(-4, -3))  # (..., Hl, Wl)
        c_up_idx = min_lo.argmin(dim=-2)  # (..., Wu)
        c_lo_idx = min_up.argmin(dim=-2)  # (..., Wl)

        idx_u_exp = c_up_idx.reshape(*bshape, 1, Wu, 1, 1).expand(*bshape, 1, Wu, Hl, Wl)
        d_up_peak = torch.gather(grid, -4, idx_u_exp).squeeze(-4).reshape(*bshape, Wu, -1)
        c_lo_pt = d_up_peak.argmin(dim=-1)  # (..., Wu)

        idx_l_exp = c_lo_idx.reshape(*bshape, 1, 1, 1, Wl).expand(*bshape, Hu, Wu, 1, Wl)
        d_lo_peak = torch.gather(grid, -2, idx_l_exp).squeeze(-2).movedim(-1, -3).reshape(*bshape, Wl, -1)
        c_up_pt = d_lo_peak.argmin(dim=-1)  # (..., Wl)

        normals = compute_vertex_normals_subset(sub_v, self.sl_local_tris, self.sl_sub_verts.shape[0])
        up_p = sub_v[..., self.sl_upper_local, :]
        lo_p = sub_v[..., self.sl_lower_local, :]
        up_n = normals[..., self.sl_upper_local, :]
        lo_n = normals[..., self.sl_lower_local, :]

        up_pf = up_p.reshape(*bshape, -1, 3)
        lo_pf = lo_p.reshape(*bshape, -1, 3)
        up_nf = up_n.reshape(*bshape, -1, 3)
        lo_nf = lo_n.reshape(*bshape, -1, 3)

        u_peak = torch.gather(up_p, -3, c_up_idx.unsqueeze(-2).unsqueeze(-1).expand(*bshape, 1, Wu, 3)).squeeze(-3)
        l_close_p = torch.gather(lo_pf, -2, c_lo_pt.unsqueeze(-1).expand(*bshape, Wu, 3))
        l_close_n = torch.gather(lo_nf, -2, c_lo_pt.unsqueeze(-1).expand(*bshape, Wu, 3))

        l_peak = torch.gather(lo_p, -3, c_lo_idx.unsqueeze(-2).unsqueeze(-1).expand(*bshape, 1, Wl, 3)).squeeze(-3)
        u_close_p = torch.gather(up_pf, -2, c_up_pt.unsqueeze(-1).expand(*bshape, Wl, 3))
        u_close_n = torch.gather(up_nf, -2, c_up_pt.unsqueeze(-1).expand(*bshape, Wl, 3))

        du = ((u_peak - l_close_p) * l_close_n).sum(dim=-1)
        dl = ((l_peak - u_close_p) * u_close_n).sum(dim=-1)

        def _ramp(x):
            rel = (x / self.sl_gap).clamp(0.0, 1.0)
            return 0.5 * (1.0 - torch.cos(math.pi * rel))

        pen = 2.0 * torch.stack([_ramp(du), _ramp(dl)], dim=-1)
        return pen.mean()

    def eyeball_losses(self, vertices: torch.Tensor) -> tuple[torch.Tensor, torch.Tensor]:
        contact_errs = []
        inter_errs = []
        for d in self.eyeball_data:
            sclera = vertices[..., d["sclera"], :]
            limbus = vertices[..., d["limbus"], :]
            apex = vertices[..., d["apex"], :]
            center = sclera.mean(dim=-2)
            radius = safe_norm_torch(sclera[..., 0, :] - sclera[..., 1, :], dim=-1) / 2.0
            cvec = apex - center
            bulge = safe_norm_torch(cvec, dim=-1) - radius
            opt_axis = safe_normalize_torch(cvec, dim=-1)
            lim_axis = safe_normalize_torch(limbus - center, dim=-1)
            lim_ang, lim_cos = safe_angle_between_torch(opt_axis, lim_axis)

            chk_pts = vertices[..., d["check"], :]
            chk_vec = chk_pts - center.unsqueeze(-2)
            chk_dist = safe_norm_torch(chk_vec, dim=-1)
            chk_dir = safe_normalize_torch(chk_vec, dim=-1)
            chk_ang, chk_cos = safe_angle_between_torch(chk_dir, opt_axis.unsqueeze(-2))

            safe_lim = torch.where(lim_ang <= 0.0, torch.ones_like(lim_ang), lim_ang)
            b_cos = torch.cos(chk_ang / safe_lim.unsqueeze(-1) * math.pi)
            b_off = torch.where(
                lim_ang.unsqueeze(-1) <= 0.0,
                torch.zeros_like(b_cos),
                0.5 * (1.0 + b_cos) * bulge.unsqueeze(-1),
            )
            surf = radius.unsqueeze(-1).expand_as(chk_cos)
            surf = torch.where(lim_cos.unsqueeze(-1) < chk_cos, surf + b_off, surf)
            err = d["offset"] + surf - chk_dist
            if d["kind"] == "intersection":
                err = err.clamp_min(0.0)
                inter_errs.append(err * err)
            else:
                contact_errs.append(err * err)
        return torch.cat(contact_errs, dim=-1).mean(), torch.cat(inter_errs, dim=-1).mean()

    def convex_hull_loss(self, vertices: torch.Tensor, test: dict) -> torch.Tensor:
        pv = vertices[..., test["hull_tris"], :]  # (B, T, 3, 3)
        hp = vertices[..., test["hull_verts"], :]  # (B, U, 3)
        qp = vertices[..., test["query_idx"], :]   # (B, Q, 3)

        v0 = pv[..., 0, :]
        e1 = pv[..., 1, :] - v0
        e2 = pv[..., 2, :] - v0
        min_sq = _FP32_EPS ** 2
        ue1 = safe_normalize_torch(e1, dim=-1)
        ue2 = safe_normalize_torch(e2, dim=-1)
        rn = torch.linalg.cross(ue1, ue2, dim=-1)
        degen = ((e1 * e1).sum(-1) <= min_sq) | ((e2 * e2).sum(-1) <= min_sq) | ((rn * rn).sum(-1) <= min_sq)
        normals = safe_normalize_torch(rn, dim=-1)

        centroid = hp.mean(dim=-2, keepdim=True)
        out_dots = (normals * (v0 - centroid)).sum(dim=-1)
        sign = torch.where(out_dots < 0.0, -1.0, 1.0)
        normals = normals * sign.unsqueeze(-1)

        support = torch.einsum("bti,bui->btu", normals, hp).amax(dim=-1)  # (B, T)
        dists = torch.einsum("bti,bqi->bqt", normals, qp) - support.unsqueeze(-2)
        dists = torch.where(degen.unsqueeze(-2), torch.full_like(dists, -1e9), dists)
        all_degen = degen.all(dim=-1, keepdim=True)
        signed = torch.where(all_degen, torch.zeros_like(dists[..., 0]), dists.amax(dim=-1))
        pen = (signed - test["padding"]).clamp_max(0.0)
        return (pen * pen).mean()

    def evaluate_terms(
        self,
        *,
        identity: torch.Tensor,
        expression: torch.Tensor,
        rotations: torch.Tensor,
        translation: torch.Tensor,
        vertices: torch.Tensor,
        joint_transforms: torch.Tensor,
        just_expr_verts: torch.Tensor,
        landmarks_2d_pred: torch.Tensor,
        landmarks_2d_target: torch.Tensor,
        landmarks_weights: torch.Tensor,
        expr_prior_w: float,
        id_prior_w: float,
        timing: tuple[torch.Tensor, torch.Tensor] | None,
    ) -> dict[str, torch.Tensor]:
        """Returns weighted loss terms dictionary matching `build_face_loss`."""
        terms: dict[str, torch.Tensor] = {}

        # Landmark reprojection (normalize_weights=False, L2Robustifier, weight=2.0)
        valid = landmarks_weights > 0.0
        safe_tgt = torch.where(valid.unsqueeze(-1), landmarks_2d_target, landmarks_2d_pred.detach())
        diff = landmarks_2d_pred - safe_tgt
        coord_loss = landmarks_weights.unsqueeze(-1) * (diff * diff)
        v_cnt = valid.to(coord_loss.dtype).sum()
        lm_loss = coord_loss.sum() / (2.0 * v_cnt).clamp_min(1e-12)
        terms["landmark_reprojection"] = 2.0 * lm_loss

        # Priors
        terms["identity_prior"] = id_prior_w * (identity * identity * self.id_comp_weights).mean()
        terms["expression_prior"] = expr_prior_w * (expression * expression).mean()
        if self.pose_prior_idx is not None:
            pr = rotations[..., self.pose_prior_idx, :]
            terms["pose_prior"] = 1e-1 * (pr * pr).mean()

        # Temporal terms
        if timing is not None:
            terms.update(temporal_losses(
                joint_transforms, translation, just_expr_verts, self.temporal_joint_weights, *timing
            ))

        # Anatomical terms
        terms["sticky_lips"] = 1e-3 * self.sticky_lips(vertices)
        ec, ei = self.eyeball_losses(vertices)
        terms["eyeball_contact"] = 1e5 * ec
        terms["eyeball_intersection"] = 1e5 * ei
        for test in self.hull_tests:
            terms[test["name"]] = test["weight"] * self.convex_hull_loss(vertices, test)
        return terms


def temporal_losses(transforms, translation, vertices, joint_weights, dt, adjacent):
    """Constrain velocities within adjacent pairs and accelerations within triples."""
    rotation = torch.diff(transforms[..., :3, :3], dim=0) / dt[:, None, None, None]
    pose = rotation.square().mean(dim=(-2, -1)) * joint_weights
    motion = torch.diff(translation, dim=0) / dt[:, None]
    velocity = torch.diff(vertices, dim=0) / dt[:, None, None]
    terms = {
        "pose_temporal": (pose * adjacent[:, None]).mean(),
        "translation_temporal": 1e4 * (motion.square() * adjacent[:, None]).mean(),
        "temporal_vertex_velocity": 5e4 * (velocity.square() * adjacent[:, None, None]).mean(),
    }
    if len(dt) > 1:
        triples = adjacent[:-1] & adjacent[1:]
        midpoint_dt = 0.5 * (dt[:-1] + dt[1:])
        acceleration = torch.diff(velocity, dim=0) / midpoint_dt[:, None, None]
        terms["temporal_vertex_acceleration"] = 5e4 * (
            acceleration.square() * triples[:, None, None]
        ).mean()
    return terms


# --------------------------------------------------------------------------
# Warmup-cosine learning rate schedule matching google-gnm presets
# --------------------------------------------------------------------------

def warmup_cosine_lr(step: int, num_steps: int) -> float:
    if num_steps <= 1:
        return 1e-3
    warmup = max(1, round(num_steps * 0.05))
    if step < warmup:
        return 1e-3 + (3e-2 - 1e-3) * (step / warmup)
    decay_steps = max(1, num_steps - warmup)
    prog = min(1.0, (step - warmup) / decay_steps)
    return 6e-4 + 0.5 * (3e-2 - 6e-4) * (1.0 + math.cos(math.pi * prog))


def project_pinhole(pts_3d: torch.Tensor, focal: torch.Tensor, principal: torch.Tensor) -> torch.Tensor:
    norm_x = safe_div_torch(pts_3d[..., 0], pts_3d[..., 2])
    norm_y = safe_div_torch(pts_3d[..., 1], pts_3d[..., 2])
    px = focal[0] * norm_x + principal[0]
    py = focal[1] * norm_y + principal[1]
    return torch.stack([px, py], dim=-1)
