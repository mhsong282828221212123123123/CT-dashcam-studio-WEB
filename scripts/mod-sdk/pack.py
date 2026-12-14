"""Build a CTMOD from generated assets and Python objects."""
import io
import json
import re
import zipfile
from pathlib import Path

MIB = 1024 ** 2


def limit(label, value, maximum, unit="B"):
    if value > maximum:
        raise ValueError(f"{label}: {value} / {maximum} {unit} (+{value - maximum} {unit})")


def image_size(name, header):
    """Read PNG and static WebP dimensions without allocating decoded pixels."""
    if (len(header) >= 24 and header[:8] == b"\x89PNG\r\n\x1a\n"
            and header[12:16] == b"IHDR"):
        return int.from_bytes(header[16:20], "big"), int.from_bytes(header[20:24], "big")
    if len(header) >= 30 and header[:4] == b"RIFF" and header[8:12] == b"WEBP":
        kind = header[12:16]
        if kind == b"VP8X" and not header[20] & 2:
            return tuple(int.from_bytes(header[i:i+3], "little") + 1 for i in (24, 27))
        if kind == b"VP8 ":
            return tuple(int.from_bytes(header[i:i+2], "little") & 16383 for i in (26, 28))
        if kind == b"VP8L":
            bits = int.from_bytes(header[21:25], "little")
            return (bits & 16383) + 1, ((bits >> 14) & 16383) + 1
    raise ValueError(f"{name}: expected PNG or static WebP")


def pack(output, manifest, elements, root="."):
    """Check budgets before writing a new .ctmod. Validate rendering in Studio."""
    base = Path(root).resolve()
    output = Path(output)
    if output.suffix.lower() != ".ctmod":
        raise ValueError("Expected .ctmod")
    meta = dict(manifest, format="ctmod", formatVersion="1.0")
    resources = {}
    pixels = 0
    total = 0
    for key, pattern, maximum in (("assets", r"assets/[a-zA-Z0-9_-]+\.(png|webp)", 64),
                                  ("fonts", r"fonts/[a-zA-Z0-9_-]+\.woff2", 3)):
        names = list(meta.get(key, {}).values())
        if len(names) > maximum:
            limit(f"{key} ({names[maximum]})", len(names), maximum, "IDs")
        for name in names:
            path = (base / name).resolve()
            if not re.fullmatch(pattern, name) or not path.is_relative_to(base) or not path.is_file():
                raise ValueError(name)
            if name not in resources:
                size = path.stat().st_size
                limit(name, size, 20 * MIB)
                total += size
                limit(f"ZIP ({name})", total, 100 * MIB)
                resources[name] = path
            with path.open("rb") as source:
                header = source.read(30)
            if key == "assets":
                w, h = image_size(name, header)
                if not w or not h:
                    raise ValueError(name)
                limit(f"{name} width", w, 4096, "px")
                limit(f"{name} height", h, 4096, "px")
                pixels += w * h
                limit(f"{name} ({w}x{h}) total", pixels, 32_000_000, "px")
            else:
                if len(header) < 20 or header[:4] != b"wOF2":
                    raise ValueError(f"{name}: expected WOFF2")
                limit(name, int.from_bytes(header[16:20], "big"), 4 * MIB)
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
        for key, value in (("manifest", meta), ("layout", {"elements": elements})):
            raw = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
            limit(key, len(raw), 512 * 1024)
            archive.writestr(key + ".json", raw)
        for name, path in resources.items():
            archive.write(path, name)
        total = 0
        for entry in archive.infolist():
            total += max(entry.file_size, entry.compress_size)
            limit(f"ZIP ({entry.filename})", total, 100 * MIB)
    limit(output, data.tell(), 50 * MIB)
    with output.open("xb") as target:
        target.write(data.getbuffer())
