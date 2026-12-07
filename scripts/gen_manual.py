"""生成 DBShell 操作手册（初版）"""
import os
from docx import Document
from docx.shared import Pt, Cm, RGBColor
from docx.enum.text import WD_ALIGN_PARAGRAPH, WD_BREAK
from docx.enum.table import WD_TABLE_ALIGNMENT
from docx.enum.section import WD_SECTION
from docx.oxml.ns import qn
from docx.oxml import OxmlElement

SHOTS = r"D:\tool\数据库\shots\manual"
OUT = r"D:\tool\数据库\DBShell操作手册.docx"

BODY_FONT = "微软雅黑"
MONO_FONT = "Consolas"
ACCENT = RGBColor(0x1D, 0x4E, 0xD8)
INK = RGBColor(0x1F, 0x29, 0x37)
MUTED = RGBColor(0x6B, 0x72, 0x80)

doc = Document()

# ---------- 页面与默认字体 ----------
section = doc.sections[0]
section.page_width = Cm(21)
section.page_height = Cm(29.7)
section.top_margin = Cm(2.2)
section.bottom_margin = Cm(2.0)
section.left_margin = Cm(2.4)
section.right_margin = Cm(2.4)
CONTENT_W = 21 - 2.4 * 2  # 16.2cm

style = doc.styles["Normal"]
style.font.name = BODY_FONT
style.font.size = Pt(10.5)
style.font.color.rgb = INK
style.element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)
style.paragraph_format.line_spacing = 1.5
style.paragraph_format.space_after = Pt(4)


def set_run_font(run, name=BODY_FONT, size=None, bold=None, color=None):
    run.font.name = name
    run._element.rPr.rFonts.set(qn("w:eastAsia"), name)
    if size is not None:
        run.font.size = Pt(size)
    if bold is not None:
        run.font.bold = bold
    if color is not None:
        run.font.color.rgb = color


for level, size in ((1, 16), (2, 13), (3, 11.5)):
    st = doc.styles[f"Heading {level}"]
    st.font.name = BODY_FONT
    st.element.rPr.rFonts.set(qn("w:eastAsia"), BODY_FONT)
    st.font.size = Pt(size)
    st.font.bold = True
    st.font.color.rgb = ACCENT if level == 1 else INK
    st.paragraph_format.space_before = Pt(14 if level == 1 else 10)
    st.paragraph_format.space_after = Pt(6)
    st.paragraph_format.keep_with_next = True


def para(text="", size=10.5, bold=False, color=None, align=None, space_after=4, indent=0):
    p = doc.add_paragraph()
    if align is not None:
        p.alignment = align
    p.paragraph_format.space_after = Pt(space_after)
    if indent:
        p.paragraph_format.left_indent = Cm(indent)
    if text:
        run = p.add_run(text)
        set_run_font(run, size=size, bold=bold, color=color)
    return p


def rich_para(text, size=10.5, color=None, space_after=4, indent=0):
    """支持 **粗体** 标记的段落"""
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(space_after)
    p.paragraph_format.line_spacing = 1.5
    if indent:
        p.paragraph_format.left_indent = Cm(indent)
    for index, chunk in enumerate(text.split("**")):
        if not chunk:
            continue
        run = p.add_run(chunk)
        set_run_font(run, size=size, bold=(index % 2 == 1), color=color)
    return p


def bullet(text, level=0):
    p = doc.add_paragraph(style="List Bullet")
    p.paragraph_format.left_indent = Cm(0.75 + level * 0.6)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.4
    run = p.add_run(text)
    set_run_font(run, size=10.5)
    return p


def numbered(text):
    p = doc.add_paragraph(style="List Number")
    p.paragraph_format.left_indent = Cm(0.75)
    p.paragraph_format.space_after = Pt(2)
    p.paragraph_format.line_spacing = 1.4
    run = p.add_run(text)
    set_run_font(run, size=10.5)
    return p


def code_block(lines):
    """命令/路径之类，用等宽字体加浅底"""
    for line in lines:
        p = doc.add_paragraph()
        p.paragraph_format.left_indent = Cm(0.6)
        p.paragraph_format.space_after = Pt(1)
        p.paragraph_format.line_spacing = 1.2
        run = p.add_run(line)
        set_run_font(run, name=MONO_FONT, size=9.5, color=RGBColor(0x24, 0x29, 0x35))
        shade = OxmlElement("w:shd")
        shade.set(qn("w:val"), "clear")
        shade.set(qn("w:fill"), "F4F6FA")
        p._p.get_or_add_pPr().append(shade)


def note(text, kind="提示"):
    """带浅底色的提示段落"""
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.2)
    p.paragraph_format.space_before = Pt(4)
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.line_spacing = 1.4
    colors = {
        "提示": RGBColor(0x1D, 0x4E, 0xD8),
        "注意": RGBColor(0xC2, 0x6A, 0x0A),
        "警告": RGBColor(0xC0, 0x1F, 0x1F),
    }
    fills = {"提示": "EFF5FE", "注意": "FEF8EC", "警告": "FEF2F2"}
    tag = p.add_run(f"【{kind}】")
    set_run_font(tag, size=10, bold=True, color=colors.get(kind, colors["提示"]))
    body = p.add_run(text)
    set_run_font(body, size=10)
    pPr = p._p.get_or_add_pPr()
    shd = OxmlElement("w:shd")
    shd.set(qn("w:val"), "clear")
    shd.set(qn("w:fill"), fills.get(kind, "EFF5FE"))
    pPr.append(shd)
    # 左侧竖线，更像提醒框
    borders = OxmlElement("w:pBdr")
    left = OxmlElement("w:left")
    left.set(qn("w:val"), "single")
    left.set(qn("w:sz"), "18")
    left.set(qn("w:space"), "6")
    left.set(qn("w:color"), {"提示": "3B82F6", "注意": "F59E0B", "警告": "EF4444"}.get(kind, "3B82F6"))
    borders.append(left)
    pPr.append(borders)


def _set_table_fixed(t, widths):
    """python-docx 只设 cell.width 不生效，必须固定布局 + 写 tblGrid + tblW"""
    tbl = t._tbl
    tblPr = tbl.tblPr

    layout = OxmlElement("w:tblLayout")
    layout.set(qn("w:type"), "fixed")
    tblPr.append(layout)

    total = sum(widths)
    tblW = OxmlElement("w:tblW")
    tblW.set(qn("w:type"), "dxa")
    tblW.set(qn("w:w"), str(int(total * 567)))  # cm -> twips (1cm ≈ 567twips)
    tblPr.append(tblW)

    # 单元格内边距收紧，行高看起来更紧凑
    mar = OxmlElement("w:tblCellMar")
    for side, val in (("left", 108), ("right", 108), ("top", 40), ("bottom", 40)):
        el = OxmlElement(f"w:{side}")
        el.set(qn("w:w"), str(val))
        el.set(qn("w:type"), "dxa")
        mar.append(el)
    tblPr.append(mar)

    grid = tbl.find(qn("w:tblGrid"))
    if grid is not None:
        tbl.remove(grid)
    grid = OxmlElement("w:tblGrid")
    for w in widths:
        col = OxmlElement("w:gridCol")
        col.set(qn("w:w"), str(int(w * 567)))
        grid.append(col)
    tbl.insert(list(tbl).index(tblPr) + 1, grid)

    for row in t.rows:
        for i, w in enumerate(widths):
            if i < len(row.cells):
                row.cells[i].width = Cm(w)


def table(headers, rows, widths=None):
    t = doc.add_table(rows=1, cols=len(headers))
    t.style = "Table Grid"
    t.alignment = WD_TABLE_ALIGNMENT.CENTER
    t.autofit = False
    hdr = t.rows[0].cells
    for i, text in enumerate(headers):
        hdr[i].text = ""
        p = hdr[i].paragraphs[0]
        p.alignment = WD_ALIGN_PARAGRAPH.LEFT
        run = p.add_run(text)
        set_run_font(run, size=9.5, bold=True)
        shade = OxmlElement("w:shd")
        shade.set(qn("w:val"), "clear")
        shade.set(qn("w:fill"), "E8EEF9")
        hdr[i]._tc.get_or_add_tcPr().append(shade)
    for row in rows:
        cells = t.add_row().cells
        for i, text in enumerate(row):
            cells[i].text = ""
            p = cells[i].paragraphs[0]
            p.paragraph_format.space_after = Pt(1)
            p.paragraph_format.line_spacing = 1.25
            run = p.add_run(str(text))
            set_run_font(run, size=9.5)
    if widths:
        _set_table_fixed(t, widths)
    doc.add_paragraph().paragraph_format.space_after = Pt(2)
    return t


def figure(name, caption, width=CONTENT_W):
    path = os.path.join(SHOTS, name)
    if not os.path.exists(path):
        raise FileNotFoundError(path)
    p = doc.add_paragraph()
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    p.paragraph_format.space_before = Pt(6)
    p.paragraph_format.space_after = Pt(2)
    p.add_run().add_picture(path, width=Cm(width))
    cap = doc.add_paragraph()
    cap.alignment = WD_ALIGN_PARAGRAPH.CENTER
    cap.paragraph_format.space_after = Pt(10)
    run = cap.add_run(caption)
    set_run_font(run, size=9, color=MUTED)


def add_page_number_footer():
    footer = doc.sections[0].footer
    p = footer.paragraphs[0]
    p.alignment = WD_ALIGN_PARAGRAPH.CENTER
    run = p.add_run()
    set_run_font(run, size=9, color=MUTED)
    fld_begin = OxmlElement("w:fldChar")
    fld_begin.set(qn("w:fldCharType"), "begin")
    instr = OxmlElement("w:instrText")
    instr.set(qn("xml:space"), "preserve")
    instr.text = "PAGE"
    fld_end = OxmlElement("w:fldChar")
    fld_end.set(qn("w:fldCharType"), "end")
    run._r.append(fld_begin)
    run._r.append(instr)
    run._r.append(fld_end)


def page_break():
    doc.add_paragraph().add_run().add_break(WD_BREAK.PAGE)


# ==================== 封面 ====================
for _ in range(4):
    doc.add_paragraph()

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
run = p.add_run("DBShell")
set_run_font(run, size=34, bold=True, color=ACCENT)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
p.paragraph_format.space_after = Pt(4)
run = p.add_run("操 作 手 册")
set_run_font(run, size=24, bold=True)

p = doc.add_paragraph()
p.alignment = WD_ALIGN_PARAGRAPH.CENTER
p.paragraph_format.space_before = Pt(10)
run = p.add_run("轻量级多数据库客户端 · MySQL / PostgreSQL")
set_run_font(run, size=12, color=MUTED)

for _ in range(7):
    doc.add_paragraph()

info = doc.add_table(rows=4, cols=2)
info.alignment = WD_TABLE_ALIGNMENT.CENTER
info.autofit = False
info_rows = [
    ("文档版本", "V0.2"),
    ("适用软件版本", "DBShell 0.4.2"),
    ("适用系统", "Windows 7 / 8 / 8.1 / Server 2012 R2 及以上（64 位）"),
    ("编写日期", "2026-12-04"),
]
for i, (key, value) in enumerate(info_rows):
    c0, c1 = info.rows[i].cells
    pr = c0.paragraphs[0]
    pr.alignment = WD_ALIGN_PARAGRAPH.RIGHT
    pr.paragraph_format.space_after = Pt(3)
    r1 = pr.add_run(f"{key}：")
    set_run_font(r1, size=10, bold=True)
    p2 = c1.paragraphs[0]
    p2.paragraph_format.space_after = Pt(3)
    r2 = p2.add_run(value)
    set_run_font(r2, size=10)
_set_table_fixed(info, [4.2, 11.4])
# 封面信息表去掉边框，看起来更干净
_tblPr = info._tbl.tblPr
_borders = OxmlElement("w:tblBorders")
for side in ("top", "left", "bottom", "right", "insideH", "insideV"):
    el = OxmlElement(f"w:{side}")
    el.set(qn("w:val"), "none")
    el.set(qn("w:sz"), "0")
    _borders.append(el)
_tblPr.append(_borders)

page_break()

# ==================== 目录 ====================
doc.add_heading("目录", level=1)
toc = [
    ("1", "产品简介"),
    ("2", "安装与启动"),
    ("3", "界面总览"),
    ("4", "连接管理"),
    ("5", "浏览数据库对象"),
    ("6", "编辑表数据"),
    ("7", "SQL 查询"),
    ("8", "排序与标签页"),
    ("9", "表与库级操作"),
    ("10", "表结构设计（列与索引）"),
    ("11", "数据的导入与导出"),
    ("12", "用户管理"),
    ("13", "SQL 历史与操作审计"),
    ("14", "诊断与回滚"),
    ("15", "设置"),
    ("16", "常见问题"),
    ("17", "附录：快捷键与对象支持"),
]
for num, title in toc:
    p = doc.add_paragraph()
    p.paragraph_format.space_after = Pt(6)
    p.paragraph_format.left_indent = Cm(0.5)
    run = p.add_run(f"{num}.  {title}")
    set_run_font(run, size=11)

note("本文档覆盖当前版本的全部主要功能，界面截图均取自实际运行环境（MySQL 8.0 示例库）。")

page_break()

# ==================== 1 产品简介 ====================
doc.add_heading("1. 产品简介", level=1)

doc.add_heading("1.1 这是什么", level=2)
para(
    "DBShell 是一个轻量级的多数据库图形客户端，面向日常的数据查看、SQL 编写与简单的数据维护。"
    "它同时支持 MySQL / MariaDB 与 PostgreSQL，界面语言为中文，单个安装包即可运行，无需另外安装数据库客户端或运行环境。"
)
para("设计取向：不追求覆盖数据库的全部管理功能，而是把「连上去、看数据、改数据、跑 SQL」这条主线做顺手。")

doc.add_heading("1.2 功能一览", level=2)
table(
    ["功能类别", "包含内容"],
    [
        ("连接", "MySQL / PostgreSQL；SSH 隧道；密码加密保存；连接测试"),
        ("对象浏览", "库 → 表 / 视图 / 函数 / 触发器；表可展开为列/索引/约束/外键/引用/触发器（带配色）；按名称/注释搜索"),
        ("数据查看", "表数据预览、列类型提示、大表流式读取、结果集列排序、列宽拖动"),
        ("数据编辑", "单元格修改、新增行、删除行（多选/拖动连选）、时间列日期控件、空值规则、乐观锁冲突检测、暂存后统一保存"),
        ("SQL 编辑", "语法高亮、自动补全、按选区执行、遇错继续/停止、整体事务、失败汇总、SQL 性能分析"),
        ("结构管理", "设计表（建表/改表）、索引设计器（ASC/DESC 逐字段排序）、结构页就地改列、复制表、清空表、删除对象"),
        ("库级操作", "新建数据库、删除数据库、整库导出为 SQL、整库导入还原"),
        ("数据交换", "单表导出 7 种格式（CSV/TXT/SQL/JSON/XML/HTML/XLSX）、单表导入"),
        ("用户管理", "用户列表、新建、密码与过期策略、服务器权限、库级权限、SQL 预览、删除"),
        ("历史与审计", "SQL 历史（时间范围、增删改查筛选、载入编辑器）、操作审计（改删记录、生成回查 SQL）"),
        ("诊断运维", "SQL 性能分析、慢 SQL、锁与事务、binlog 查看、基于 binlog 的自动回滚"),
        ("设置", "数据文件存放位置（默认安装目录下 DBdata）、打开目录、一键重启生效"),
    ],
    widths=[3.4, 12.6],
)

doc.add_heading("1.3 系统要求", level=2)
table(
    ["项目", "要求"],
    [
        ("操作系统", "Windows 7 / 8 / 8.1 / Windows Server 2012 R2 及以上（64 位）"),
        ("磁盘空间", "约 200 MB（含安装目录）"),
        ("内存", "建议 4 GB 以上"),
        ("数据库", "MySQL 5.7 / 8.0、MariaDB、PostgreSQL 10 及以上"),
        ("其他", "无需单独安装 Java、Node.js 等运行环境"),
    ],
    widths=[3.4, 12.6],
)
note(
    "桌面版基于 Electron 22（Chromium 108）构建——这是最后一个支持 Windows 7 / 8.1 / Server 2012 R2 的版本。"
    "如果你在更新的系统上使用，功能完全一致。",
    "注意",
)

page_break()

# ==================== 2 安装与启动 ====================
doc.add_heading("2. 安装与启动", level=1)

doc.add_heading("2.1 安装", level=2)
numbered("双击安装包 DBShell-0.4.2-setup.exe。")
numbered("如出现「未知发布者」提示，点击「更多信息」→「仍要运行」。这是因为安装包未做代码签名，不影响使用。")
numbered("选择安装目录（默认在用户目录下，无需管理员权限），点击「安装」。")
numbered("安装完成后，桌面和开始菜单会出现 DBShell 快捷方式。")

note(
    "软件没有购买代码签名证书，Windows SmartScreen 会对首次运行给出黄色警告。"
    "在企业内部分发时，可以提前把该目录加入杀毒软件白名单，避免被误报。",
    "注意",
)

doc.add_heading("2.2 启动与首次使用", level=2)
para("双击桌面上的 DBShell 图标启动。首次启动时没有任何连接，界面会提示「还没有配置数据库连接」。")
para("点击左侧的「+ 新建连接」按钮，填写数据库信息即可开始使用（详见第 4 章）。")

doc.add_heading("2.3 配置存放位置", level=2)
para("从 0.1.0 起，数据文件默认放在软件安装目录下的 DBdata 文件夹，属于「绿色便携」风格——整个安装目录拷走，配置跟着走：")
code_block(["D:\\DBSHELLL\\DBdata\\          ← 安装目录下的 DBdata"])
para("目录内包含这些文件：", space_after=2)
bullet("connections.json —— 连接信息（密码经过 AES-256-GCM 加密，不是明文）")
bullet("key.bin —— 本机加密密钥")
bullet("sql-history.json —— SQL 执行历史（最多保留 3000 条）")
bullet("audit-log.json —— 操作审计日志（最多保留 20000 条）")
note(
    "如果安装目录不可写（例如装在 Program Files 下又没有管理员权限），软件会自动退回用户目录"
    "%APPDATA%\\DBShell\\dbshell-data。升级到本版本时，旧目录里的文件会自动复制到新位置一次。",
    "提示",
)
para("存放位置可以在「视图 → 设置」里随时更改，见第 15 章。")

doc.add_heading("2.4 卸载", level=2)
para("通过「控制面板 → 程序和功能」找到 DBShell 卸载，或使用开始菜单里的卸载快捷方式。")
para("如需彻底清除配置，卸载后手动删除上面的 dbshell-data 目录。")

page_break()

# ==================== 3 界面总览 ====================
doc.add_heading("3. 界面总览", level=1)
figure("01-主界面.png", "图 3-1  主界面（首次启动，还没有连接）")

para("界面分为四个区域：")

doc.add_heading("3.1 顶部工具栏", level=2)
bullet("新建连接 —— 打开连接配置对话框")
bullet("新建查询 —— 新开一个 SQL 编辑标签页，自动带上当前选中的数据库")
bullet("用户管理 —— 打开数据库用户管理窗口（详见第 11 章）")
bullet("右上角提示 Ctrl + Enter 执行当前编辑器内容")

doc.add_heading("3.2 左侧对象树", level=2)
para(
    "从上到下依次是：连接 → 数据库 → 表 / 视图 / 函数 / 触发器 → 具体对象。"
    "点击任意层级前的箭头展开或收起。表名右侧会显示表注释、列数和行数估算。"
)
figure("02-对象树.png", "图 3-2  展开的数据库对象树")

para("树顶部有搜索框，可以在当前选中的数据库里按「表名 / 列名 / 注释」搜索。选中数据库后搜索框才可用。")

doc.add_heading("3.3 编辑区", level=2)
para(
    "打开查询或表后，上半部分是 SQL 编辑器（带语法高亮和自动补全），"
    "工具栏可以选择连接、数据库、执行方式。编辑器和结果区之间有一条分隔条，可以上下拖动调整高度。"
)

doc.add_heading("3.4 结果区", level=2)
para(
    "下半部分显示执行结果。有多条语句时，结果区顶部会出现「消息 1 / 结果 2 / 错误 3 ……」这样的子页签，"
    "分别对应每一条语句。"
)

doc.add_heading("3.5 顶部菜单", level=2)
para("桌面版的系统菜单已汉化：")
table(
    ["菜单", "内容"],
    [
        ("文件", "新建连接（Ctrl+N）、新建查询（Ctrl+T）、退出"),
        ("编辑", "撤销、重做、剪切、复制、粘贴、全选"),
        ("视图", "重新加载、强制重新加载、开发者工具、实际大小、放大、缩小、全屏"),
        ("窗口", "最小化、关闭"),
        ("帮助", "关于 DBShell（显示版本号与运行时信息）"),
    ],
    widths=[2.8, 13.2],
)

page_break()

# ==================== 4 连接管理 ====================
doc.add_heading("4. 连接管理", level=1)

doc.add_heading("4.1 新建连接", level=2)
numbered("点击顶部「+ 新建连接」，或左侧底部的「+ 新建连接」。")
numbered("选择数据库类型：MySQL / MariaDB 或 PostgreSQL。类型决定默认端口和 SQL 方言。")
numbered("填写主机、端口、用户名、密码。数据库一项可以留空，连接后在左侧数据库列表里选择。")
numbered("如需通过跳板机访问，在「SSH 隧道」区域填写跳板机信息。")
numbered("点击「测试连接」可以先验证是否连通，确认无误后保存。")

table(
    ["字段", "说明"],
    [
        ("名称", "连接的显示名，随意填写，例如「生产库（只读）」"),
        ("类型", "MySQL / MariaDB 或 PostgreSQL"),
        ("主机 / 端口", "MySQL 默认 3306，PostgreSQL 默认 5432"),
        ("用户名 / 密码", "密码会加密保存，界面上可用右侧眼睛图标切换明文/密文"),
        ("数据库", "可留空；留空时连接后需要在左侧选择具体库"),
        ("SSH 隧道", "可选。填跳板机地址、端口、账号，以及密码或私钥"),
    ],
    widths=[3.6, 12.4],
)

doc.add_heading("4.2 使用 SSH 隧道", level=2)
para(
    "数据库只允许内网访问时，可以通过 SSH 跳板机转发。填写跳板机信息后，"
    "DBShell 会在本机随机开一个端口做 TCP 转发，你不需要手动配置端口映射。"
)
bullet("私钥文件路径优先于密码；私钥有口令时填在「私钥口令」里")
bullet("隧道由程序自动建立和回收，关闭窗口时会一并断开")

doc.add_heading("4.3 编辑、测试与删除连接", level=2)
para("鼠标移到左侧的连接行，右侧出现「…」按钮，点击弹出菜单：")
bullet("编辑连接 —— 修改配置")
bullet("测试连接 —— 验证当前配置是否可用")
bullet("刷新库列表 —— 重新读取数据库列表")
bullet("删除连接 —— 移除该连接（不影响数据库本身）")

note("连接断开或数据库列表过期时，点左侧对象树顶部的刷新图标即可重新加载。", "提示")

page_break()

# ==================== 5 浏览数据库对象 ====================
doc.add_heading("5. 浏览数据库对象", level=1)

doc.add_heading("5.1 对象树", level=2)
para("展开连接后可以看到所有数据库。每个数据库下面固定分四类：")
table(
    ["分类", "说明"],
    [
        ("表", "基础表。名称后面依次是表注释、列数、行数估算"),
        ("视图", "数据库视图"),
        ("函数", "存储函数 / 存储过程"),
        ("触发器", "表上的触发器"),
    ],
    widths=[2.6, 13.4],
)
para(
    "系统库（information_schema、performance_schema、mysql、sys 等）会带一个灰色的 SYS 标记，"
    "排在列表里但不建议改动。"
)

doc.add_heading("5.2 查看表数据", level=2)
para("单击树里的任意一张表，右侧会新开一个标签页，自动执行：")
code_block(["SELECT * FROM `库名`.`表名` LIMIT 200;"])
figure("03-表数据.png", "图 5-1  表数据视图，列名下方显示字段类型")
para(
    "结果区顶部显示行数、列数和耗时。列名下方的小字是字段类型，"
    "方便判断某个值应该怎么处理。右键单元格可以查看完整内容（长文本会弹窗显示）。"
)

doc.add_heading("5.3 表的二级/三级结构", level=2)
para("点表名前的三角可以展开这张表，先看到六个分组，再点分组展开具体内容——和常见数据库客户端的习惯一致：")
table(
    ["分组", "内容", "颜色"],
    [
        ("列", "字段名、类型、主键 / 唯一 / 普通索引标记、注释", "蓝"),
        ("索引", "索引名、唯一标记、包含的字段", "紫"),
        ("约束", "主键、唯一、外键约束及类型", "琥珀"),
        ("外键", "外键名与指向的目标表", "青"),
        ("引用", "哪些表的哪个外键引用了本表（反向）", "玫红"),
        ("触发器", "触发器名与触发时机（BEFORE / AFTER + INSERT 等）", "橙红"),
    ],
    widths=[2.4, 10.6, 3.0],
)
para(
    "六个分组各用一种颜色，数量角标同色浅底，展开后的具体条目也会继承所在分组的色系，"
    "一眼能看出哪几行属于哪一组。数量为 0 的分组会自动淡化，不抢注意力。"
)
figure("17-表三级结构.png", "图 5-2  展开表 → 分组 → 具体条目（三级结构）")
note(
    "以前展开表会直接列出字段，现在多了一层分组。点「列」即可看到字段，"
    "其余分组保持收起，树不会一下子变得很长。",
    "提示",
)

doc.add_heading("5.4 查看表结构", level=2)
para("打开表后，顶部有「数据 / 结构」两个切换按钮。点「结构」可以看到：")
bullet("表属性：引擎、字符集、排序规则、行数、数据大小、索引大小、创建/更新时间、表注释")
bullet("字段列表：序号、名称、类型、可空、默认值、主键、注释")
bullet("索引列表：索引名、字段、唯一性、类型")
bullet("建表语句（DDL）：可折叠，方便复制")
figure("19-结构页改列.png", "图 5-3  表结构视图（双击列即可修改，见第 10 章）")

doc.add_heading("5.5 视图 / 函数 / 触发器", level=2)
para("这三类对象的用法与表一致：单击打开，右键可以查看定义、导出或删除。")
para("右键「编辑」会把对象定义载入 SQL 编辑器，修改后可以再次执行。")

doc.add_heading("5.6 搜索对象", level=2)
para(
    "先在左侧点选一个数据库，然后在搜索框输入关键词。搜索会同时匹配表名、列名和注释，"
    "结果显示在树的下方。"
)
para("搜索结果里，表和字段做了明显区分，不会混在一起：")
bullet("表结果 —— 名称加粗、白底，右侧灰色「表」标签，左边有展开箭头")
bullet("字段结果 —— 整体缩进、左侧蓝色竖条、淡蓝底，格式为「表名 · 字段名」，字段名加粗，后面跟字段类型和右侧蓝色「字段」标签")
para("点击结果直接打开对应的表或表结构；右键可以弹出与树里一致的操作菜单（打开数据、查看结构、设计表、复制表、导入导出等）。")
para("表结果的展开箭头点开后，看到的就是 5.3 节那六个分组，内容与树里完全一致。")
figure("22-搜索结果.png", "图 5-4  搜索结果：表与字段用缩进、色条和标签区分")

page_break()

# ==================== 6 编辑表数据 ====================
doc.add_heading("6. 编辑表数据", level=1)

note(
    "只有「基础表 + 有主键」的结果集才能编辑。视图、没有主键的表、多表 JOIN 的查询结果都会禁用编辑按钮。"
    "这是为了避免改错行。",
    "注意",
)

doc.add_heading("6.1 进入编辑模式", level=2)
para("打开一张表，点击结果区右上角的「编辑」按钮，按钮变为蓝色「编辑中」，单元格就可以双击修改了。")
figure("05-编辑模式.png", "图 6-1  编辑模式（拖动表头可调整列宽）")

doc.add_heading("6.2 修改单元格（暂存 → 保存）", level=2)
rich_para(
    "修改**不会立即写库**，而是先暂存在界面上：改过的单元格会高亮显示，鼠标悬停可以看到「未保存：新值（原值 旧值）」。"
)
para("确认无误后点击工具栏的「保存」才会真正提交。两种退出方式：")
bullet("保存 —— 把暂存的修改提交到数据库")
bullet("撤销 —— 放弃所有暂存修改，数据恢复原样")
para("输入时支持：")
bullet("直接输入新值，按 Enter 确认")
bullet("输入 NULL 并回车，表示把该字段设为 NULL")
bullet("按 Esc 取消这一格的编辑")
note(
    "关闭标签页会丢弃未保存的修改。重要操作前建议先保存。",
    "注意",
)

doc.add_heading("6.3 空值与时间列的自动规则", level=2)
para("保存时，空单元格怎么落库由列属性决定，不用你手动区分：")
table(
    ["情况", "落库结果"],
    [
        ("可空列留空", "写入 NULL"),
        ("非空列留空", "写入空字符串（让约束自己报错，而不是偷偷塞 NULL）"),
        ("时间列留空", "自动填当前时间"),
    ],
    widths=[4.6, 11.4],
)
para(
    "新增行时，所有时间列（DATE / DATETIME / TIMESTAMP）会预填当前时间。"
    "这一点很实用——只有带 DEFAULT CURRENT_TIMESTAMP 的列 MySQL 才会自己填，"
    "其它时间列（比如「完成时间」）不预填就是 NULL。"
)

doc.add_heading("6.4 时间列的日期选择器", level=2)
para("编辑状态下双击时间列，弹出的不是普通输入框，而是系统的日期/时间控件：")
bullet("DATE 列 → 日期选择器")
bullet("DATETIME / TIMESTAMP 列 → 日期 + 时间选择器（精确到秒）")
bullet("PostgreSQL 的 timestamp with/without time zone 同样处理")
para("选完直接回车即可，不必手敲 2026-01-01 10:00:00 这种格式。")
figure("20-时间列控件.png", "图 6-2  时间列弹出日期时间控件")

doc.add_heading("6.5 新增行", level=2)
para("点击工具栏的「添加行」，结果集末尾会出现一行绿色的新行，行号显示为「+」。")
para("双击单元格填写各列的值，全部填好后点「保存」，这一行才会真正插入数据库。")
note("未填写且没有默认值的必填列会导致插入失败，失败原因会显示在提示里，该行会保留以便继续修改。", "提示")
para(
    "如果不小心多加了几行空白行，点行号选中它（支持 Ctrl 多选、Shift 连选），"
    "按钮会变成「移除 N 行」，点一下就直接丢弃草稿——这些行还没进库，不需要标记删除。"
)

doc.add_heading("6.6 删除行", level=2)
para("支持四种选择方式，选中后点「删除行」：")
table(
    ["操作", "效果"],
    [
        ("点击行号", "选中整行"),
        ("Ctrl + 点击行号", "追加/取消单行（多选）"),
        ("Shift + 点击行号", "从上一行连续选到这一行"),
        ("按住行号上下拖动", "实时把选择扩展成区间"),
    ],
    widths=[4.6, 11.4],
)
para(
    "选中后按钮会显示「删除 N 行」。点击后整行会变成半透明红色并加删除线，表示「已标记待删除」，"
    "此时点「保存」才真正执行 DELETE；再点一次「取消删除」或点「撤销」即可恢复。"
)
figure("21-待删除红行.png", "图 6-3  待删除的行：半透明红 + 删除线，保存后才真正删除")

doc.add_heading("6.7 复制选中的行", level=2)
para(
    "先点行号选中若干行，再点「复制」就只复制选中的行；没有选中任何行时，复制整个结果集。"
    "复制出来的内容是制表符分隔的文本，可以直接粘到 Excel 里。"
)

doc.add_heading("6.8 冲突处理（乐观锁）", level=2)
para(
    "保存时，DBShell 会拿你看到的旧值一起参与 WHERE 条件（MySQL 用 <=>，PostgreSQL 用 IS NOT DISTINCT FROM，"
    "这样 NULL 也能正确比较）。如果数据库里的值已经被别人改过，更新会影响 0 行，程序会提示冲突而不是盲目覆盖。"
)
para("遇到冲突时，单元格会保持编辑状态，提示框会说明是「值没变」「被别人改过」还是「行已被删除」。")

page_break()

# ==================== 7 SQL 查询 ====================
doc.add_heading("7. SQL 查询", level=1)

doc.add_heading("7.1 新建查询", level=2)
para(
    "点击「新建查询」（或 Ctrl+T）新开一个标签页。默认数据库会自动跟随左侧选中的库，"
    "如果左侧选中了某张表，则跟随那张表所在的库。"
)
para("工具栏上可以随时切换连接和数据库。")

doc.add_heading("7.2 执行", level=2)
para("三种执行方式，效果一致：")
bullet("点击「运行」按钮")
bullet("按 Ctrl + Enter")
bullet("菜单 → 文件 → 新建查询后手动执行")
note(
    "如果编辑器里有选中的文字，「运行」只执行选中的部分；没有选中才执行整个编辑器内容。"
    "选中一行就只跑一行，选中多行就跑多行，方便调试脚本。",
    "提示",
)
figure("09-查询结果.png", "图 7-1  查询结果（含语法高亮与多语句子页签）")

doc.add_heading("7.3 遇错继续 / 遇错停止", level=2)
para(
    "工具栏上有一个切换按钮，默认是「遇错继续」：脚本里某条语句失败，后面的语句照常执行。"
    "这适合批量脚本——一批 ALTER 里挂了几个，其余的照样要跑。"
)
para("需要严格顺序时（比如迁移脚本），点一下切到「遇错停止」，遇到第一个错误就停下。")

doc.add_heading("7.4 自动提交 / 整体事务", level=2)
para("另一个按钮切换提交方式：")
table(
    ["模式", "行为"],
    [
        ("自动提交（默认）", "每条语句单独提交，失败的语句之前的修改已经生效"),
        ("整体事务", "整个脚本包在一个事务里，任何一条失败就全部回滚"),
    ],
    widths=[4.2, 11.8],
)
note(
    "MySQL 的 DDL（CREATE / ALTER / DROP / TRUNCATE）会隐式提交，即使在「整体事务」模式下也无法回滚。"
    "界面上会明确提示这一点。PostgreSQL 的 DDL 是事务性的，可以整体回滚。",
    "注意",
)
para("如果脚本里自己写了 BEGIN / COMMIT，程序不会重复包裹，只给一句提示。")

doc.add_heading("7.5 失败汇总", level=2)
para(
    "「遇错继续」时，所有失败的语句会汇总到结果区最右侧的红色「失败 N」页签里。"
    "点开可以看到每一条失败语句的：第几条、错误码、中文原因、原始错误信息、以及那条 SQL 原文。"
)
figure("10-失败汇总.png", "图 7-2  失败汇总页")

doc.add_heading("7.6 大结果集", level=2)
para(
    "默认一次最多返回 5000 行（可通过配置调整）。读取采用流式方式，边读边显示，"
    "不会把整个结果集一次性加载到内存。超过上限时结果区会提示加 LIMIT 或改用导出。"
)
note("结果区使用虚拟滚动，几万行的结果仍然可以流畅滚动，不会卡死界面。", "提示")

page_break()

# ==================== 8 排序与标签页 ====================
doc.add_heading("8. 排序与标签页", level=1)

doc.add_heading("8.1 结果集排序", level=2)
para("点击结果区的任意列名，会弹出排序菜单：")
figure("06-列排序菜单.png", "图 8-1  点击列名弹出排序菜单")
table(
    ["菜单项", "说明"],
    [
        ("升序排序", "按该列从小到大 / 从 A 到 Z 排序"),
        ("降序排序", "按该列从大到小 / 从 Z 到 A 排序"),
        ("移除排序", "恢复查询返回的原始顺序（未排序时该菜单项置灰）"),
    ],
    widths=[3.4, 12.6],
)
para("排序生效后，列名会加上浅蓝底色，并在右侧显示 ▲（升序）或 ▼（降序）标记。")
para("排序规则：")
bullet("NULL 和空值恒定排在最后，不区分升降序")
bullet("纯数字的字符串按数值比较（'10' 大于 '9'，而不是按字符比较）")
bullet("文本按本地化规则比较，中文可以正确排序")
note(
    "这是「客户端排序」：只在已经加载到界面的行里排序，不会重新执行 SQL，所以是瞬时的。"
    "如果要对整张表排序，请在 SQL 里写 ORDER BY。",
    "提示",
)

doc.add_heading("8.2 标签页管理", level=2)
para("每个打开的表、每条查询都是一个标签页。")
bullet("拖动标签可以左右移动位置，拖动过程中实时换位")
bullet("中键点击标签可以直接关闭")
bullet("标签栏最右侧的 × 按钮一次性关闭全部标签")
bullet("标签过多时标签栏可以横向滚动，关闭按钮固定在右侧不会跟着滚走")

page_break()

# ==================== 9 表与库级操作 ====================
doc.add_heading("9. 表与库级操作", level=1)

doc.add_heading("9.1 右键菜单入口", level=2)
para("大部分管理操作都在右键菜单里。在对象树里右键不同的节点，出现的菜单项不同：")
figure("07-表右键菜单.png", "图 9-1  表的右键菜单")

table(
    ["右键对象", "可用操作"],
    [
        ("连接", "新建数据库、用户管理、刷新库列表、编辑连接、测试连接、删除连接"),
        ("数据库", "刷新、新建表、新建数据库、导出为 SQL 脚本、导入 SQL 脚本、删除数据库"),
        ("表", "打开数据、查看结构、设计表、复制表、导出、导入、清空表、删除表"),
        ("视图", "打开、导出、查看定义、删除"),
        ("函数 / 触发器", "查看定义、编辑、删除"),
        ("分类节点（表/视图/函数/触发器）", "新建对象、刷新该分类"),
    ],
    widths=[4.2, 11.8],
)

doc.add_heading("9.2 设计表", level=2)
para("右键表 →「设计表」，打开表设计器。可以：")
bullet("增删字段、修改字段名/类型/长度/是否可空/默认值/注释")
bullet("修改表注释")
bullet("在底部实时预览将要执行的 DDL")
para("点「执行」前可以先看预览语句；执行后会提示影响了几条语句。")
note("主键的增删改在界面上不支持（涉及数据重排，风险较高），需要通过 SQL 完成。", "提示")

doc.add_heading("9.3 复制表", level=2)
para("右键表 →「复制表」，填写新表名，可选择是否同时复制数据。结构和索引会一起带过去。")

doc.add_heading("9.4 清空表", level=2)
para(
    "右键表 →「清空表」，会执行 TRUNCATE。确认框里会显示当前行数，"
    "取消不会产生任何影响。清空后会自动刷新行数统计。"
)

doc.add_heading("9.5 新建与删除数据库", level=2)
figure("08-数据库右键菜单.png", "图 9-2  数据库的右键菜单")
para("在数据库上右键 →「新建数据库」：")
bullet("MySQL：可以指定字符集（默认 utf8mb4）和排序规则")
bullet("PostgreSQL：可以指定编码和 Collation")
rich_para("删除数据库需要**手动输入完整库名**才能确认，防止误删。库里的所有对象会一并删除，不可恢复。")

doc.add_heading("9.6 删除对象", level=2)
para("右键要删除的对象 →「删除」。确认框会显示对象类型和名称，删除后对象树自动刷新。")
note("PostgreSQL 的触发器绑定在表上，需要用 DROP TRIGGER ... ON 表名 删除，界面会给出对应提示。", "提示")

page_break()

page_break()

# ==================== 10 表结构设计 ====================
doc.add_heading("10. 表结构设计（列与索引）", level=1)
para(
    "这一章讲两种「改结构」的方式：在结构页里就地改单个列（快），"
    "以及用索引设计器调整索引（细）。整表级别的建表 / 改表见 9.2「设计表」。"
)

doc.add_heading("10.1 就地修改列", level=2)
para("打开表 → 切到「结构」→ 双击任意一列，弹出列编辑器。可以改：")
bullet("列名")
bullet("数据类型（例如 varchar(64)、decimal(10,2)）")
bullet("默认值（留空表示无默认值）")
bullet("注释")
bullet("是否允许为空（NULL）")
para("改的时候底部会实时显示将执行的 SQL，例如：")
code_block([
    "ALTER TABLE `shop_demo`.`products`",
    "  CHANGE COLUMN `price` `price` decimal(10,2) NULL",
    "  DEFAULT 9.99 COMMENT '改过的价格';",
])
para("确认无误点「执行修改」即可。主键列和自增列的属性会原样保留，界面上会有一行说明提示。")
figure("19-结构页改列.png", "图 10-1  结构页双击列即可修改，底部实时预览 SQL")
note(
    "只改一列时，其余列的定义会原样带回，所以不会误删别的列属性；"
    "表注释也会原样保留，不会被清空。",
    "提示",
)

doc.add_heading("10.2 索引设计器", level=2)
para("有两个入口都能打开索引设计器：")
bullet("左侧对象树 → 展开表 → 索引 → 双击某个索引")
bullet("表 → 结构页 → 索引列表里双击某一行")
para("打开后左边列出这张表的全部索引，右边是属性表单，底部实时显示要执行的 SQL。")
figure("18-索引设计器.png", "图 10-2  索引设计器：左侧索引列表，右侧字段逐行编辑")

doc.add_heading("10.3 按字段设置排序顺序", level=2)
para("字段不是一个文本框，而是逐行编辑的表格，每行三列：")
table(
    ["列", "说明"],
    [
        ("名", "字段名，输入时有下拉提示列出本表的列"),
        ("子部分", "前缀长度。留空表示整列；填 20 就变成 note(20) 这类前缀索引"),
        ("排序顺序", "ASC（升序）或 DESC（降序），每个字段可以单独选"),
    ],
    widths=[3.0, 13.0],
)
para("底部四个按钮：")
table(
    ["按钮", "作用"],
    [
        ("↑ 上移", "把选中的字段往上挪一位"),
        ("↓ 下移", "把选中的字段往下挪一位"),
        ("+ 添加字段", "在末尾加一个字段行"),
        ("− 删除字段", "删掉选中的字段行"),
    ],
    widths=[4.0, 12.0],
)
para("字段顺序很重要——联合索引遵守最左前缀原则，顺序不同效果完全不同，所以 ↑ ↓ 是真的在调整索引列顺序。")
para("混用 ASC / DESC 生成的 SQL 形如：")
code_block([
    "ALTER TABLE `shop_demo`.`products`",
    "  ADD INDEX `idx_stock_name` (`stock`, `name` DESC) COMMENT '库存与名称';",
])
note(
    "真正的降序索引需要 MySQL 8.0 及以上。5.7 上语法能通过，但 DESC 会被忽略。",
    "注意",
)

doc.add_heading("10.4 新建 / 修改 / 删除索引", level=2)
para("新建：点左下「新建索引」，会自动生成一个名字，填好字段后点「执行修改」。")
para("修改：选中索引后直接改属性。索引名改了也没关系——DBShell 会用原名 DROP、再用新名 ADD。")
para("删除：点「删除选中」，该索引会进入「待删除」状态并列在左侧下方，执行前取消掉还能反悔。")
para(
    "只有真正改动过的索引才会进入 SQL，「执行修改」旁的计数会显示「N 处待执行」；"
    "没有改动时按钮是禁用的，不会产生空操作。"
)
note(
    "索引名和列名只接受字母、数字、下划线、$ 和中文，其它字符会被直接拒绝，"
    "避免把用户输入拼进 SQL 造成注入。",
    "注意",
)

# ==================== 11 数据的导入与导出 ====================
doc.add_heading("11. 数据的导入与导出", level=1)

doc.add_heading("11.1 导出单张表", level=2)
para("右键表 →「导出」，打开导出向导：")
figure("16-导出向导.png", "图 11-1  单表导出向导")
table(
    ["格式", "说明"],
    [
        ("CSV", "逗号分隔，Excel 可直接打开；可选是否带表头、分隔符"),
        ("TXT", "制表符分隔"),
        ("SQL", "生成 INSERT 语句，可再导入其他库"),
        ("JSON", "每行一个对象的 JSON 数组"),
        ("XML", "带字段名的结构化 XML"),
        ("HTML", "带样式的表格网页"),
        ("XLSX", "真正的 Excel 文件（单文件上限 10 万行）"),
    ],
    widths=[2.6, 13.4],
)
para("导出采用流式写出：百万行的表也不会把内存撑满。可以附加 WHERE 条件或限制行数。")

doc.add_heading("11.2 导入到单张表", level=2)
para(
    "右键表 →「导入」，选择文件，向导会自动识别分隔符和表头，"
    "并让你把文件列映射到表字段。导入前会校验列类型，失败的行会给出原因。"
)

doc.add_heading("11.3 整库导出（备份）", level=2)
para("右键数据库 →「导出为 SQL 脚本」，会把整个库导出成一个 .sql 文件，内容包括：")
bullet("建库语句（MySQL）或提示信息（PostgreSQL）")
bullet("每张表的 DROP + CREATE TABLE")
bullet("全部数据（按每批 500 行生成 INSERT）")
bullet("视图、函数 / 存储过程、触发器")
para("文件可以直接用 mysql / psql 命令行导入，也可以用本软件的整库导入功能还原。")
note(
    "导出不会包含：用户与权限、MySQL 的 EVENT、以及外键依赖顺序处理。"
    "表之间互相引用外键时，建议恢复时先关闭外键检查。",
    "注意",
)

doc.add_heading("11.4 整库导入（还原）", level=2)
para("右键数据库 →「导入 SQL 脚本」，选择一个 .sql 文件即可还原。")
bullet("脚本按语句逐条执行，支持 DELIMITER、注释、存储过程和触发器定义")
bullet("默认「遇错继续」，执行完会列出失败的语句及其原因")
bullet("脚本里自带 CREATE DATABASE / USE 时，目标数据库一栏可以留空")
note(
    "还原前请确认目标库是要覆盖的库——脚本里的 DROP TABLE 会删掉同名表。建议先在测试库验证。",
    "警告",
)

page_break()

# ==================== 12 用户管理 ====================
doc.add_heading("12. 用户管理", level=1)

doc.add_heading("12.1 打开", level=2)
para("点击顶部工具栏的「用户管理」按钮（或右键连接 →「用户管理」）。")
figure("11-用户管理列表.png", "图 12-1  用户列表")
para("列表显示：用户名、主机、是否超级用户、是否设置密码、每小时查询数、每小时更新数、最大连接数。")
para("双击任意一行，或点击「编辑」/「权限」按钮，进入编辑界面。编辑界面有 5 个页签。")

doc.add_heading("12.2 常规", level=2)
figure("12-用户管理-常规.png", "图 12-2  常规页签")
table(
    ["字段", "说明"],
    [
        ("用户名", "登录账号名。编辑已有用户时修改此项会重命名账号"),
        ("主机", "MySQL 特有。localhost 只能本机登录，% 表示任意来源"),
        ("加密插件", "MySQL 身份验证插件，一般用 caching_sha2_password"),
        ("密码 / 确认密码", "右侧眼睛图标可切换明文显示；编辑时留空表示不修改密码"),
        ("密码过期策略", "DEFAULT 跟随全局设置 / NEVER 永不过期 / 按天数过期"),
        ("锁定账号", "勾选后该账号无法登录（ACCOUNT LOCK）"),
    ],
    widths=[3.6, 12.4],
)

doc.add_heading("12.3 高级", level=2)
para("服务器端资源限制，超过阈值时新连接或查询会被拒绝：")
bullet("每小时查询数（MAX_QUERIES_PER_HOUR）")
bullet("每小时更新数（MAX_UPDATES_PER_HOUR）")
bullet("每小时连接数（MAX_CONNECTIONS_PER_HOUR）")
bullet("最大用户连接数（MAX_USER_CONNECTIONS）")
para("填 0 表示不做限制（PostgreSQL 里填 -1）。")

doc.add_heading("12.4 服务器权限", level=2)
figure("13-用户管理-服务器权限.png", "图 12-3  服务器权限页签")
para(
    "服务器级权限作用于 `*.*`（所有库的所有表）。列表里是 MySQL 支持的全部权限，"
    "包括 MySQL 8 的动态权限（如 AUDIT_ADMIN、BACKUP_ADMIN）。"
)
bullet("已勾选的权限自动排在最前面，方便确认")
bullet("「全选」「清空」可以快速设置")
bullet("保存时会先执行 REVOKE ALL，再按勾选重新 GRANT")
note(
    "注意：保存会重置该账号的全部服务器权限。如果只想去掉某一项，先确认其他项都已勾选，"
    "否则未勾选的权限会被收回。",
    "警告",
)

doc.add_heading("12.5 库级权限", level=2)
figure("14-用户管理-库级权限.png", "图 12-4  库级权限页签")
para("需要「只给某几个库授权」时用这一页。输入库名回车添加一行，然后在对应权限列打勾。")
para(
    "服务器权限已经覆盖所有库；这里的配置用于收窄范围，或者给同一个账号在不同库上不同权限。"
    "例如：A 库只读、B 库可写。"
)

doc.add_heading("12.6 SQL 预览", level=2)
figure("15-用户管理-SQL预览.png", "图 12-5  SQL 预览页签")
para(
    "保存前先看这一页，确认将要执行的语句是否符合预期。预览和实际执行使用同一套生成逻辑，"
    "所以看到什么就会执行什么。"
)

doc.add_heading("12.7 删除用户", level=2)
para("在列表里点「删除」，需要手动输入完整用户名才能确认。删除后该账号立即失效。")

note(
    "PostgreSQL 的「用户」其实是角色，没有主机和加密插件的概念。"
    "界面会自动切换成角色属性（LOGIN / SUPERUSER / CREATEDB / CREATEROLE / REPLICATION / BYPASSRLS）"
    "和数据库级权限（CONNECT / CREATE / TEMPORARY）。",
    "提示",
)

page_break()

page_break()

# ==================== 13 SQL 历史与操作审计 ====================
doc.add_heading("13. SQL 历史与操作审计", level=1)
para(
    "这两个面板记录「你做过什么」，出问题时用来回溯。数据都保存在本机数据目录里，"
    "不上传任何服务器。"
)

doc.add_heading("13.1 SQL 历史", level=2)
para("顶部工具栏点「SQL 历史」打开。每条记录包含：时间、类型、数据库、SQL 原文、耗时、状态。")
figure("23-SQL历史.png", "图 13-1  SQL 历史：时间范围 + 类型筛选")
para("筛选方式：")
bullet("时间范围：今天 / 近 1 小时 / 近 24 小时 / 近 7 天 / 近 30 天 / 全部 / 自选日期")
bullet("自选日期：点蓝色「自选日期」按钮，弹出双月日历，选起止日期；选好后按钮变实心蓝，右侧 × 可一键清除")
bullet("类型：增 / 删 / 改 / 查 / 结构 / 其它，可多选，选中的按钮会变色")
para("每条记录右侧有两个按钮：「展开」看完整 SQL，「载入」把这条 SQL 塞进编辑器直接改。")
para("面板顶部显示记录文件的完整路径，点「复制路径」可以复制出来。")
note("历史最多保留 3000 条，超出后自动丢弃最旧的。", "提示")

doc.add_heading("13.2 操作审计", level=2)
para("顶部工具栏点「操作审计」打开。审计专门记录「增、删、改」三类会改数据的操作，用来避免误删。")
figure("24-操作审计.png", "图 13-2  操作审计：谁在什么时候改了哪张表")
para("每条记录包含：时间、操作类型、数据库、表名、影响行数、涉及的主键值。")
para("删除类记录会带上被删行的主键，点记录右侧的按钮可以直接生成一条回查 SQL，把删掉的数据找回来：")
code_block(["SELECT * FROM `shop_demo`.`products` WHERE `id` = 4;"])
para("筛选方式与 SQL 历史一致，也有自选日期和类型多选。")
note("审计日志最多保留 20000 条，文件位置显示在面板顶部。", "提示")

page_break()

# ==================== 14 诊断与回滚 ====================
doc.add_heading("14. 诊断与回滚", level=1)
para(
    "顶部工具栏点「诊断」打开，里面分四个页签。四个页签的数据在打开时就会全部加载，"
    "切过去不用等。页签右侧可以切换要诊断的数据库。"
)

doc.add_heading("14.1 慢 SQL", level=2)
para("列出 mysql.slow_log 里超过阈值的语句，按耗时倒序。可以调「阈值」秒数过滤。")
figure("25-诊断-慢SQL.png", "图 14-1  慢 SQL：阈值可调，工具条上直接有开关")
para("这一页把开关做进了界面，不用自己去敲 SET 语句：")
table(
    ["控件", "作用"],
    [
        ("慢查询日志 开关", "执行 SET GLOBAL slow_query_log = ON/OFF"),
        ("写入表 按钮", "执行 SET GLOBAL log_output = 'FILE,TABLE'，让日志写进表里才能查"),
        ("阈值 输入框", "调整 long_query_time"),
    ],
    widths=[4.2, 11.8],
)
note(
    "改完这些变量后，DBShell 会自动重建连接池。因为 long_query_time 是会话级变量，"
    "旧连接还停在原来的阈值上，不重建的话新设置看起来「不生效」。",
    "提示",
)

doc.add_heading("14.2 锁与事务", level=2)
para("分三块：长事务（information_schema.INNODB_TRX）、活动会话（PROCESSLIST）、锁等待。")
para("活动会话每行右侧有「终止」按钮，点一下就是 KILL 掉那个会话。")
figure("26-诊断-锁与事务.png", "图 14-2  锁与事务：工具条第二行是 InnoDB 设置")
para("工具条第二行提供两个能运行时调整的 InnoDB 变量：")
bullet("死锁写日志 —— 对应 innodb_print_all_deadlocks，开启后死锁会写进错误日志，方便排查")
bullet("锁等待超时 —— 对应 innodb_lock_wait_timeout，单位秒，默认 50")
note(
    "锁信息本身是只读查询，没有「开关」这回事。有些服务器缺 PROCESS 权限读不到会话列表，"
    "这时工具条上会出现橙色小字说明缺了哪块，其余内容照常显示。",
    "提示",
)

doc.add_heading("14.3 binlog", level=2)
para("显示当前实例的 binlog 状态：格式（ROW / STATEMENT）、row_image、保留时长、文件列表。")
para("点某个文件可以查看里面的事件（表、操作类型、时间）。")
figure("27-诊断-binlog.png", "图 14-3  binlog：状态 + 文件列表")
note(
    "binlog 是启动参数，运行时无法开启——执行 SET GLOBAL log_bin = ON 会直接报 "
    "Variable 'log_bin' is a read only variable。必须改 my.cnf 加 log-bin=mysql-bin 再重启实例。"
    "所以这一页没有开关，只有状态和一份可复制的配置片段。",
    "注意",
)

doc.add_heading("14.4 自动回滚", level=2)
para(
    "选一个 binlog 文件和时间范围，DBShell 会解析里面的行事件，生成「回到该时刻之前」的逆向 SQL："
    "把新增的删掉、把删除的插回来、把修改的改回去。"
)
figure("28-自动回滚.png", "图 14-4  自动回滚：选文件 + 时间范围，生成逆向 SQL")
para("生成时按主键归并净效果，所以不会出现「先插入再删除」这种自相矛盾的语句：")
table(
    ["binlog 里看到的", "生成的逆向操作"],
    [
        ("原来没有 → 后来有了（INSERT）", "DELETE"),
        ("原来有 → 后来没了（DELETE）", "INSERT 回来"),
        ("原来是 A → 后来是 B（UPDATE）", "UPDATE 回 A"),
        ("原来有 → 后来还是那个值", "跳过"),
    ],
    widths=[7.0, 9.0],
)
para("执行时整体包在一个事务里，任何一条失败就全部撤销，不会改一半。")
note(
    "回滚只能还原数据（DML），还原不了表结构变更（DDL）。"
    "另外需要服务器上有 mysqlbinlog 命令，且 binlog_format 必须是 ROW。",
    "注意",
)

page_break()

# ==================== 15 设置 ====================
doc.add_heading("15. 设置", level=1)
para("顶部菜单「视图 → 设置」（快捷键 Ctrl+,）打开设置对话框。左侧是分类，右侧是对应内容。")
figure("29-设置.png", "图 15-1  设置：数据文件存放位置")

doc.add_heading("15.1 数据文件存放位置", level=2)
para("默认放在软件安装目录下的 DBdata，这是「绿色便携」的做法——整个目录拷走，配置跟着走。")
para("要换位置：")
numbered("点「选择目录」，选一个新文件夹")
numbered("点「保存」，界面会提示「数据位置已修改，重启应用后生效」")
numbered("点「立即重启」，软件会自动重启并切到新目录")
para("面板上会显示三行信息，方便核对：")
table(
    ["项目", "含义"],
    [
        ("实际使用", "当前进程真正在用的目录"),
        ("默认位置", "安装目录下的 DBdata（不可写时退回用户目录）"),
        ("配置文件", "记录自定义位置的那个 json 文件"),
    ],
    widths=[3.4, 12.6],
)
note(
    "换目录不会自动搬运旧文件。需要的话手动把 connections.json、key.bin、"
    "sql-history.json、audit-log.json 复制到新目录。",
    "注意",
)
para("点「恢复默认位置」可以回到安装目录下的 DBdata。")

doc.add_heading("15.2 关于", level=2)
para("「关于」页显示版本号、Electron / Chromium / Node 版本，排查问题时有用。")

# ==================== 16 常见问题 ====================
doc.add_heading("16. 常见问题", level=1)

faqs = [
    (
        "展开表只看到「列 / 索引 / 约束…」六个分组，看不到字段",
        "这是本版改成三级结构的缘故：展开表先显示分组，再点「列」才列出字段。"
        "其余分组保持收起，树不会一下子变得很长。",
    ),
    (
        "双击索引没反应",
        "确认是双击在「索引」分组下的具体索引名上，而不是分组标题。"
        "索引设计器目前只对 MySQL 开放。",
    ),
    (
        "索引选了 DESC，但表结构里还是 ASC",
        "真正的降序索引需要 MySQL 8.0 及以上。5.7 上语法能通过，但 DESC 会被数据库忽略。",
    ),
    (
        "慢 SQL 页面提示「只写入了文件」",
        "说明 log_output 是 FILE，日志没写进 mysql.slow_log 表，界面查不到。"
        "点工具条上的「写入表」按钮即可改成 FILE,TABLE。",
    ),
    (
        "改了 long_query_time 但慢查询还是按旧阈值记录",
        "它是会话级变量，改 GLOBAL 只对新连接生效。DBShell 改完会自动重建连接池，"
        "如果你在其他客户端改的，需要断开重连。",
    ),
    (
        "binlog 页没有开关",
        "binlog 是只读启动参数，运行时无法开启——执行 SET GLOBAL log_bin = ON 会直接报错。"
        "需要改 my.cnf 加 log-bin=mysql-bin 再重启实例。界面上提供了可复制的配置片段。",
    ),
    (
        "自动回滚提示找不到 mysqlbinlog",
        "回滚依赖服务器上的 mysqlbinlog 命令。Linux 一般随 MySQL 服务端自带，"
        "Windows 需要把 MySQL 的 bin 目录加入 PATH。",
    ),
    (
        "改了数据目录，重启后还是老位置",
        "确认点的是设置面板里的「立即重启」，而不是自己手动关闭再打开。"
        "另外新目录是空的属于正常现象——换目录不会自动搬运旧文件。",
    ),
    (
        "启动时提示「此应用无法在你的电脑上运行」",
        "系统版本低于 Windows 7，或安装的是 32 位系统。本软件需要 64 位的 Windows 7 / Server 2012 R2 及以上。"
        "Windows XP 不受支持（Chromium 内核早已停止支持 XP）。",
    ),
    (
        "双击安装包没反应，或有杀毒软件告警",
        "安装包未做代码签名，部分杀毒软件会误报。可以把安装目录加入白名单，或换用便携版。",
    ),
    (
        "连接数据库报「Access denied」",
        "检查用户名、密码、主机是否正确。MySQL 的 localhost 和 127.0.0.1 有时被视为不同来源，"
        "账号的 host 权限要匹配。另外确认该账号允许从你的机器 IP 登录。",
    ),
    (
        "「编辑」按钮是灰的",
        "只有「基础表 + 有主键」的结果集才能编辑。视图、多表 JOIN、没有主键的表都会禁用编辑。",
    ),
    (
        "改完数据忘了点保存就关了标签页",
        "未保存的修改会丢失。修改后结果区会显示「待保存」提示，注意顶部按钮状态。",
    ),
    (
        "保存时提示「更新未生效」或「冲突」",
        "说明数据库里的值在你编辑期间被别人改了。程序用旧值做乐观锁校验，不会盲目覆盖。"
        "可以关闭提示重新查询后再改。",
    ),
    (
        "执行脚本后部分语句失败",
        "默认是「遇错继续」模式，失败的语句会汇总到「失败 N」页签。点开可以看到每一条的错误原因和 SQL。",
    ),
    (
        "整库导出后还原，提示表不存在",
        "MySQL 的导出脚本开头会带 CREATE DATABASE 和 USE。如果是 PostgreSQL，需要先手动建好目标库，"
        "脚本里不会自动创建。",
    ),
    (
        "大数据量查询很慢或提示超出上限",
        "默认单次最多返回 5000 行。建议加 LIMIT，或改用导出功能（流式写出，不受此限制）。",
    ),
    (
        "密码忘记了配置在哪里",
        "配置保存在 %APPDATA%\\DBShell\\dbshell-data\\connections.json，密码经过 AES-256-GCM 加密。"
        "换电脑复制该目录后，需要用原数据库密码重新登录一次。",
    ),
]
for i, (q, a) in enumerate(faqs, 1):
    p = doc.add_paragraph()
    p.paragraph_format.space_before = Pt(8)
    p.paragraph_format.space_after = Pt(2)
    run = p.add_run(f"Q{i}.  {q}")
    set_run_font(run, size=10.5, bold=True, color=ACCENT)
    p = doc.add_paragraph()
    p.paragraph_format.left_indent = Cm(0.5)
    p.paragraph_format.space_after = Pt(4)
    run = p.add_run(a)
    set_run_font(run, size=10)

page_break()

# ==================== 17 附录 ====================
doc.add_heading("17. 附录", level=1)

doc.add_heading("17.1 快捷键", level=2)
table(
    ["快捷键", "功能"],
    [
        ("Ctrl + Enter", "执行当前编辑器内容（有选区时只执行选区）"),
        ("Ctrl + N", "新建连接"),
        ("Ctrl + T", "新建查询"),
        ("Ctrl + A", "在编辑器中全选"),
        ("Ctrl + 点击行号", "多选行"),
        ("Shift + 点击行号", "连续选择行"),
        ("Enter", "在单元格编辑中确认修改"),
        ("Esc", "取消单元格编辑 / 关闭弹窗"),
        ("中键点击标签", "关闭该标签页"),
    ],
    widths=[4.4, 11.6],
)

doc.add_heading("17.2 数据库对象支持情况", level=2)
table(
    ["对象 / 操作", "MySQL", "PostgreSQL"],
    [
        ("表 / 视图 / 函数 / 触发器 浏览", "支持", "支持"),
        ("表数据编辑（需主键）", "支持", "支持"),
        ("设计表（建表 / 改表）", "支持", "支持"),
        ("复制表", "支持", "支持"),
        ("清空表", "支持", "支持（可选重启自增、级联）"),
        ("新建 / 删除数据库", "支持", "支持"),
        ("整库导出 / 导入", "支持", "支持"),
        ("用户管理", "支持（账号@主机）", "支持（角色）"),
        ("SSH 隧道", "支持", "支持"),
    ],
    widths=[6.2, 5.0, 5.0],
)

doc.add_heading("17.3 已知限制", level=2)
bullet("不支持 Windows XP —— Chromium 内核从 Chrome 50 起就不再支持 XP")
bullet("MySQL 的 DDL 无法通过「整体事务」回滚（数据库本身的限制，界面会提示）")
bullet("表设计器不支持修改主键，需要用 SQL 完成；索引设计器里主键只能改字段，不能改名")
bullet("索引设计器的 HASH / FULLTEXT / SPATIAL 取决于存储引擎，InnoDB 只支持 BTREE")
bullet("binlog 无法在运行时开启，自动回滚要求服务器上装了 mysqlbinlog 且格式为 ROW")
bullet("PostgreSQL 的代码路径已实现，但未在真实 PG 实例上做完整回归验证；索引设计器目前只对 MySQL 开放")
bullet("一次保存内的多条修改不是原子事务，某条失败不影响其他条")
bullet("安装包未做代码签名，首次运行会有系统提示")

doc.add_heading("17.4 反馈与建议", level=2)
para("使用中遇到问题，请记录以下信息以便定位：")
bullet("操作步骤（点了哪里、执行了什么 SQL）")
bullet("界面上的错误提示原文（或截图）")
bullet("菜单 → 帮助 → 关于 DBShell 里的版本信息")

add_page_number_footer()
doc.save(OUT)
print("已生成:", OUT)
print("段落数:", len(doc.paragraphs), " 表格数:", len(doc.tables))