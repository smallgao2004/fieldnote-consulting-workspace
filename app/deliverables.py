"""Generate editable four-slide PPTX files using native PowerPoint Open XML shapes."""

from __future__ import annotations

import html
import json
import re
import zipfile
from pathlib import Path
from xml.sax.saxutils import escape

from analysis import comparable_market_pair, assess


ROOT = Path(__file__).parent
SW, SH = 12192000, 6858000  # 13.333 by 7.5 inches, 16:9
SCALE = 914400
INK, GREEN, MINT, CREAM = "24332D", "376A51", "EAF0EA", "F6F5F0"
MUTED, LINE, RED, GOLD = "737B73", "DDE2DB", "B4574D", "B18341"
BASE = "http://schemas.openxmlformats.org/drawingml/2006/main"
PRESENTATION = "http://schemas.openxmlformats.org/presentationml/2006/main"


def esc(value) -> str:
    return escape(str(value), {"\"": "&quot;"})


def yuan_millions(value: int) -> int:
    return round(value / 1_000_000)


def money(value: int) -> str:
    sign = "+" if value > 0 else "−" if value < 0 else ""
    amount = f"{abs(value) / 10_000:,.4f}".rstrip("0").rstrip(".")
    return f"{sign}{amount} 万元"


def shape(identifier: int, x: float, y: float, w: float, h: float, text: str = "", *, size: float = 11, color: str = INK, fill: str = "FFFFFF", fill_opacity: int | None = None, bold: bool = False, align: str = "l", valign: str = "ctr", rounded: bool = False, font: str = "Microsoft YaHei", margin: int = 80, italic: bool = False, latin_font: str = "Arial", wrap: str = "square", border: bool = True) -> str:
    x1, y1, w1, h1 = [round(n * SCALE) for n in (x, y, w, h)]
    lines = str(text).split("\n")
    paras = []
    for line in lines:
        content = esc(line) if line else " "
        paras.append(f'<a:p><a:pPr algn="{align}"/><a:r><a:rPr lang="zh-CN" sz="{round(size*100)}" b="{1 if bold else 0}" i="{1 if italic else 0}" dirty="0"><a:solidFill><a:srgbClr val="{color}"/></a:solidFill><a:latin typeface="{latin_font}"/><a:ea typeface="{font}"/></a:rPr><a:t xml:space="preserve">{content}</a:t></a:r><a:endParaRPr lang="zh-CN" sz="{round(size*100)}"/></a:p>')
    geom = "roundRect" if rounded else "rect"
    fill_xml = '<a:noFill/>' if fill == "none" else f'<a:solidFill><a:srgbClr val="{fill}"/></a:solidFill>'
    line_xml = '<a:ln><a:noFill/></a:ln>' if fill == "none" or not border else f'<a:ln w="7620"><a:solidFill><a:srgbClr val="{LINE if fill in (CREAM, MINT) else fill}"/></a:solidFill></a:ln>'
    return f'<p:sp><p:nvSpPr><p:cNvPr id="{identifier}" name="Editable element {identifier}"/><p:cNvSpPr/><p:nvPr/></p:nvSpPr><p:spPr><a:xfrm><a:off x="{x1}" y="{y1}"/><a:ext cx="{w1}" cy="{h1}"/></a:xfrm><a:prstGeom prst="{geom}"><a:avLst/></a:prstGeom>{fill_xml}{line_xml}</p:spPr><p:txBody><a:bodyPr wrap="{wrap}" lIns="{margin*100}" rIns="{margin*100}" tIns="{margin*60}" bIns="{margin*60}" anchor="{valign}"/><a:lstStyle/>{''.join(paras)}</p:txBody></p:sp>'


def base_shape_tree(content: str, background: str = "FFFFFF") -> str:
    return f'<p:sld xmlns:a="{BASE}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="{PRESENTATION}"><p:cSld><p:bg><p:bgPr><a:solidFill><a:srgbClr val="{background}"/></a:solidFill><a:effectLst/></p:bgPr></p:bg><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr>{content}</p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sld>'


def add(slide: list[str], *args, **kwargs) -> None:
    slide.append(shape(len(slide) + 2, *args, **kwargs))


def footer(slide: list[str], page: int, source: str) -> None:
    add(slide, .62, 7.08, 12.05, .25, source, size=7, color=MUTED, valign="ctr")
    add(slide, 12.68, 7.08, .3, .25, f"{page} / 4", size=8, color=MUTED, align="r")


def head(slide: list[str], section: str, title: str, subtitle: str) -> None:
    add(slide, .62, .28, 6, .22, f"FIELDNOTE   /   {section}", size=8, color=GREEN, bold=True)
    add(slide, .62, .66, 12.0, .56, title, size=25, color=INK, bold=True, valign="ctr")
    add(slide, .62, 1.24, 12.0, .42, subtitle, size=10.5, color=MUTED, valign="ctr")
    add(slide, .62, 1.76, 12.05, .012, "", fill=LINE)


def make_slides(data: dict, result: dict, blank: bool = False) -> list[list[str]]:
    if blank:
        labels = ["预算建议与成立条件", "市场证据与口径", "情景测算与盈亏平衡", "立项前核实的问题"]
        result_slides = []
        for i, title in enumerate(labels):
            parts: list[str] = []
            head(parts, f"客户汇报模板 · 第 {i+1} 页", title, "按客户指定四页结构填写本页结论、证据、测算与行动事项")
            add(parts, .8, 2.2, 11.6, .9, "在此填写经过核验的分析与结果", size=18, color=MUTED, fill=CREAM, rounded=True, align="ctr")
            for j in range(3):
                add(parts, .85, 3.45 + j * .75, 11.5, .48, f"{j+1}　可编辑内容占位符", size=11, color=MUTED, fill="FFFFFF", rounded=True)
            footer(parts, i+1, "基础四页模板 · 文字与图形均为可编辑元素")
            result_slides.append(parts)
        return result_slides
    a = result
    cards = data["market_cards"]
    assumptions = data["assumptions"]
    cost = a["one_time_cost_yuan"]
    contribution = a["contribution_per_unit_yuan"]
    sales = a["sales_units"]
    be = a["break_even_units"]
    net = a["net_contribution_yuan"]
    baseline_net = assess(assumptions["expected_incremental_units"],cost,contribution,data.get("model"))["net_contribution_yuan"]
    downside_net = assess(assumptions["downside_incremental_units"],cost,contribution,data.get("model"))["net_contribution_yuan"]
    slides: list[list[str]] = []
    s: list[str] = []
    head(s, "预算建议", f"{a['recommendation']}：先验证需求，再批准 {cost/100_000_000:.1f} 亿元改款预算", f"关键财务条件是上市后三年累计增量销量是否达到 {be:,} 辆；当前市场资料尚未验证车型级销量。")
    accent = GREEN if net >= 0 else RED
    add(s, .68, 2.0, 7.75, 1.5, "决策建议\n" + a["recommendation"], size=23, color="FFFFFF", fill=accent, rounded=True, bold=True, valign="ctr", margin=210)
    add(s, 8.72, 2.0, 3.83, 1.5, "当前输入\n" + f"{sales:,} 辆\n净贡献 {money(net)}", size=15, color=INK, fill=CREAM, rounded=True, bold=True, align="ctr", margin=100)
    add(s, .8, 3.94, 11.8, .25, "成立条件", size=11, color=GREEN, bold=True)
    add(s, .8, 4.27, 11.8, .74, a["condition"], size=14, color=INK, valign="ctr")
    add(s, .8, 5.28, 3.76, .92, f"盈亏平衡\n{be:,} 辆", size=15, fill=MINT, rounded=True, bold=True, align="ctr")
    add(s, 4.77, 5.28, 3.76, .92, f"销量 {assumptions['expected_incremental_units']:,} 辆\n净贡献 {money(baseline_net)}", size=13, fill=MINT, rounded=True, bold=True, align="ctr")
    add(s, 8.74, 5.28, 3.76, .92, f"销量 {assumptions['downside_incremental_units']:,} 辆\n净贡献 {money(downside_net)}", size=13, fill="F7ECE9", color=RED, rounded=True, bold=True, align="ctr")
    add(s, .8, 6.45, 11.9, .34, "项目模拟结论受客户销量假设驱动，达到盈亏平衡不等于销量假设已经获得市场验证。", size=9.5, color=MUTED)
    footer(s, 1, f"来源：客户测算文件 {data.get('input_source', '原始 JSON')}；净贡献 = 三年累计增量销量 × {contribution:,} 元/辆 − {cost:,} 元。")
    slides.append(s)

    s = []
    comparable = comparable_market_pair(cards)
    delta = (cards[1]["value"] / cards[0]["value"] - 1) * 100 if comparable else None
    market_title = f"同月整月零售量变化 {delta:+.1f}%，仍需验证燃油 SUV 需求" if comparable else "市场数据按各卡口径单独列示"
    head(s, "市场证据", market_title, f"{cards[0].get('metric', '市场指标')}，统计值单位：{cards[0].get('unit', '未注明')}。图中依据资料卡标注各自时期。")
    values = [cards[0]["value"], cards[1]["value"], cards[2]["value"]]
    names = [f"{card.get('id', f'M{i+1:02d}')} · {card.get('period', '时期未注明')}" for i, card in enumerate(cards[:3])]
    colors = ["82927E", GREEN, GOLD]
    max_value = max(max(values), 1) * 1.16
    chart_x, chart_y, chart_w, chart_h = 1.02, 2.24, 7.45, 3.4
    add(s, chart_x, chart_y + chart_h, chart_w, .015, "", fill=LINE)
    for i, (name, value, color) in enumerate(zip(names, values, colors)):
        if i == 2 or not comparable:
            continue
        x = chart_x + .55 + i * 2.1
        bar_h = chart_h * .83 * value / max_value
        add(s, x, chart_y + chart_h - bar_h, 1.25, bar_h, "", fill=color, rounded=True)
        add(s, x - .32, chart_y + chart_h - bar_h - .44, 1.88, .35, f"{value:g} {cards[i].get('unit', '')}", size=13, bold=True, align="ctr")
        add(s, x - .45, chart_y + chart_h + .10, 2.15, .57, name, size=8, color=MUTED, align="ctr", valign="ctr")
    add(s, 9.0, 2.38, 3.3, .48, "前两项资料数值变化", size=10, color=MUTED)
    add(s, 9.0, 2.92, 3.4, .8, f"{delta:+.1f}%" if comparable else "待核口径", size=25, color=GREEN, bold=True)
    if not comparable:
        for i, card in enumerate(cards[:2]):
            add(s, 1.1, 2.4+i*.9, 6.85, .62, f"{names[i]}　{card['value']:g} {card.get('unit', '')}", size=12)
    add(s, 9.0, 3.76, 3.25, .66, f"{cards[1].get('id', 'M02')} 相较 {cards[0].get('id', 'M01')}\n{cards[0].get('metric', '市场指标')}变化", size=11, color=INK)
    third_period = cards[2].get("period", "时期未注明")
    add(s, 9.0, 4.75, 3.25, .93, f"口径提示\n{third_period}。若非整月，不与整月柱高直接比较。", size=10, color=INK, fill=CREAM, rounded=True, valign="ctr", margin=130)
    add(s, 9.0, 5.78, 3.25, .43, f"{cards[2].get('id', 'M03')}　{cards[2]['value']:.1f} {cards[2].get('unit', '')}", size=10, color=GOLD, fill="FCF6EA", rounded=True, bold=True, align="ctr")
    add(s, .84, 6.27, 11.75, .53, "适用范围：全国乘用车市场背景。还需燃油 SUV 细分销量、目标车型基线、竞品改款效果和经销商预测依据。", size=10, color=INK, fill=MINT, rounded=True, valign="ctr", margin=125)
    footer(s, 2, "来源：中国汽车流通协会。M01–M03 的报告名称和原文链接见汇报提纲。")
    slides.append(s)

    s = []
    head(s, "销量试算", f"{be:,} 辆收回投入；不同销量输入对应不同净贡献", "上市后三年累计增量销量，均相对维持现款。每个销量输入均可单独生成一份结果。")
    rows = [["销量设定", "累计增量销量", "三年净贡献", "与盈亏平衡销量的差额"], ["盈亏平衡", f"{be:,} 辆", money(be*contribution-cost), "最低可收回投入的整数销量"]]
    for units in dict.fromkeys([assumptions["expected_incremental_units"], assumptions["downside_incremental_units"], sales]):
        rows.append(["当前试算" if units == sales else "客户试算", f"{units:,} 辆", money(assess(units,cost,contribution,data.get("model"))["net_contribution_yuan"]), f"{units-be:+,} 辆"])
    x0, y0, widths, row_h = .78, 2.14, [2.3, 2.45, 2.55, 4.12], .61
    for row_index, row in enumerate(rows):
        xpos = x0
        for col_index, (value, width) in enumerate(zip(row, widths)):
            header = row_index == 0
            fill = INK if header else (MINT if row_index in (1, 2) else "F7ECE9" if row_index == 3 else CREAM)
            color = "FFFFFF" if header else (RED if row_index == 3 and col_index == 2 else INK)
            add(s, xpos, y0 + row_index * row_h, width - .06, row_h - .055, value, size=10 if not header else 10, color=color, fill=fill, bold=header or col_index in (0, 2), align="l" if col_index == 0 else "ctr", rounded=True, margin=80)
            xpos += width
    add(s, .85, 5.53, 11.65, .35, f"销量每变动 1,000 辆，三年净贡献变动 {money(1000*contribution).lstrip('+')}。", size=11, color=GREEN, bold=True)
    add(s, .85, 5.94, 11.65, .62, f"盈亏平衡销量 = 向上取整（{cost:,} 元 ÷ {contribution:,} 元/辆）= {be:,} 辆\n三年净贡献 = 累计增量销量 × {contribution:,} 元/辆 − {cost:,} 元", size=11, color=INK, fill=CREAM, rounded=True, valign="ctr", margin=125)
    footer(s, 3, f"来源：{data.get('input_source', '项目客户测算文件')}。净贡献为简化财务试算，不等同市场收入或公司总利润。")
    slides.append(s)

    s = []
    head(s, "立项前核实", "车型级增量销量尚无市场证据，须验证后才能放行预算", "每项核实结果可更新对应输入，并沿依赖关系重新生成建议、图表和汇报。")
    tasks = [["待核实问题", "需要收集的证据", "对决定的影响"], ["燃油 SUV 细分需求", "同口径分年、分能源、分级别零售销量", "检验全国市场趋势是否适用于目标细分市场"], ["车型真实增量", "现款销量基线、同一车型改款前后对照与竞品案例", f"修订 {assumptions['expected_incremental_units']:,} / {assumptions['downside_incremental_units']:,} 辆的试算输入"], ["单辆贡献和投入", "财务口径、变动成本、一次性投入与敏感性", f"重算 {contribution:,} 元贡献及 {be:,} 辆盈亏点"], ["经销商预测依据", "区域销量、订单、库存、折扣及预测模型", "决定当前销量假设是否具备可验证的支撑"]]
    widths = [2.15, 5.05, 4.2]
    for ri, row in enumerate(tasks):
        xpos = .77
        for ci, (value, width) in enumerate(zip(row, widths)):
            header = ri == 0
            add(s, xpos, 2.12 + ri * .82, width - .08, .74, value, size=10 if header else 9.4, color="FFFFFF" if header else INK, fill=INK if header else (MINT if ri % 2 else CREAM), bold=header or ci == 0, align="l", rounded=True, valign="ctr", margin=115)
            xpos += width
    add(s, .83, 6.37, 11.6, .46, f"复议预算前，先验证车型增量，再按最新财务口径重算。当前 {be:,} 辆为最低回收投入的整数销量。", size=10, color=GREEN, fill=MINT, rounded=True, valign="ctr", margin=125)
    footer(s, 4, "缺少燃油 SUV 细分销量、车型级基准和可验证增量证据。确认结果后再决定是否立项。")
    slides.append(s)
    return slides


def build_pptx(data: dict, result: dict, destination: Path, blank: bool = False) -> None:
    slides = make_slides(data, result, blank)
    files: dict[str, str] = {}
    content_types = ['<Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>', '<Default Extension="xml" ContentType="application/xml"/>', '<Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/>', '<Override PartName="/ppt/slideMasters/slideMaster1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideMaster+xml"/>', '<Override PartName="/ppt/slideLayouts/slideLayout1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slideLayout+xml"/>', '<Override PartName="/ppt/theme/theme1.xml" ContentType="application/vnd.openxmlformats-officedocument.theme+xml"/>']
    slide_refs = []
    rels = []
    for i, slide in enumerate(slides, 1):
        files[f"ppt/slides/slide{i}.xml"] = base_shape_tree("".join(slide), CREAM)
        files[f"ppt/slides/_rels/slide{i}.xml.rels"] = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/></Relationships>'
        content_types.append(f'<Override PartName="/ppt/slides/slide{i}.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/>')
        slide_refs.append(f'<p:sldId id="{255+i}" r:id="rId{i+1}"/>')
        rels.append(f'<Relationship Id="rId{i+1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide{i}.xml"/>')
    files["[Content_Types].xml"] = f'<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">{"".join(content_types)}</Types>'
    files["_rels/.rels"] = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>'
    files["ppt/_rels/presentation.xml.rels"] = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">' + "".join(rels) + '<Relationship Id="rId10" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="slideMasters/slideMaster1.xml"/><Relationship Id="rId11" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="theme/theme1.xml"/></Relationships>'
    files["ppt/presentation.xml"] = f'<p:presentation xmlns:a="{BASE}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="{PRESENTATION}"><p:sldMasterIdLst><p:sldMasterId id="2147483648" r:id="rId10"/></p:sldMasterIdLst><p:sldIdLst>{"".join(slide_refs)}</p:sldIdLst><p:sldSz cx="{SW}" cy="{SH}" type="screen16x9"/><p:notesSz cx="6858000" cy="9144000"/></p:presentation>'
    files["ppt/slideMasters/slideMaster1.xml"] = f'<p:sldMaster xmlns:a="{BASE}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="{PRESENTATION}"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMap accent1="376A51" accent2="B18341" accent3="B4574D" accent4="82927E" accent5="DDE2DB" accent6="737B73" bg1="FFFFFF" bg2="F6F5F0" tx1="24332D" tx2="737B73" folHlink="7030A0" hlink="376A51" dk1="24332D" dk2="376A51" lt1="FFFFFF" lt2="F6F5F0"/><p:sldLayoutIdLst><p:sldLayoutId id="1" r:id="rId1"/></p:sldLayoutIdLst><p:txStyles/></p:sldMaster>'
    files["ppt/slideMasters/_rels/slideMaster1.xml.rels"] = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/theme" Target="../theme/theme1.xml"/></Relationships>'
    files["ppt/slideLayouts/slideLayout1.xml"] = f'<p:sldLayout xmlns:a="{BASE}" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p="{PRESENTATION}" type="blank" preserve="1"><p:cSld name="Blank"><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr><a:xfrm><a:off x="0" y="0"/><a:ext cx="0" cy="0"/><a:chOff x="0" y="0"/><a:chExt cx="0" cy="0"/></a:xfrm></p:grpSpPr></p:spTree></p:cSld><p:clrMapOvr><a:masterClrMapping/></p:clrMapOvr></p:sldLayout>'
    files["ppt/slideLayouts/_rels/slideLayout1.xml.rels"] = '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideMaster" Target="../slideMasters/slideMaster1.xml"/></Relationships>'
    files["ppt/theme/theme1.xml"] = f'<a:theme xmlns:a="{BASE}" name="Fieldnote"><a:themeElements><a:clrScheme name="Fieldnote"><a:dk1><a:srgbClr val="24332D"/></a:dk1><a:lt1><a:srgbClr val="FFFFFF"/></a:lt1><a:dk2><a:srgbClr val="376A51"/></a:dk2><a:lt2><a:srgbClr val="F6F5F0"/></a:lt2><a:accent1><a:srgbClr val="376A51"/></a:accent1><a:accent2><a:srgbClr val="B18341"/></a:accent2><a:accent3><a:srgbClr val="B4574D"/></a:accent3><a:accent4><a:srgbClr val="82927E"/></a:accent4><a:accent5><a:srgbClr val="DDE2DB"/></a:accent5><a:accent6><a:srgbClr val="737B73"/></a:accent6><a:hlink><a:srgbClr val="376A51"/></a:hlink><a:folHlink><a:srgbClr val="7030A0"/></a:folHlink></a:clrScheme><a:fontScheme name="Fieldnote"><a:majorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/></a:majorFont><a:minorFont><a:latin typeface="Arial"/><a:ea typeface="Microsoft YaHei"/></a:minorFont></a:fontScheme><a:fmtScheme name="Fieldnote"><a:fillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:fillStyleLst><a:lnStyleLst><a:ln w="6350"><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:ln></a:lnStyleLst><a:effectStyleLst><a:effectStyle><a:effectLst/></a:effectStyle></a:effectStyleLst><a:bgFillStyleLst><a:solidFill><a:schemeClr val="phClr"/></a:solidFill></a:bgFillStyleLst></a:fmtScheme></a:themeElements></a:theme>'
    for part, value in files.items():
        content_types.append(part)
    destination.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as archive:
        for name, content in files.items():
            archive.writestr(name, content)


def outline_text(data: dict, result: dict) -> str:
    if data.get("domain")=="general":
        content="# "+data.get("project_title","咨询报告")+"\n\n"+data["question"]+"\n\n"
        for section in data.get("report_sections",[]):
            content+="## "+section["title"]+"\n\n"+section["body"]+"\n\n"
        content+="## 计算结果\n\n"+"\n".join("- "+o.get("label",o["name"])+"　"+o["display"]+"　("+o["expr"]+")" for o in data.get("analysis_outputs",[]))
        content+="\n\n## 数据与取舍\n\n"+"\n".join("- "+f["name"]+" "+f["value"]+" "+f["unit"]+"，"+f["source"]+"；"+f.get("scope","")+"；"+f.get("note","") for f in data.get("analysis_facts",[]) if f["use"])
        content+="\n\n## 执行代码\n\n"+data.get("analysis_code","")+"\n\n## 复核记录\n\n"+json.dumps(data.get("review_record",{}),ensure_ascii=False)
        return content+"\n"
    cards = data["market_cards"]
    assumptions = data["assumptions"]
    contribution = result["contribution_per_unit_yuan"]
    cost = result["one_time_cost_yuan"]
    current = result["sales_units"]
    cases = {}
    for label, units in (("基准", assumptions["expected_incremental_units"]),
                         ("下行", assumptions["downside_incremental_units"]),
                         ("当前", current)):
        cases.setdefault(units, []).append(label)
    rows = "\n".join(
        f"| {' / '.join(cases[units])} | {units:,} 辆 | {money(assess(units,cost,contribution,data.get("model"))['net_contribution_yuan'])} |"
        for units in sorted(cases, key=lambda u: u == current)
    )
    return f"""# 2028 年燃油 SUV 改款预算决策汇报提纲

当前销量输入：{result['sales_units']:,} 辆

## 一、预算建议与成立条件

**建议：{result['recommendation']}。** 当前三年累计增量销量为 {result['sales_units']:,} 辆，简化净贡献为 {money(result['net_contribution_yuan'])}。{result['condition']}

## 二、市场证据与口径

- M01：中国汽车流通协会《{cards[0]['report']}》，全国乘用车零售量 {cards[0]['value']} 万辆，{cards[0]['period']}。[报告原文]({cards[0]['source_url']})
- M02：中国汽车流通协会《{cards[1]['report']}》，全国乘用车零售量 {cards[1]['value']} 万辆，{cards[1]['period']}。[报告原文]({cards[1]['source_url']})
- M03：中国汽车流通协会《{cards[2]['report']}》，全国乘用车零售量 {cards[2]['value']} 万辆，{cards[2]['period']}。[扫描原文]({cards[2]['source_url']})

M01 与 M02 同为 12 月整月，可以描述整体乘用车同月零售变化。M03 是 10 月前 18 天，不与整月直接作时间序列比较。全国乘用车数据不能代替燃油 SUV 细分市场或具体车型销售证据。

## 三、不同销量输入的测算与盈亏平衡

**盈亏平衡销量 = 向上取整（一次性投入 ÷ 单辆增量贡献）= 向上取整（{cost:,} 元 ÷ {contribution:,} 元/辆）= {result['break_even_units']:,} 辆。**

**三年净贡献 = 三年累计增量销量 × 单辆增量贡献 − 一次性投入。**

当前销量每变动 1,000 辆，三年净贡献变动 {money(1000*contribution).lstrip('+')}。把修订后的销量和重新核验的财务口径带回委员会，再决定放行预算。

| 销量设定 | 三年累计增量销量 | 三年净贡献 |
| --- | ---: | ---: |
{rows}

客户测算输入为一次性投入 {cost:,} 元，单辆增量贡献 {contribution:,} 元。销量表示上市后三年相对于维持现款的累计增量销量。仅按客户提供的简化公式试算，不包括折现、税项、融资和资金机会成本。数字是客户输入，不是市场预测。

## 四、立项前核实事项

- 市场团队核对燃油 SUV 细分零售量和竞品改款案例，判断目标细分的需求。
- 产品及渠道团队核对现款销量基线、订单和改款增量归因。若核验后的销量低于 {cost // contribution + 1:,} 辆，暂缓立项。
- 财务团队复核单辆贡献、变动成本和一次性投入。重算并确认有正净贡献后，结合已核验的市场证据报委员会复议。
"""


def build_deliverables(data: dict, result: dict, nodes: list, outdir: Path, template_path: Path | None = None) -> None:
    outdir.mkdir(parents=True, exist_ok=True)
    build_pptx(data, result, outdir / "决策汇报.pptx", template_path=template_path)
    (outdir / "汇报提纲.md").write_text(outline_text(data, result), encoding="utf-8")
    if data.get("report_sections") and data.get("domain")!="general":
        with (outdir/"汇报提纲.md").open("a",encoding="utf-8") as note:
            note.write("\n\n## 顾问修订与 AI 复核\n\n"+"\n\n".join("### "+item["title"]+"\n\n"+item["body"] for item in data["report_sections"])+"\n\n"+json.dumps(data.get("review_record",{}),ensure_ascii=False))
    project_state = {"data": data, "assessment": result, "dependencies": nodes}
    (outdir / "依赖关系.json").write_text(json.dumps(project_state, ensure_ascii=False, indent=2), encoding="utf-8")
    (outdir / "current.json").write_text(json.dumps(project_state, ensure_ascii=False, indent=2), encoding="utf-8")


def fill_fonts(document: Document) -> None:
    from docx.oxml.ns import qn
    for style in document.styles:
        if style.type == 1:
            style.font.name = "Microsoft YaHei"
            if style._element.rPr is not None:
                style._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")


def cell_fill(cell, color: str) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    props = cell._tc.get_or_add_tcPr()
    shade = OxmlElement("w:shd")
    shade.set(qn("w:fill"), color)
    props.append(shade)


def build_plan(destination: Path) -> None:
    from docx import Document
    from docx.enum.table import WD_CELL_VERTICAL_ALIGNMENT
    from docx.oxml.ns import qn
    from docx.shared import Inches, Pt, RGBColor
    doc = Document()
    fill_fonts(doc)
    sec = doc.sections[0]
    sec.top_margin, sec.bottom_margin = Inches(.72), Inches(.72)
    sec.left_margin, sec.right_margin = Inches(.78), Inches(.78)
    normal = doc.styles["Normal"]
    normal.font.size = Pt(10)
    normal.font.color.rgb = RGBColor.from_string("344039")
    normal.paragraph_format.space_after = Pt(5)
    normal.paragraph_format.line_spacing = 1.12
    for name, size, color in [("Title", 23, INK), ("Heading 1", 15, GREEN), ("Heading 2", 11.5, INK)]:
        style = doc.styles[name]
        style.font.name, style.font.size, style.font.bold = "Microsoft YaHei", Pt(size), True
        style.font.color.rgb = RGBColor.from_string(color)
        style._element.rPr.rFonts.set(qn("w:eastAsia"), "Microsoft YaHei")
    title = doc.add_paragraph(style="Title")
    title.add_run("车企改款决策汇报助手")
    p = doc.add_paragraph()
    r = p.add_run("产品方案与决策推导说明")
    r.bold = True
    r.font.color.rgb = RGBColor.from_string(GREEN)
    doc.add_paragraph("面向咨询顾问、项目经理和产品委员会的多项目协作与证据追溯工作区，汇报文件由平台按需生成。")

    doc.add_heading("产品目标与工作流程", 1)
    doc.add_paragraph("咨询顾问负责把市场资料和客户试算整理成可追问的报告。项目经理核对数字及统计口径。产品委员会需要决定是否投放预算，并了解下调销量会怎样改变建议。顾问填写委托、导入资料与四页模板后生成初稿。先核对证据和公式，再送经理审批，由委员会调整销量并确认最终稿。")
    doc.add_paragraph("生成的四页汇报直接显示在汇报台，顾问提交的过程底稿与正式结果、可编辑 PPT、汇报提纲、审阅意见和版本记录在同一项目内衔接。任何身份都可在汇报页面选中文字批注，平台保存选中文字、位置、提交身份和版本，并返回顾问处理队列。顾问可回复并按意见修订。委员会确认的快照用于最终导出。顾问发送交付物后，由经理和委员会分别确认。")
    doc.add_heading("依赖关系与版本更新", 1)
    table = doc.add_table(rows=1, cols=3)
    table.style = "Table Grid"
    for cell, text in zip(table.rows[0].cells, ["节点", "样例", "上游变化触发"]):
        cell.text = text
        cell_fill(cell, INK)
        for run in cell.paragraphs[0].runs:
            run.font.bold = True
            run.font.color.rgb = RGBColor(255, 255, 255)
    entries = [
        ("原始来源", "案例 JSON、协会网页", "记录文件、网页和具体指标定位"),
        ("证据及输入", "乘用车零售、投入、单辆贡献、销量", "记录来源、统计对象、时期、单位和客户输入属性"),
        ("计算结果", "30,000 辆盈亏线、三年净贡献", "依照输入和公式重新计算"),
        ("判断和汇报", "立项建议、图表、四页 PPT 与提纲", "重新生成依赖变更的文字和展示内容"),
    ]
    for row in entries:
        cells = table.add_row().cells
        for cell, value in zip(cells, row):
            cell.text = value
            cell.vertical_alignment = WD_CELL_VERTICAL_ALIGNMENT.CENTER
    doc.add_paragraph("销量调整示例：把销量输入从 36,000 辆改为 24,000 辆。平台新增一条 24,000 辆试算，不覆盖 36,000 辆结果。输入传播到三年净贡献、依销量规则生成的立项建议、相关图表和汇报页。盈亏平衡销量仍为 30,000 辆，因为它仅由投入与单辆贡献计算。任何新销量输入均可保存为独立结果，项目成员可按具体数量切换查看。")

    doc.add_heading("立项判断如何从证据进入汇报", 1)
    doc.add_paragraph("在本案例中，36,000 辆的净贡献为正，建议分条件推进并先核验车型证据。24,000 辆的净贡献为负，建议暂缓立项。30,000 辆只收回投入，规则仍建议暂缓。要转为分条件推进，须达到正净贡献，即至少 30,001 辆，并继续验证车型增量及财务口径。获准放行预算还需细分证据。")
    doc.add_heading("情景财务计算", 2)
    doc.add_paragraph("三年净贡献 = 三年累计增量销量 × 单辆增量贡献 − 一次性投入。\n盈亏平衡销量 = 向上取整（一次性投入 ÷ 单辆增量贡献）。")
    fin = doc.add_table(rows=1, cols=3)
    fin.style = "Light Shading Accent 1"
    for cell, value in zip(fin.rows[0].cells, ["销量输入", "三年累计增量销量", "三年净贡献"]):
        cell.text = value
    for row in [("盈亏平衡", "30,000 辆", "0 元"), ("销量 36,000 辆", "36,000 辆", "+2,400 万元"), ("销量 24,000 辆", "24,000 辆", "−2,400 万元")]:
        for cell, value in zip(fin.add_row().cells, row):
            cell.text = value
    doc.add_paragraph("客户比赛模拟输入为一次性投入 120,000,000 元和单辆增量贡献 4,000 元。销量 36,000 辆时净贡献为 36,000 × 4,000 − 120,000,000 = 24,000,000 元。销量 24,000 辆时净贡献为 24,000 × 4,000 − 120,000,000 = −24,000,000 元。盈亏平衡销量为 120,000,000 ÷ 4,000 = 30,000 辆，已是整数，向上取整后仍为 30,000 辆。")

    doc.add_heading("市场证据的范围与适用限制", 1)
    sources = [
        ("M01", "2023 年 12 月份全国乘用车市场分析", "2023 年 12 月整月，全国乘用车零售量 235.3 万辆", "https://cada.cn/Trends/info_91_9843.html"),
        ("M02", "2025 年 12 月份全国乘用车市场分析", "2025 年 12 月整月，全国乘用车零售量 226.1 万辆", "https://www.cada.cn/Trends/info_91_10424.html"),
        ("M03", "车市扫描（2026 年 10 月 12 日至 18 日）", "2026 年 10 月 1—18 日，全国乘用车零售量 78.9 万辆，覆盖部分月", "https://www.cada.cn/Trends/info_91_10586.html"),
    ]
    for code, name, measure, url in sources:
        p = doc.add_paragraph(style="List Bullet")
        p.add_run(f"{code}　{name}。{measure}。")
        hyperlink(p, "协会报告原文", url)
    doc.add_paragraph("M01 和 M02 都是 12 月整月，适合做同月整体乘用车背景比较。M03 只覆盖 10 月 1 日至 18 日，应标为部分月，不能与整月数据混为一谈。这些统计描述的是全国乘用车，并未区分燃油 SUV，也未预测 2028 年特定车型相对现款的增量销量。")
    doc.add_heading("立项前补充的证据", 2)
    for item in ["燃油 SUV 细分市场按年度、能源类型和级别划分的零售规模与走势。", "目标车型维持现款时的销量基线，改款前后可比销量与改款增量。", "同级竞品改款的价格、折扣、销量变化和观察窗口。", "4,000 元单车贡献和 1.2 亿元投入的财务构成及敏感性。", "经销商预测的区域、订单、库存、折扣和预测模型依据。"]:
        doc.add_paragraph(item, style="List Bullet")

    doc.add_heading("首版实现范围与限制", 1)
    doc.add_paragraph("新建项目表单就是第一步的研究任务入口。顾问在一次操作中设定项目名称、研究要求、资料文件夹和 PPT 模板并生成汇报。生成后项目进入第二步审阅，顾问、项目经理和委员会在同一汇报台分别查看和反馈。汇报台内展示四页报告，同时列出 PPT、提纲、过程依据、正式结果、上级批注和版本。顾问可以回到研究设定重新生成，也可按新销量数量生成另一版。首版处理结构化 JSON、Markdown、文本、CSV、网页、PPTX、DOCX 和 PDF，并保留来源、批注与版本信息。")
    doc.add_paragraph("核心测算、证据定位、规则判断和导出由程序完成，可离线复算。可选的项目问答将相关资料与试算提交给所配置的模型接口，汇总问题的依据与待核事项。顾问须复核模型回答及其引用。未配置模型时仍可完成赛题核心流程。角色切换用于本地演示，跨设备访问依赖部署。")
    doc.add_heading("评审复核方法", 1)
    doc.add_paragraph("第 2 页的变化由 M01 和 M02 的同口径 12 月零售量计算，226.1 ÷ 235.3 − 1 ≈ −3.9%。M03 来自 10 月 1–18 日扫描，单独列示。顾问在项目工作中检索本地协会摘录，再核实报告原文的对象、单位和时期。整月 10 月月报只作为独立入口，不能替代 M03 的部分月出处。")
    doc.add_paragraph("第 3 页由原始 JSON 的销量、一次性投入与单车贡献推导。第 1 页由净贡献和市场证据缺口共同支撑。评委可把 36,000 辆改为 24,000 辆，逐项核对建议、汇报图表与提纲，并检查盈亏平衡点保持 30,000 辆。第 4 页的燃油 SUV 细分需求及改款归因仍需人工调研。")
    destination.parent.mkdir(parents=True, exist_ok=True)
    doc.save(destination)


def hyperlink(paragraph, text: str, url: str) -> None:
    from docx.oxml import OxmlElement
    from docx.oxml.ns import qn
    part = paragraph.part
    rel = part.relate_to(url, "http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink", is_external=True)
    node = OxmlElement("w:hyperlink")
    node.set(qn("r:id"), rel)
    run = OxmlElement("w:r")
    props = OxmlElement("w:rPr")
    color = OxmlElement("w:color")
    color.set(qn("w:val"), GREEN)
    props.append(color)
    run.append(props)
    value = OxmlElement("w:t")
    value.text = text
    run.append(value)
    node.append(run)
    paragraph._p.append(node)


def report_image_slides(data: dict, result: dict) -> list[list[str]]:
    if data.get("domain")=="general":
        sections=data.get("report_sections",[])
        slides=[]
        for index in range(4):
            section=sections[index] if index<len(sections) else {"title":"待确认","body":"请先完成研究。"}
            slide=[]
            add(slide,.7,.4,11.9,.35,data.get("project_title","咨询报告"),size=13,color="73757B",fill="none",border=False)
            add(slide,.7,1.05,11.9,.65,section["title"],size=29,bold=True,color="212326",fill="none",border=False)
            add(slide,.7,2.05,11.9,2.65,section["body"],size=20,color="30343A",fill="none",border=False,valign="t")
            if index==2:
                for k,o in enumerate(data.get("analysis_outputs",[])[:4]):
                    add(slide,.7,4.95+k*.37,11.9,.35,o.get("label",o["name"])+"　"+o["display"],size=15,fill="none",border=False)
            add(slide,.7,6.88,11.9,.3,str(index+1)+" / 4    依据、原始资料与完整计算见项目记录",size=10,color="73757B",fill="none",border=False)
            slides.append(slide)
        return slides
    """Use the preview's four-page layout with editable PowerPoint elements."""
    titles = ("预算建议与成立条件", "市场证据与统计口径", "销量试算与盈亏平衡", "立项前需要核实的问题")
    accent, ink, secondary = "393E75", "1C2230", "485266"
    divider, card_fill, row_fill = "E2E5ED", "F1F2F9", "F4F5F8"
    project_title = data.get("project_title") or data.get("title") or "燃油 SUV 改款立项评估"
    cost = result["one_time_cost_yuan"]
    contribution = result["contribution_per_unit_yuan"]
    sales = result["sales_units"]
    net = result["net_contribution_yuan"]
    threshold = result["break_even_units"]
    assumptions = data["assumptions"]
    cards = data["market_cards"][:3]
    slides: list[list[str]] = []

    def text(x, y, w, h, value, size, *, color=ink, bold=False, align="l"):
        add(slide, x, y, w, h, value, size=size, color=color, bold=bold, align=align, fill="none", margin=0)

    def rect(x, y, w, h, fill):
        add(slide, x, y, w, h, fill=fill, margin=0)

    def item(y, title, detail):
        rect(.68, y, 11.96, .96, row_fill)
        text(.91, y + .08, 11.5, .31, title, 14, bold=True)
        text(.91, y + .43, 11.5, .45, detail, 12, color=secondary)

    for index, title in enumerate(titles, 1):
        slide: list[str] = []
        slides.append(slide)
        rect(0, 0, 13.33, .083, "343858")
        text(.68, .44, 11.96, .36, project_title, 14, color=secondary)
        text(.68, .93, 11.96, .65, title, 31, bold=True)
        rect(.68, 1.76, 11.96, .018, divider)
        rect(.68, 6.73, 11.96, .018, divider)
        text(11.96, 6.84, .68, .33, f"{index} / 4", 10, color=secondary, align="r")
        if index == 2:
            source = "来源：中国汽车流通协会。各资料的报告、时期和单位见图中标注，原文链接见汇报提纲。"
        else:
            source = f"客户模拟测算 · 上市后三年相对维持现款的累计增量销量 · 来源 {data.get('input_source', '客户测算 JSON')}"
        text(.68, 6.84, 11.15, .33, source, 10, color=secondary)

        if index == 1:
            text(.68, 2.02, 11.96, .65, result["recommendation"], 37, color=accent, bold=True)
            text(.68, 2.85, 11.96, 1.16, result["condition"], 17)
            metrics = [("累计增量销量", f"{sales:,} 辆"), ("三年净贡献", money(net)), ("盈亏平衡销量", f"{threshold:,} 辆")]
            for pos, (label, value) in enumerate(metrics):
                x = .68 + pos * 4.07
                rect(x, 4.64, 3.81, 1.40, card_fill)
                text(x + .22, 4.87, 3.37, .29, label, 13, color=secondary)
                text(x + .22, 5.25, 3.37, .56, value, 24, bold=True)
        elif index == 2:
            if comparable_market_pair(cards):
                delta = (cards[1]["value"] / cards[0]["value"] - 1) * 100
                text(.68, 1.92, 11.96, .43, f"{cards[0]['metric']}（{cards[0]['unit']}）｜同为 12 月整月，变化 {delta:+.1f}%", 16, bold=True)
                maximum = max(cards[0]["value"], cards[1]["value"])
                for pos, card in enumerate(cards[:2]):
                    y = 2.61 + pos * .78
                    text(.68, y, 3.5, .34, f"{card['id']}  {card['period']}", 13, bold=True)
                    rect(4.27, y + .05, 5.45, .23, card_fill)
                    if card["value"] > 0:
                        rect(4.27, y + .05, 5.45 * card["value"] / maximum, .23, "6668A6" if pos == 0 else "393E75")
                    text(9.96, y, 2.64, .34, f"{card['value']:g} {card['unit']}", 13, bold=True)
                card = cards[2]
                item(4.14, f"{card['id']}  {card['metric']}  {card['value']:g} {card['unit']}", f"{card['period']}  ｜  {card['report']}")
                text(.68, 5.25, 11.96, .46, "部分月资料单独列示。整月图仅说明全国乘用车的整体市场变化。", 12, color=secondary)
            else:
                for pos, card in enumerate(cards):
                    item(1.97 + pos * 1.1, f"{card['id']}  {card['metric']}  {card['value']} {card['unit']}", f"{card['period']}  ｜  {card['report']}")
                text(.68, 5.45, 11.96, .35, "各资料按标注时期单独使用，缺少可比口径。", 12, color=secondary)
            text(.68, 5.90, 11.96, .57, (data.get("report_sections") or [{},{},{}])[2].get("body","全国乘用车仅用于描述整体市场背景。燃油 SUV 细分需求及目标车型增量仍需独立核验。"), 12, color=secondary)
        elif index == 3:
            cases = dict.fromkeys((assumptions["expected_incremental_units"], assumptions["downside_incremental_units"]))
            scenarios = [units for units in cases if units != sales] + [sales]
            max_units = max(threshold, *scenarios, 1)
            for pos, units in enumerate(scenarios):
                y = 2.05 + pos * .83
                amount = assess(units,cost,contribution,data.get("model"))["net_contribution_yuan"]
                label = f"{units:,} 辆" + (" · 当前" if units == sales else "")
                text(.68, y, 2.62, .35, label, 15, bold=units == sales)
                rect(3.38, y + .075, 6.11, .20, card_fill)
                if units:
                    rect(3.38, y + .075, 6.11 * units / max_units, .20, "A55D74" if amount < 0 else "6668A6")
                text(9.80, y, 2.84, .35, money(amount), 15, bold=True)
            text(.68, 4.76, 11.96, .38, f"盈亏平衡  {threshold:,} 辆", 16, bold=True)
            if data.get("model"):
                lines=data["model"]["code"].splitlines()
                text(.68,5.15,11.96,.40,next(line for line in lines if line.startswith("breakeven")),12)
                text(.68,5.60,11.96,.40,next(line for line in lines if line.startswith("net"))+" = "+money(net),12)
                text(.68,6.05,11.96,.35,"输入、执行代码和复核记录见项目。",12,color=secondary)
                continue
            text(.68, 5.15, 11.96, .35, f"向上取整（{cost:,} 元 ÷ {contribution:,} 元/辆）", 12)
            text(.68, 5.55, 11.96, .40, f"三年净贡献 = {sales:,} 辆 × {contribution:,} 元/辆 − {cost:,} 元 = {money(net)}", 12)
            text(.68, 6.00, 11.96, .36, f"每变动 1,000 辆，三年净贡献变动 {money(1000 * contribution).lstrip('+')}。", 12)
        elif data.get("report_sections"):
            text(.68,2.05,11.96,.5,"顾问核实计划",18,bold=True)
            text(.68,2.85,11.96,2.75,data["report_sections"][3]["body"],18)
        else:
            item(2.02, "市场团队｜燃油 SUV 细分需求", "核对分级别燃油 SUV 零售与竞品改款案例，评估目标细分市场需求。")
            item(3.22, "产品与渠道团队｜目标车型增量", f"核实现款销量基线、订单、库存、折扣和改款归因。低于 {threshold:,} 辆时净贡献为负。")
            item(4.42, "财务团队｜单辆贡献与一次性投入", "复核变动成本、成交价和投入明细，按复核结果重算后再交委员会。")
    return slides


def build_preview_pptx(pages: list, destination: Path) -> None:
    """Translate the report canvas drawing operations into editable slide shapes."""
    if not isinstance(pages, list) or len(pages) != 4:
        raise ValueError("请重新打开项目后导出四页报告。")
    slides = []
    for page in pages:
        if not isinstance(page, list) or not 1 <= len(page) <= 80:
            raise ValueError("报告版式无效。")
        slide = []
        for element in page:
            if not isinstance(element, dict):
                raise ValueError("报告版式无效。")
            kind = element.get("kind")
            x, y, w, h = (element.get(key) for key in ("x", "y", "w", "h"))
            color = element.get("color")
            if (any(type(value) not in (int, float) or not 0 <= value <= 1440 for value in (x, y, w, h))
                    or y + h > 811 or x + w > 1441 or not isinstance(color, str)
                    or not re.fullmatch(r"#[0-9a-fA-F]{6}", color)):
                raise ValueError("报告元素超出版面。")
            bounds = (x / 108, y / 108, w / 108, h / 108)
            if kind == "box":
                if w and h:
                    add(slide, *bounds, fill=color[1:], margin=0, border=False)
            elif kind == "text":
                value, size, weight = (element.get(key) for key in ("text", "size", "weight"))
                if (not isinstance(value, str) or len(value) > 350 or type(size) not in (int, float)
                        or not 10 <= size <= 80 or type(weight) is not int or not 100 <= weight <= 900):
                    raise ValueError("报告文字格式无效。")
                add(slide, *bounds, value, size=size * 2 / 3, color=color[1:], fill="none",
                    bold=weight >= 600, valign="t", margin=0, font="Microsoft YaHei", latin_font="Segoe UI", wrap="none")
            else:
                raise ValueError("报告元素格式无效。")
        slides.append(slide)
    build_package_from_shell(slides, destination)


def build_package_from_shell(slides: list[list[str]], destination: Path, template_path: Path | None = None) -> None:
    shell = template_path if template_path and template_path.is_file() else ROOT / "templates" / "pptx_shell.pptx"
    with zipfile.ZipFile(shell, "r") as source:
        package = {name: source.read(name) for name in source.namelist()}
    for index, slide in enumerate(slides, 1):
        package[f"ppt/slides/slide{index}.xml"] = base_shape_tree("".join(slide), CREAM if template_path else "FFFFFF").encode("utf-8")
    destination.parent.mkdir(parents=True, exist_ok=True)
    with zipfile.ZipFile(destination, "w", zipfile.ZIP_DEFLATED) as target:
        for name, content in package.items():
            target.writestr(name, content)


def build_pptx(data: dict, result: dict, destination: Path, blank: bool = False, template_path: Path | None = None) -> None:
    slides = report_image_slides(data,result) if data.get("domain")=="general" or data.get("model") else make_slides(data, result, blank) if blank or template_path else report_image_slides(data, result)
    # Carry page-local direct edits into the editable PowerPoint output.
    from xml.sax.saxutils import escape
    for edit in data.get('display_edits', []):
        page = edit.get('page', -1)
        if 0 <= page < len(slides) and edit.get('source'):
            slides[page] = [shape.replace(escape(edit['source']), escape(edit['text']))
                            for shape in slides[page]]
    build_package_from_shell(slides, destination, template_path)


def build_blank_package(slides: list[list[str]], destination: Path) -> None:
    build_package_from_shell(slides, destination)


def build_template(destination: Path) -> None:
    build_pptx({}, {}, destination, blank=True)
