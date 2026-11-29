"""Package an original PNG as a Source 2 PNG_RGBA8888 UI texture."""

import argparse
from pathlib import Path
from struct import pack, unpack_from

from PIL import Image


def texture_metadata(template: bytes) -> bytes:
    _, header, version, table_offset, block_count = unpack_from("<IHHII", template)
    if (header, version) != (12, 1):
        raise ValueError("Expected a v12 Source 2 texture resource")
    for index in range(block_count):
        entry = 8 + table_offset + index * 12
        kind, offset, size = unpack_from("<4sII", template, entry)
        if kind == b"RED2":
            start = entry + 4 + offset
            return template[start:start + size]
    raise ValueError("Texture template has no RED2 compiler metadata")


def compile_texture(source: Path, target: Path, template: Path) -> None:
    with Image.open(source) as image:
        width, height = image.size
        if image.format != "PNG" or not (0 < width <= 4096 and 0 < height <= 4096):
            raise ValueError("Expected a PNG up to 4096 × 4096 pixels")

    # Use the client's texture compiler metadata, with no pixels from the template.
    # PNG_RGBA8888 is the same encoding used by the DeadMod texture writer.
    metadata = texture_metadata(template.read_bytes())
    metadata_offset = 48
    data_offset = (metadata_offset + len(metadata) + 15) & ~15
    descriptor = pack("<HH4fHHHBBIII", 1, 0, 0, 0, 0, 0,
                      width, height, 1, 16, 1, 0, 8, 1)
    descriptor += pack("<III", 0xFFFF, 8, 1024) + bytes(1024)
    header = pack("<IHHII4sII4sII", data_offset + len(descriptor), 12, 1,
                  8, 2, b"RED2", metadata_offset - 20, len(metadata),
                  b"DATA", data_offset - 32, len(descriptor))
    target.parent.mkdir(parents=True, exist_ok=True)
    prefix = header.ljust(metadata_offset, b"\0") + metadata
    target.write_bytes(prefix.ljust(data_offset, b"\0") + descriptor + source.read_bytes())


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("source", type=Path)
    parser.add_argument("target", type=Path)
    parser.add_argument("template", type=Path)
    options = parser.parse_args()
    compile_texture(options.source, options.target, options.template)
