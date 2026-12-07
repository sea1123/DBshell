"""把 desktop/icons/*.png 打包成 macOS 的 icns（PNG 压缩格式，现代 macOS 认）。

用法：
    python scripts/make-icns.py

产物：
    desktop/icon.icns

说明：
- 每种尺寸对应一个 icns 类型：icp4(16) / icp5(32) / icp6(64) / ic07(128) /
  ic08(256) / ic09(512) / ic10(1024) / ic11(16@2x) / ic12(32@2x) / ic13(128@2x) / ic14(256@2x)；
- 512 太小，1024 这一档用 512 的图放大（Lanczos），和 make-ico.py 一样；
- 不依赖 macOS 的 iconutil，在 Windows 上也能生成，方便提前把图标准备好。
"""
import io
import os
import struct

from PIL import Image

ICNS_TYPES = [
    ("icp4", 16),
    ("icp5", 32),
    ("icp6", 64),
    ("ic07", 128),
    ("ic08", 256),
    ("ic09", 512),
    ("ic10", 1024),
    ("ic11", 32),   # 16@2x
    ("ic12", 64),   # 32@2x
    ("ic13", 256),  # 128@2x
    ("ic14", 512),  # 256@2x
]

BASE = "desktop/icons"
OUT = "desktop/icon.icns"


def load_image(size):
    path = os.path.join(BASE, f"icon-{size}.png")
    if os.path.exists(path):
        image = Image.open(path).convert("RGBA")
        if image.size != (size, size):
            image = image.resize((size, size), Image.LANCZOS)
        return image
    # 没有 1024 的源图：拿 512 放大
    source = Image.open(os.path.join(BASE, "icon-512.png")).convert("RGBA")
    return source.resize((size, size), Image.LANCZOS)


def png_bytes(image):
    buffer = io.BytesIO()
    image.save(buffer, format="PNG", optimize=True)
    return buffer.getvalue()


entries = []
for icon_type, size in ICNS_TYPES:
    entries.append((icon_type.encode("ascii"), png_bytes(load_image(size))))

body = bytearray()
for icon_type, data in entries:
    # 每个 entry：4 字节类型 + 4 字节长度（含这 8 字节头）+ 数据
    body += icon_type + struct.pack(">I", len(data) + 8) + data

header = b"icns" + struct.pack(">I", len(body) + 8)
with open(OUT, "wb") as file:
    file.write(header + body)

# 生成后自检：头部、总长度、entry 数量、每个 entry 都是 PNG
with open(OUT, "rb") as file:
    raw = file.read()

assert raw[:4] == b"icns", "不是 icns 文件"
assert struct.unpack(">I", raw[4:8])[0] == len(raw), "总长度对不上"
offset = 8
count = 0
while offset < len(raw):
    icon_type = raw[offset:offset + 4]
    length = struct.unpack(">I", raw[offset + 4:offset + 8])[0]
    data = raw[offset + 8:offset + length]
    assert data[:8] == b"\x89PNG\r\n\x1a\n", f"{icon_type!r} 不是 PNG"
    offset += length
    count += 1
assert count == len(ICNS_TYPES), f"entry 数量不对：{count}"

print(f"已生成 {OUT}: {os.path.getsize(OUT)} bytes, {count} 个尺寸")
