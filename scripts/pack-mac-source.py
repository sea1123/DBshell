#!/usr/bin/env python3
"""打一个给 Mac 用的源码包（不含 node_modules），传到 Mac 上构建 dmg。

用法：
    python scripts/pack-mac-source.py

产物：
    release/DBShell-<版本>-mac-source.zip

注意：
- 必须排除 node_modules（里面是 Windows 平台的二进制，Mac 上要 npm ci 重装）；
- release/、shots/、.git/ 也不打进去；
- 根目录的 `打包mac版.command` 在 zip 里要带可执行权限（macOS 双击 .command 需要），
  所以这里统一把 zip 条目的 create_system 设成 Unix，并给 .command/.sh 加 755。
"""
import json
import os
import zipfile

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PKG = os.path.join(ROOT, "package.json")
VERSION = json.load(open(PKG, encoding="utf-8"))["version"]
OUT = os.path.join(ROOT, "release", f"DBShell-{VERSION}-mac-source.zip")
# zip 里套一层同名文件夹，Mac 上双击解压不会把文件散落到「下载」目录
ROOT_NAME = f"DBShell-{VERSION}-mac-source"

# 顶层要打包的条目
INCLUDE_TOP = [
    "AGENTS.md",
    "HANDOFF.md",
    "README.md",
    "package.json",
    "package-lock.json",
    "tsconfig.json",
    "vite.config.ts",
    ".gitattributes",
    "打包mac版.command",
    "desktop",
    "server",
    "web",
    "scripts",
    "tools",
    "docs",
]

# 任何层级出现这些目录名都跳过
SKIP_DIR_NAMES = {".git", "node_modules", "release", "shots", "dist", ".dsh-ops"}
# 这些扩展名不打包（Windows 专用开发脚本 / 日志）
SKIP_EXT = {".bat", ".log"}

EXEC_EXT = {".command", ".sh"}


def iter_files(top):
    path = os.path.join(ROOT, top)
    if os.path.isfile(path):
        yield path
        return
    for dirpath, dirnames, filenames in os.walk(path):
        dirnames[:] = [name for name in dirnames if name not in SKIP_DIR_NAMES]
        for name in filenames:
            full = os.path.join(dirpath, name)
            rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
            if any(part in SKIP_DIR_NAMES for part in rel.split("/")):
                continue
            if os.path.splitext(name)[1].lower() in SKIP_EXT:
                continue
            yield full


def main():
    os.makedirs(os.path.dirname(OUT), exist_ok=True)
    count = 0
    raw_bytes = 0
    with zipfile.ZipFile(OUT, "w", zipfile.ZIP_DEFLATED, compresslevel=9) as archive:
        for top in INCLUDE_TOP:
            source = os.path.join(ROOT, top)
            if not os.path.exists(source):
                print(f"跳过（不存在）：{top}")
                continue
            for full in iter_files(top):
                rel = os.path.relpath(full, ROOT).replace(os.sep, "/")
                count += 1
                raw_bytes += os.path.getsize(full)

                info = zipfile.ZipInfo.from_file(full, f"{ROOT_NAME}/{rel}")
                # writestr 传 ZipInfo 时不会继承压缩方式，要显式压缩
                info.compress_type = zipfile.ZIP_DEFLATED
                # 让 macOS 的归档工具按 Unix 权限解压；双击 .command 才不需要 chmod
                info.create_system = 3
                mode = 0o100755 if os.path.splitext(rel)[1].lower() in EXEC_EXT else 0o100644
                info.external_attr = mode << 16
                with open(full, "rb") as handle:
                    archive.writestr(info, handle.read())

    print(f"{OUT}")
    print(f"文件 {count} 个，原始 {raw_bytes} 字节，zip {os.path.getsize(OUT)} 字节")


if __name__ == "__main__":
    main()
