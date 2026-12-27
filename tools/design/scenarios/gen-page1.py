import struct, zlib

W, H = 480, 640
rows = [bytearray([255] * (W * 3)) for _ in range(H)]

def paint(y0, y1, x0, x1, color):
    for y in range(y0, y1):
        for x in range(x0, x1):
            rows[y][x * 3:x * 3 + 3] = bytes(color)

paint(0, 48, 0, W, (58, 58, 62))          # header band
paint(84, 100, 48, 300, (40, 40, 44))    # title line
y = 140
while y < 420:                            # body text lines
    paint(y, y + 10, 48, 432 if y % 3 else 300, (150, 150, 156))
    y += 26
paint(470, 510, 48, 432, (200, 200, 206)) # table body
paint(470, 478, 48, 432, (120, 120, 128)) # table header
paint(470, 510, 48, 52, (120, 120, 128))
paint(470, 510, 428, 432, (120, 120, 128))
paint(470, 510, 240, 244, (200, 200, 206))

raw = b"".join(b"\x00" + bytes(r) for r in rows)

def chunk(tag, data):
    return struct.pack(">I", len(data)) + tag + data + struct.pack(">I", zlib.crc32(tag + data) & 0xFFFFFFFF)

png = b"\x89PNG\r\n\x1a\n"
png += chunk(b"IHDR", struct.pack(">IIBBBBB", W, H, 8, 2, 0, 0, 0))
png += chunk(b"IDAT", zlib.compress(raw, 9))
png += chunk(b"IEND", b"")
open("tools/design/scenarios/.page1.png", "wb").write(png)
print("wrote", len(png), "bytes")
