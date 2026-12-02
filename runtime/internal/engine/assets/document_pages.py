"""CPU document page inference using resources selected by the Runtime host."""

from __future__ import annotations

import ast
import io
import math
from pathlib import Path

import numpy as np
from PIL import Image, ImageOps

# DocStructBench class IDs and the corresponding public document roles.
_ROLES = (
    "TITLE", "TEXT", "ABANDON", "FIGURE", "FIGURE_CAPTION",
    "TABLE", "TABLE_CAPTION", "TABLE_FOOTNOTE", "ISOLATED_FORMULA", "FORMULA_CAPTION",
)
_MODEL_NAMES = (
    "title", "plain text", "abandon", "figure", "figure_caption",
    "table", "table_caption", "table_footnote", "isolate_formula", "formula_caption",
)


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


# @nimi-authority: rule.nimi.runtime.ai-provider.document-layout
class DocumentLayoutModel:
    def __init__(self, model_path: Path):
        import onnxruntime

        self.session = onnxruntime.InferenceSession(
            str(model_path), providers=["CPUExecutionProvider"],
        )
        metadata = self.session.get_modelmeta().custom_metadata_map
        names = ast.literal_eval(metadata["names"])
        if names != dict(enumerate(_MODEL_NAMES)) or int(metadata["stride"]) != 32:
            raise ValueError("The selected layout model has an unsupported class map or stride")
        inputs = self.session.get_inputs()
        if len(inputs) != 1 or inputs[0].name != "images" or inputs[0].type != "tensor(float)":
            raise ValueError("The selected layout model has an unsupported input")

    def analyze(self, artifact_id: str, data: bytes):
        page = _page(data)
        width, height = page.size
        # Retain the document engine's native page-height resolution and stride.
        side = max(32, height // 32 * 32)
        scale = side / max(width, height)
        scaled_w, scaled_h = max(1, round(width * scale)), max(1, round(height * scale))
        pad_x, pad_y = (-scaled_w) % 32, (-scaled_h) % 32
        left, top = pad_x // 2, pad_y // 2
        canvas = Image.new("RGB", (scaled_w + pad_x, scaled_h + pad_y), (114, 114, 114))
        canvas.paste(page.resize((scaled_w, scaled_h), Image.Resampling.BILINEAR), (left, top))
        pixels = np.asarray(canvas, dtype=np.float32)[:, :, ::-1].transpose(2, 0, 1)
        outputs = self.session.run(None, {"images": np.ascontiguousarray(pixels[None] / 255)})
        if len(outputs) != 1 or outputs[0].ndim != 3 or outputs[0].shape[0] != 1 or outputs[0].shape[2] != 6:
            raise ValueError("The selected layout model returned an unsupported tensor")
        regions = []
        for x1, y1, x2, y2, score, index in outputs[0][0]:
            if not np.isfinite(score) or not 0 <= score <= 1:
                raise ValueError("Invalid document region confidence")
            if score <= 0.25:
                continue
            if not float(index).is_integer() or not 0 <= index < len(_ROLES):
                raise ValueError("Unknown document region class")
            box = _box(x1-left, y1-top, x2-left, y2-top, scaled_w, scaled_h)
            regions.append({"role": "DOCUMENT_REGION_ROLE_" + _ROLES[int(index)],
                            "box": box, "confidence": float(score)})
        regions.sort(key=lambda item: -item["confidence"])
        return {"imageArtifactId": artifact_id, "width": width, "height": height, "regions": regions}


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
    words = []
    with PyTessBaseAPI(path=str(trained_data), lang="+".join(languages)) as api:
        api.SetImage(page)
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
                                "box": _box(*bounds, page.width, page.height)}
                        quad = _word_quad(binary, bounds, it.Baseline(RIL.TEXTLINE))
                        if quad:
                            word["quad"] = quad
                        words.append(word)
                if not it.Next(RIL.WORD):
                    break
    return {"imageArtifactId": artifact_id, "width": page.width, "height": page.height, "words": words}


def probe_environment():
    import importlib.metadata
    import json
    import onnxruntime
    import platform
    import struct
    import sys
    import sysconfig

    if "CPUExecutionProvider" not in onnxruntime.get_available_providers():
        raise ValueError("Document analysis requires CPU execution")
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
    if task == "document.layout":
        result = DocumentLayoutModel(Path(model)).analyze(artifact, image)
    elif task == "document.ocr":
        result = recognize_page(artifact, image, languages, Path(model).parent)
    else:
        raise ValueError("Unsupported document job")
    sys.stdout.buffer.write(json.dumps(result, ensure_ascii=False, allow_nan=False).encode("utf-8"))
