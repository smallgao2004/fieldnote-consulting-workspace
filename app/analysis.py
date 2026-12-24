"""Deterministic financial logic and inspectable evidence dependency records."""

from __future__ import annotations

from decimal import Decimal, ROUND_HALF_UP
from typing import Any


def format_wan(yuan: int, signed: bool = False) -> str:
    """把元金额换算为万元，保留到元精度（最多 4 位小数），带千分位、去多余尾零；signed 为真时正数带 +，负数带 -，零不带符号。"""
    value = (Decimal(str(yuan)) / Decimal(10000)).quantize(Decimal("0.0001"), rounding=ROUND_HALF_UP)
    if value == 0:
        return "0 万元"
    if signed:
        sign = "+" if value > 0 else "-"
    else:
        sign = "-" if value < 0 else ""
    text = format(abs(value), ",.4f").rstrip("0").rstrip(".")
    return f"{sign}{text} 万元"


def assess(sales_units: int, one_time_cost_yuan: int, contribution_per_unit_yuan: int, model: dict | None = None) -> dict[str, Any]:
    break_even_units = -(-one_time_cost_yuan // contribution_per_unit_yuan)
    net_contribution_yuan = sales_units * contribution_per_unit_yuan - one_time_cost_yuan
    scenario_values = {}
    model_code = ""
    positive_units = one_time_cost_yuan // contribution_per_unit_yuan + 1
    if model:
        from consult_core import calculate, decimal
        inputs = [dict(f, use=True) for f in model.get("inputs", []) if f.get("use", True)]
        dynamic = {"sales": sales_units, "investment": one_time_cost_yuan, "contribution": contribution_per_unit_yuan}
        merged = {f["id"]: f for f in inputs}
        for ident,value in dynamic.items():
            merged[ident] = {"id":ident,"value":str(value),"use":True}
        for ident in ("expected","downside"):
            merged.setdefault(ident,{"id":ident,"value":str(sales_units),"use":True})
        model_code = model["code"]
        outputs = {o["name"]:o for o in calculate(list(merged.values()),model_code)}
        if not {"net","breakeven"} <= outputs.keys():
            raise ValueError("计算代码必须返回 net 与 breakeven。")
        net_value = decimal(outputs["net"]["value"])
        threshold = decimal(outputs["breakeven"]["value"])
        if net_value != int(net_value) or threshold != int(threshold) or threshold < 0:
            raise ValueError("车企净贡献须精确到元，盈亏平衡销量须为非负整数。")
        net_contribution_yuan, break_even_units = int(net_value),int(threshold)
        for ident in ("expected","downside"):
            key = "baseline_net" if ident == "expected" else "downside_net"
            if key in outputs:
                scenario_values[int(decimal(merged[ident]["value"]))] = int(decimal(outputs[key]["value"]))
        scenario_values[sales_units] = net_contribution_yuan
        at_threshold={**merged,"sales":{"id":"sales","value":str(break_even_units),"use":True}}
        threshold_net=next(o for o in calculate(list(at_threshold.values()),model_code) if o["name"]=="net")
        positive_units=break_even_units+(Decimal(threshold_net["value"])<=0)
    passes_financial_threshold = net_contribution_yuan >= 0
    if net_contribution_yuan > 0:
        recommendation = "分条件推进"
        condition = f"当前可进入验证阶段，暂不全额放行预算。若复核销量低于 {positive_units:,} 辆，则转为暂缓。验证车型增量和财务口径后再报批。"
    elif net_contribution_yuan == 0:
        recommendation = "暂缓立项"
        condition = f"当前 {sales_units:,} 辆仅收回投入。确认有正净贡献的销量余量，并补齐车型增量证据后再报批。"
    else:
        recommendation = "暂缓立项"
        condition = f"当前距盈亏平衡少 {break_even_units-sales_units:,} 辆。复核销量、投入和单辆贡献，确认有正净贡献及车型证据后再报批。"
    return {
        "scenario_values": scenario_values, "model_code": model_code, "positive_units":positive_units,
        "sales_units": sales_units,
        "one_time_cost_yuan": one_time_cost_yuan,
        "contribution_per_unit_yuan": contribution_per_unit_yuan,
        "break_even_units": break_even_units,
        "net_contribution_yuan": net_contribution_yuan,
        "passes_financial_threshold": passes_financial_threshold,
        "recommendation": recommendation,
        "condition": condition,
        "model_scope": "只使用客户比赛模拟假设计算，未纳入折现、税项、融资和资金机会成本。",
    }


def make_dependency_nodes(data: dict, result: dict[str, Any]) -> list[dict[str, Any]]:
    """Build the source-to-report graph used both for UI and change propagation."""
    cost = result["one_time_cost_yuan"]
    contribution = result["contribution_per_unit_yuan"]
    sales = result["sales_units"]
    break_even = result["break_even_units"]
    net = result["net_contribution_yuan"]
    passed = result["passes_financial_threshold"]
    market = data.get("market_cards", [])
    if market:
        market_summary = "；".join(f"{card.get('report', card.get('id', '市场资料'))}：{card.get('metric', '指标')} {card.get('value', '未标数值')} {card.get('unit', '')}（{card.get('period', '时期未标')}）" for card in market)
    else:
        market_summary = "导入资料中暂未识别出结构化市场证据卡，需顾问从原始文件补充。"
    if comparable_market_pair(market):
        change_text = f"（{market[1]['value']} ÷ {market[0]['value']} − 1）× 100% = {((market[1]['value'] / market[0]['value'] - 1) * 100):+.1f}%。前两项对象、单位和整月月份相同，用于市场背景判断。"
    else:
        change_text = "当前结构化证据不足以自动比较市场变化。"
    input_source = data.get("input_source", "导入的客户测算 JSON")
    card_nodes = [
        {"id": f"market-card-{index}", "label": f"{card.get('id', '市场证据')}｜{card.get('metric', '指标')}", "kind": "evidence",
         "description": f"{card.get('value', '待核')} {card.get('unit', '')}，覆盖 {card.get('period', '待核')}。原文位置：{card.get('locator', '待核')}。",
         "source": card.get("report", input_source), "url": card.get("source_url"), "children": ["market"]}
        for index, card in enumerate(market)
    ]
    nodes = [
        {"id": "input" , "label": "原始研究要求", "kind": "source", "description": data["question"], "source": "创建项目时填写的研究要求", "children": ["requirements"]},
        {"id": "requirements", "label": "需求解读与可交付结论", "kind": "evidence", "description": "委员会需要决定是否授权改款预算及何时改变建议。以维持现款为比较对象，用上市后三年累计增量测算财务门槛，并单独核验市场证据能否支持销量。将建议、市场、测算和核实事项做成四页汇报。", "source": "项目研究要求、客户测算口径与四页模板", "children": ["market", "assumptions", "recommendation"]},
        *card_nodes,
        {"id": "market", "label": "汇总市场证据及口径", "kind": "evidence", "description": market_summary, "source": input_source, "children": ["market_change", "scope", "slide2"]},
        {"id": "market_change", "label": "市场数值比较", "kind": "calculation", "description": change_text, "source": "基于导入 JSON 中前两项数值计算", "children": ["slide2"]},
        {"id": "assumptions", "label": "客户测算输入", "kind": "source", "description": "从导入的客户测算文件提取一次性投入、单辆贡献和累计增量销量。", "source": input_source, "children": ["investment", "contribution", "sales"]},
        {"id": "investment", "label": f"一次性投入 {format_wan(cost)}", "kind": "客户输入", "description": f"上市前一次性改款投入 {format_wan(cost)}。", "source": "输入 JSON，one_time_cost_yuan", "children": ["breakeven", "net"]},
        {"id": "contribution", "label": f"单辆增量贡献 {contribution:,} 元", "kind": "客户输入", "description": f"每辆相对现款增量销量贡献 {contribution:,} 元。", "source": "输入 JSON，contribution_per_unit_yuan", "children": ["breakeven", "net"]},
        {"id": "sales", "label": f"当前销量假设 {sales:,} 辆", "kind": "客户输入", "description": f"上市后三年相对维持现款的累计增量销量为 {sales:,} 辆。", "source": "输入 JSON，active_incremental_units", "children": ["net"]},
        {"id": "breakeven", "label": f"盈亏平衡销量 {break_even:,} 辆", "kind": "calculation", "description": f"向上取整（{cost:,} 元 ÷ {contribution:,} 元/辆）= {break_even:,} 辆。", "source": "ceil(一次性投入 ÷ 单辆贡献)", "children": ["recommendation", "slide3"]},
        {"id": "net", "label": f"三年净贡献 {format_wan(net, signed=True)}", "kind": "calculation", "description": f"{sales:,} 辆 × {contribution:,} 元/辆 − {format_wan(cost)} = {format_wan(net, signed=True)}。", "source": "累计增量销量 × 单辆贡献 − 一次性投入", "children": ["recommendation", "slide3"]},
        {"id": "scope", "label": "市场证据能支持什么", "kind": "evidence", "description": "整月全国乘用车零售量用于描述市场背景。部分月按各自覆盖期单独列示。立项还需燃油 SUV 细分零售、目标车型销量基线、可归因的改款增量和经销商预测。", "source": "市场卡统计对象与时期，及客户决策问题", "children": ["recommendation", "slide2", "verification"]},
        {"id": "recommendation", "label": result["recommendation"] + "｜立项建议", "kind": "decision", "description": result["condition"], "source": "规则：净贡献为正且车型证据待核时分条件推进；净贡献为零或为负时暂缓立项。", "children": ["slide1", "verification", "outline"]},
        {"id": "verification", "label": "验证计划与预算复议", "kind": "decision", "description": "市场团队核对目标细分和竞品。产品与渠道团队分别验证现款基线、改款增量与订单。财务核对单辆贡献和投入后重算，再提交预算委员会。", "source": "市场证据缺口与客户测算敏感性", "children": ["slide4"]},
        {"id": "slide1", "label": "PPT 第 1 页｜预算建议", "kind": "report", "description": result["recommendation"] + "，含成立条件。", "source": "立项建议与客户假设", "children": ["outline"]},
        {"id": "slide2", "label": "PPT 第 2 页｜市场证据图表", "kind": "report", "description": "全国乘用车年度十二月对照及部分月 M03 口径说明，注明对象、时期、单位及出处。", "source": "M01、M02、M03 及协会网页", "children": ["outline"]},
        {"id": "slide3", "label": "PPT 第 3 页｜情景测算", "kind": "report", "description": f"销量、{break_even:,} 辆盈亏平衡销量及三年净贡献比较。", "source": "客户模拟数据与公式", "children": ["outline"]},
        {"id": "slide4", "label": "PPT 第 4 页｜立项前核实", "kind": "report", "description": "列出待补细分证据和它会怎样改变立项建议。", "source": "市场证据适用范围与决策规则", "children": ["outline"]},
        {"id": "outline", "label": "汇报提纲", "kind": "report", "description": "保留来源、计算公式、口径限制和销量变化条件。", "source": "全部四页输出内容", "children": []},
    ]
    if data.get("model"):
        codes = {}
        for line in data["model"]["code"].splitlines():
            if "=" in line:
                left,right = line.split("=",1)
                codes[left.split("[",1)[0].strip()] = right.strip()
        for node in nodes:
            if node["id"] in ("net","breakeven"):
                node["source"] = codes.get(node["id"],node["source"])
                node["description"] = node["label"] + "。执行代码 " + node["source"]
        for fact in data["model"].get("inputs",[]):
            if fact["id"] in ("sales","investment","contribution","expected","downside"):continue
            nodes.insert(2,dict(id=fact["id"],label=fact["name"],kind="source",
                description=f'{fact["value"]} {fact["unit"]}；{fact.get("note","")}',
                source=fact["source"],children=["net","breakeven"]))
    return nodes


def comparable_market_pair(cards: list[dict]) -> bool:
    if len(cards) < 2:
        return False
    first, second = cards[:2]
    periods = [str(card.get("period", "")) for card in (first, second)]
    return (
        bool(first.get("metric")) and first.get("metric") == second.get("metric")
        and bool(first.get("unit")) and first.get("unit") == second.get("unit")
        and all(len(period) >= 10 and "整月" in period and "部分" not in period for period in periods)
        and periods[0][5:7].isdigit() and periods[0][5:7] == periods[1][5:7]
        and all(isinstance(card.get("value"), (float, int)) for card in (first, second))
        and first["value"] > 0 and second["value"] >= 0
    )


def affected_by_change(changed_ids: list[str], nodes: list[dict[str, Any]]) -> list[str]:
    """Walk outgoing dependencies to determine precisely which nodes need refreshing."""
    edges = {node["id"]: node["children"] for node in nodes}
    visited = set(changed_ids)
    pending = list(changed_ids)
    while pending:
        for child in edges.get(pending.pop(), []):
            if child not in visited:
                visited.add(child)
                pending.append(child)
    return [node["id"] for node in nodes if node["id"] in visited]
