"""Build a CTMOD from generated assets and Python objects."""
import io
import json
import re
import zipfile
from pathlib import Path


def pack(output, manifest, elements, root="."):
    """Write a new .ctmod. Use Studio to validate element properties and rendering."""
    base = Path(root).resolve()
    output = Path(output)
    if output.suffix.lower() != ".ctmod":
        raise ValueError("Expected .ctmod")
    meta = dict(manifest, format="ctmod", formatVersion="1.0")
    resources = {}
    for key, pattern in (("assets", r"assets/[a-zA-Z0-9_-]+\.(png|webp)"),
                         ("fonts", r"fonts/[a-zA-Z0-9_-]+\.woff2")):
        for name in meta.get(key, {}).values():
            path = (base / name).resolve()
            if not re.fullmatch(pattern, name) or not path.is_relative_to(base) or not path.is_file():
                raise ValueError(name)
            resources[name] = path
    data = io.BytesIO()
    with zipfile.ZipFile(data, "w", zipfile.ZIP_DEFLATED) as archive:
        for key, value in (("manifest", meta), ("layout", {"elements": elements})):
            raw = json.dumps(value, ensure_ascii=False, allow_nan=False).encode()
            if len(raw) > 512 * 1024:
                raise ValueError(key)
            archive.writestr(key + ".json", raw)
        for name, path in resources.items():
            archive.write(path, name)
    if data.tell() > 12 * 1024**2:
        raise ValueError("12 MiB")
    with output.open("xb") as target:
        target.write(data.getbuffer())
