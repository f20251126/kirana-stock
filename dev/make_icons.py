"""Draws the app icon (a shop front with a striped awning) as PNGs, no external libraries."""
import struct, zlib, sys, os

OUT = sys.argv[1] if len(sys.argv) > 1 else os.path.join(os.path.dirname(__file__), '..', 'frontend', 'icons')

GREEN = (20, 83, 45)
WHITE = (255, 255, 255)
MARIGOLD = (244, 166, 35)


def png(path, size, pixel):
    rows = []
    for y in range(size):
        row = bytearray([0])
        for x in range(size):
            row.extend(pixel(x / size, y / size))
        rows.append(bytes(row))
    raw = b''.join(rows)

    def chunk(t, d):
        c = struct.pack('>I', len(d)) + t + d
        return c + struct.pack('>I', zlib.crc32(t + d) & 0xffffffff)

    data = b'\x89PNG\r\n\x1a\n' + chunk(b'IHDR', struct.pack('>IIBBBBB', size, size, 8, 2, 0, 0, 0))
    data += chunk(b'IDAT', zlib.compress(raw, 9)) + chunk(b'IEND', b'')
    with open(path, 'wb') as f:
        f.write(data)


def pixel(u, v):
    # striped shop awning with a scalloped edge
    if 0.20 <= u <= 0.80 and 0.26 <= v:
        i = int((u - 0.20) / 0.12)
        i = min(i, 4)
        cx = 0.20 + 0.12 * i + 0.06
        if v <= 0.42 or (u - cx) ** 2 + (v - 0.42) ** 2 <= 0.06 ** 2:
            return MARIGOLD if i % 2 == 0 else WHITE
    # shop front: walls, counter and doorway
    if 0.25 <= u <= 0.75 and 0.42 <= v <= 0.76:
        if 0.31 <= u <= 0.48 and 0.53 <= v <= 0.66:
            return GREEN
        if 0.55 <= u <= 0.69 and 0.53 <= v:
            return GREEN
        return WHITE
    return GREEN


os.makedirs(OUT, exist_ok=True)
for s in (180, 192, 512):
    png(os.path.join(OUT, f'icon-{s}.png'), s, pixel)
print('icons written to', os.path.abspath(OUT))
