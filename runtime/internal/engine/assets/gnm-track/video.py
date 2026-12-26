"""Decode an MP4 on its edited video presentation timeline."""

from fractions import Fraction
from io import BytesIO
import struct

import av
import numpy as np


def _boxes(data, kind):
    """Walk one level of MP4 boxes without copying media payloads."""
    while data:
        size, name = struct.unpack_from(">I4s", data)
        header = 8
        if size == 1:
            size, = struct.unpack_from(">Q", data, 8)
            header = 16
        elif size == 0:
            size = len(data)
        if not header <= size <= len(data):
            raise ValueError("Invalid MP4 box size")
        if name == kind:
            yield data[header:size]
        data = data[size:]


def _header_value(header):
    # The movie timescale and track ID follow the two creation/modification
    # timestamps, which are 64 bits in version 1 and 32 bits in version 0.
    offset = (12, 20)[header[0]]
    return struct.unpack_from(">I", header, offset)[0]


def _edit_end(data, track_id):
    """End of the last visible edit in movie seconds, including any start offset."""
    movie = next(_boxes(data, b"moov"))
    for track in _boxes(movie, b"trak"):
        if _header_value(next(_boxes(track, b"tkhd"))) == track_id:
            break
    else:
        raise ValueError("Missing video track")
    edits = next(_boxes(track, b"edts"), None)
    if edits is None:
        return None
    entries = next(_boxes(edits, b"elst"))
    scale = _header_value(next(_boxes(movie, b"mvhd")))
    entry = struct.Struct((">IiI", ">QqI")[entries[0]])
    count, = struct.unpack_from(">I", entries, 4)
    if not scale or len(entries) != 8 + count * entry.size:
        raise ValueError("Invalid MP4 edit list")
    elapsed = end = 0
    for duration, media_time, rate in entry.iter_unpack(entries[8:]):
        elapsed += duration
        if media_time == -1:  # Empty edit
            continue
        if media_time < 0 or rate != 0x10000:
            raise ValueError("Unsupported MP4 edit")
        end = elapsed if duration else 0
    # Fragmented MP4 can declare an open-ended edit in its initial header.
    return Fraction(end, scale) if end else None


def _presentation_end(source, stream):
    # A B-frame packet's duration follows decoding order. The video edit
    # list can also outlast the media duration reported by the demuxer.
    try:
        end = _edit_end(memoryview(source.getvalue()), stream.id)
    except (IndexError, StopIteration, struct.error) as exc:
        raise ValueError("Invalid MP4 timeline") from exc
    if end is not None:
        return round(end / stream.time_base)
    if stream.start_time is None or not stream.duration:
        raise ValueError("Unknown video presentation interval")
    return stream.start_time + stream.duration


def _check_size(width, height):
    if (min(width, height) <= 0 or max(width, height) > 1920
            or width * height > 2_073_600 or max(width, height) > 4 * min(width, height)):
        raise ValueError("Unsupported video dimensions")


def _display_rgb(frame, width):
    # Pixel aspect is horizontal in the encoded image, before rotation or reflection.
    rgb = frame.to_ndarray(format="rgb24", width=width)
    matrix = frame.side_data.get("DISPLAYMATRIX")
    if matrix is None:
        return rgb
    # FFmpeg maps (x, y) to (a*x + c*y, b*x + d*y), plus the display
    # origin. The angle alone cannot distinguish reflections from rotations.
    a, b, u, c, d, v, _, _, w = struct.unpack("=9i", matrix)
    if a == d == 0:
        rgb = rgb.swapaxes(0, 1)
        a, b, c, d = c, d, a, b
    if b or c or u or v or abs(a) != 1 << 16 or abs(d) != 1 << 16 or w != 1 << 30:
        raise ValueError("Unsupported video display matrix")
    if a < 0:
        rgb = np.fliplr(rgb)
    if d < 0:
        rgb = np.flipud(rgb)
    return rgb


def decode(source: BytesIO):
    frames, pts = [], []
    with av.open(source, "r", format="mp4") as container:
        if len(container.streams.video) != 1:
            raise ValueError("Expected one video stream")
        stream = container.streams.video[0]
        codec = stream.codec_context
        if codec.name != "h264" or stream.frames > 300:
            raise ValueError("Expected at most 300 H.264 frames")
        _check_size(codec.width, codec.height)
        pixel_aspect = stream.sample_aspect_ratio or 1
        pixels = 0
        base = stream.time_base
        if not base or base <= 0:
            raise ValueError("The video has no usable time base")
        for frame in container.decode(stream):
            if frame.is_corrupt or frame.format.name not in ("yuv420p", "yuvj420p") or len(frames) >= 300:
                raise ValueError("Unsupported video frame")
            _check_size(frame.width, frame.height)
            width = round(frame.width * pixel_aspect)
            if width != frame.width:
                _check_size(width, frame.height)
            pixels += max(frame.width, width) * frame.height
            if pixels > 160_000_000:
                raise ValueError("Video exceeds decoded pixel budget")
            if frame.time_base != base or frame.pts is None or (pts and frame.pts <= pts[-1]):
                raise ValueError("Invalid frame timestamps")
            rgb = _display_rgb(frame, width)
            if frames and rgb.shape != frames[0].shape:
                raise ValueError("Changing display dimensions are unsupported")
            frames.append(np.ascontiguousarray(rgb))
            pts.append(frame.pts)
        end = _presentation_end(source, stream)
        # In MP4, stream.frames counts the initial sample table only. After
        # draining, the video index includes fragment samples even if their
        # mdat is missing. Edits may require decoding non-presented preroll.
        expected = sum(not entry.is_discard for entry in stream.index_entries)
        if not frames or len(frames) != expected or end <= pts[-1]:
            raise ValueError("Incomplete video timeline")
    return frames, np.asarray(pts), (base.numerator, base.denominator), end - pts[0]
