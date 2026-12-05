"""CPU document OCR inference using resources selected by the Runtime host."""

from __future__ import annotations

import io
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

MAX_OCR_DIMENSION = 4096


def _page(data: bytes) -> Image.Image:
    with Image.open(io.BytesIO(data)) as source:
        if source.width * source.height > 64 * 1024 * 1024 or getattr(source, "n_frames", 1) != 1:
            raise ValueError("A single static page within the image limit is required")
        return ImageOps.exif_transpose(source).convert("RGB")


def _box(left, top, right, bottom, width, height):
    coordinates = (left / width, top / height, right / width, bottom / height)
    if not all(math.isfinite(x) for x in coordinates):
        raise ValueError("Document engine returned a non-finite coordinate")
    x1, y1, x2, y2 = [max(0.0, min(float(x), 1.0)) for x in coordinates]
    if x1 >= x2 or y1 >= y2:
        raise ValueError("Document engine returned an empty region")
    return {"x1": x1, "y1": y1, "x2": x2, "y2": y2}


def _word_quad(binary, bounds, baseline):
    if not baseline:
        return None
    (x0, y0), (x1, y1) = baseline
    length = math.hypot(x1 - x0, y1 - y0)
    if not length:
        return None
    # Find the extent of the glyph pixels along the actual recognized baseline.
    # Rotating the axis-aligned word box itself would add whitespace on both ends.
    ux, uy = (x1 - x0) / length, (y1 - y0) / length
    left, top, right, bottom = bounds
    ys, xs = np.nonzero(binary[top:bottom, left:right] == 0)
    if not len(xs):
        return None
    xs = xs + left + 0.5
    ys = ys + top + 0.5
    along, across = xs * ux + ys * uy, -xs * uy + ys * ux
    pad = (abs(ux) + abs(uy)) / 2
    a, b = along.min() - pad, along.max() + pad
    c, d = across.min() - pad, across.max() + pad
    height, width = binary.shape
    points = {}
    for key, u, v in (("topLeft", a, c), ("topRight", b, c),
                      ("bottomRight", b, d), ("bottomLeft", a, d)):
        x, y = float(u * ux - v * uy) / width, float(u * uy + v * ux) / height
        if not (-1e-8 <= x <= 1 + 1e-8 and -1e-8 <= y <= 1 + 1e-8):
            return None
        points[key] = {"x": max(0., min(1., x)), "y": max(0., min(1., y))}
    return points


# @nimi-authority: rule.nimi.runtime.ai-provider.document-ocr
def recognize_page(artifact_id: str, data: bytes, languages: list[str], trained_data: Path):
    from tesserocr import PyTessBaseAPI, RIL

    page = _page(data)
    orig_w, orig_h = page.size
    work = page
    if max(orig_w, orig_h) > MAX_OCR_DIMENSION:
        scale = MAX_OCR_DIMENSION / max(orig_w, orig_h)
        work_w = max(1, round(orig_w * scale))
        work_h = max(1, round(orig_h * scale))
        work = page.resize((work_w, work_h), Image.Resampling.LANCZOS)
    work_w, work_h = work.size
    words = []
    with PyTessBaseAPI(path=str(trained_data), lang="+".join(languages)) as api:
        api.SetImage(work)
        api.Recognize()
        it = api.GetIterator()
        if it:
            binary = np.asarray(api.GetThresholdedImage().convert("L"))
            block, line = -1, -1
            while True:
                if it.IsAtBeginningOf(RIL.BLOCK):
                    block, line = block + 1, -1
                if it.IsAtBeginningOf(RIL.TEXTLINE):
                    line += 1
                if not it.Empty(RIL.WORD):
                    text = it.GetUTF8Text(RIL.WORD)
                    if text and text.strip():
                        bounds = it.BoundingBox(RIL.WORD)
                        word = {"text": text, "blockIndex": block, "lineIndex": line,
                                "confidence": it.Confidence(RIL.WORD) / 100,
                                "box": _box(*bounds, work_w, work_h)}
                        quad = _word_quad(binary, bounds, it.Baseline(RIL.TEXTLINE))
                        if quad:
                            word["quad"] = quad
                        words.append(word)
                if not it.Next(RIL.WORD):
                    break
    return {"imageArtifactId": artifact_id, "width": orig_w, "height": orig_h, "words": words}


def probe_environment():
    import importlib.metadata
    import json
    import platform
    import struct
    import sys
    import sysconfig
    from tesserocr import PyTessBaseAPI, RIL, tesseract_version

    if not tesseract_version() or PyTessBaseAPI is None or RIL is None:
        raise ValueError("Document OCR requires a working tesserocr runtime")
    _ = Image.new("RGB", (1, 1))
    print(json.dumps({
        "python_version": platform.python_version(), "python_implementation": platform.python_implementation(),
        "python_cache_tag": sys.implementation.cache_tag, "python_soabi": sysconfig.get_config_var("SOABI") or "",
        "python_platform": sys.platform, "python_machine": platform.machine(), "python_pointer_bits": struct.calcsize("P") * 8,
        "torch_version": "", "cuda_abi": "", "device": "cpu", "device_name": "cpu",
        "allocation": float(np.ones(1, dtype=np.float32).sum()),
        "installed_distributions": sorted(f"{d.metadata['Name']}=={d.version}" for d in importlib.metadata.distributions() if d.metadata['Name']),
    }))


if __name__ == "__main__":
    import json
    import sys

    task, model, artifact, *languages = sys.argv[1:]
    image = sys.stdin.buffer.read(32 * 1024 * 1024 + 1)
    if len(image) > 32 * 1024 * 1024:
        raise ValueError("Page exceeds the image limit")
    if task == "document.ocr":
        result = recognize_page(artifact, image, languages, Path(model).parent)
    else:
        raise ValueError("Unsupported document job")
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8"))
