"""校验生成的操作手册"""
from docx import Document
import os

PATH = r"D:\tool\数据库\DBShell操作手册.docx"
doc = Document(PATH)

print("文件大小:", round(os.path.getsize(PATH) / 1024, 1), "KB")
print("段落数:", len(doc.paragraphs), "表格数:", len(doc.tables))

# 统计内嵌图片
rels = doc.part.rels
images = [r for r in rels.values() if "image" in r.reltype]
print("内嵌图片:", len(images))

print("\n=== 标题结构 ===")
for p in doc.paragraphs:
    if p.style.name.startswith("Heading"):
        level = int(p.style.name.split()[-1])
        if p.text.strip():
            print("  " * (level - 1) + f"[H{level}] {p.text}")

print("\n=== 空段落检查 ===")
empty = sum(1 for p in doc.paragraphs if not p.text.strip() and not p.runs)
print("完全空段落数:", empty)

print("\n=== 表格检查 ===")
for i, t in enumerate(doc.tables):
    head = " | ".join(c.text.strip()[:12] for c in t.rows[0].cells)
    print(f"  T{i}: {len(t.rows)}行 x {len(t.columns)}列  表头: {head}")

# 检查是否所有图片都成功插入（图注段落）
captions = [p.text for p in doc.paragraphs if p.text.strip().startswith("图 ")]
print("\n图注数量:", len(captions))
for c in captions:
    print("  ", c)

# 检查一段正文长度
text = "\n".join(p.text for p in doc.paragraphs)
print("\n正文字符数:", len(text))
print("含关键词 '暂存':", "暂存" in text)
print("含关键词 '乐观锁':", "乐观锁" in text)
print("含关键词 '遇错继续':", "遇错继续" in text)