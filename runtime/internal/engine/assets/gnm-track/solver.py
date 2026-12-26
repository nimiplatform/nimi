"""CUDA fitting for one video, with a shared identity and per-run temporal losses.

Derived from alisson-anjos/ComfyUI-MFM gnm_face_torch.py at
342f8514b977938a80e21ffb2bbe223c2c9d0759 (Apache-2.0, MFM-LICENSE).
Uses the full Google GNM video schedule, CUDA graph replay, the captured
camera and source PTS. Temporal constraints never span missing observations.
"""

import numpy as np
import torch

from face_torch import FaceLossTorch, GNMHeadTorch, project_pinhole, warmup_cosine_lr

STEPS = 2000
KEYFRAMES = 100
CHUNK_SIZE = 65


def _cuda(array):
    if not array.flags.writeable:
        array = array.copy()
    return torch.as_tensor(array, device="cuda")


def runs(valid):
    """Half-open intervals of contiguous observations."""
    return np.flatnonzero(np.diff(np.r_[False, valid, False])).reshape(-1, 2)


def _chunks(good):
    # Pack short runs together. Keep source indices to break temporal
    # constraints at gaps, even when both sides fit in the same chunk.
    for start in range(0, len(good), CHUNK_SIZE - 1):
        stop = min(len(good), start + CHUNK_SIZE)
        # Slide the final chunk backwards to keep its shape. Freeze all
        # leading rows that were already optimized in the previous chunk.
        begin = max(0, stop - CHUNK_SIZE)
        freeze = 0 if start == 0 else start + 1 - begin
        yield good[begin:stop], freeze
        if stop == len(good):
            break


def _relative_intervals(pts, valid):
    # Keep the CFR loss scale. A gap or a longer final hold must not
    # rescale velocities and accelerations in the observed parts.
    adjacent = valid[:-1] & valid[1:]
    observed = np.diff(pts)[adjacent]
    intervals = np.ones(adjacent.shape, dtype=np.float32)
    if observed.size:
        intervals[adjacent] = observed / observed.mean()
    return intervals, adjacent


def solve(model, observations, parameters, valid, indices, pts):
    head = GNMHeadTorch(model)
    losses = FaceLossTorch(model)
    points = _cuda(np.asarray(observations.points)[0, :, 0])
    weights = np.where(observations.landmark_mask, observations.weights, 0.0)[0, :, 0]
    if not (weights[valid] > 0.0).any(axis=1).all():
        raise ValueError("Tracked frame has no usable landmarks")
    weights = _cuda(weights)
    landmark_indices = _cuda(np.asarray(indices, dtype=np.int64))
    principal = _cuda(np.asarray(parameters.camera.principal_point.value).ravel())
    focal = _cuda(np.asarray(parameters.camera.focal_length.value).ravel())
    gnm = parameters.gnm
    identity = _cuda(np.asarray(gnm.identity.value).reshape(1, -1))
    raw = [
        _cuda(np.asarray(gnm.expression.value).reshape(len(pts), -1)),
        _cuda(np.asarray(gnm.rotations.value).reshape(len(pts), 4, 3)),
        _cuda(np.asarray(gnm.translation.value).reshape(len(pts), 3)),
    ]
    intervals, adjacent = _relative_intervals(pts, valid)
    rates = _cuda(np.array([warmup_cosine_lr(i, STEPS) for i in range(STEPS)], dtype=np.float32))

    def fit(frames, freeze, calibrate):
        rows = _cuda(frames)
        timing = None
        if not calibrate:
            pairs = frames[:-1]
            if adjacent[pairs].any():
                timing = (_cuda(intervals[pairs]), _cuda(adjacent[pairs]))
        target, confidence = points[rows], weights[rows]
        local = [values[rows].requires_grad_(True) for values in raw]
        train = list(local)
        if calibrate:
            train += [identity.requires_grad_(True), focal.requires_grad_(True)]
        rate = rates[0].clone()
        optimizer = torch.optim.Adam(train, lr=rate, betas=(0.95, 0.99), fused=True, capturable=True)

        def update():
            optimizer.zero_grad(set_to_none=True)
            vertices, transforms, local_vertices = head(identity, *local)
            projected = project_pinhole(vertices[:, landmark_indices], focal, principal)
            terms = losses.evaluate_terms(
                identity=identity, expression=local[0], rotations=local[1], translation=local[2],
                vertices=vertices, joint_transforms=transforms, just_expr_verts=local_vertices,
                landmarks_2d_pred=projected, landmarks_2d_target=target, landmarks_weights=confidence,
                expr_prior_w=1.0 if calibrate else 0.05, id_prior_w=0.001,
                timing=timing,
            )
            sum(terms.values()).backward()
            if freeze:
                for param in local:
                    param.grad[:freeze].zero_()
            optimizer.step()

        # Initialization of Adam state and CUDA kernels counts towards the schedule.
        warmup = 3
        for i in range(warmup):
            rate.copy_(rates[i])
            update()
        graph = torch.cuda.CUDAGraph()
        with torch.cuda.graph(graph, stream=torch.cuda.current_stream()):
            update()
        for i in range(warmup, STEPS):
            rate.copy_(rates[i])
            graph.replay()
        with torch.no_grad():
            for values, param in zip(raw, local, strict=True):
                values[rows] = param
            for param in train:
                param.requires_grad_(False)

    good = np.flatnonzero(valid)
    keys = good[np.linspace(0, len(good) - 1, min(KEYFRAMES, len(good)), dtype=int)]
    fit(keys, 0, True)
    for frames, freeze in _chunks(good):
        fit(frames, freeze, False)
    expression, rotations = (values.cpu().numpy() for values in raw[:2])
    if not np.isfinite(expression[valid]).all() or not np.isfinite(rotations[valid]).all():
        raise ArithmeticError("Non-finite tracked expression or pose")
    return expression, rotations
