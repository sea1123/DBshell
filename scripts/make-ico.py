"""把 PNG 打包成传统 BMP 格式的 ICO（Chromium 只认这种，不认 PNG 压缩的 ICO）"""
import struct, os
from PIL import Image

SIZES = [16, 24, 32, 48, 64, 128, 256]

def bmp_entry(img):
    w, h = img.size
    px = img.load()
    # XOR 位图：BGRA，自下而上
    xor = bytearray()
    for y in range(h - 1, -1, -1):
        for x in range(w):
            r, g, b, a = px[x, y]
            xor += bytes((b, g, r, a))
    # AND 掩码：1 位/像素，行按 4 字节对齐（全透明处为 1）
    row_bytes = ((w + 31) // 32) * 4
    and_mask = bytearray()
    for y in range(h - 1, -1, -1):
        bits = bytearray(row_bytes)
        for x in range(w):
            if px[x, y][3] == 0:
                bits[x // 8] |= 0x80 >> (x % 8)
        and_mask += bits
    # BITMAPINFOHEADER：高度写两倍（XOR + AND）
    header = struct.pack(
        "<IiiHHIIiiII",
        40, w, h * 2, 1, 32, 0, len(xor) + len(and_mask), 0, 0, 0, 0,
    )
    return header + bytes(xor) + bytes(and_mask)

entries = []
images = []
for s in SIZES:
    p = f"desktop/icons/icon-{s}.png"
    im = Image.open(p).convert("RGBA")
    if im.size != (s, s):
        im = im.resize((s, s), Image.LANCZOS)
    images.append((s, bmp_entry(im)))

# ICONDIR
out = bytearray(struct.pack("<HHH", 0, 1, len(images)))
offset = 6 + 16 * len(images)
dir_entries = bytearray()
blobs = bytearray()
for s, data in images:
    w = 0 if s >= 256 else s
    h = 0 if s >= 256 else s
    dir_entries += struct.pack("<BBBBHHII", w, h, 0, 0, 1, 32, len(data), offset)
    blobs += data
    offset += len(data)
out += dir_entries + blobs

open("desktop/icon.ico", "wb").write(out)
print("已生成 BMP 格式 ICO:", os.path.getsize("desktop/icon.ico"), "bytes")

# 校验：每个 entry 的头 4 字节应是 40（BITMAPINFOHEADER 大小），而不是 PNG 签名
with open("desktop/icon.ico", "rb") as f:
    raw = f.read()
count = struct.unpack_from("<H", raw, 4)[0]
ok = True
for i in range(count):
    off = 6 + i * 16
    size, start = struct.unpack_from("<II", raw, off + 8)
    head = raw[start:start + 4]
    is_bmp = struct.unpack("<I", head)[0] == 40
    is_png = head == b"\x89PNG"
    print(f"  entry{i}: {size} bytes  格式={'BMP' if is_bmp else ('PNG' if is_png else '未知')}")
    if not is_bmp:
        ok = False
print("全部为传统 BMP 格式:", ok)
