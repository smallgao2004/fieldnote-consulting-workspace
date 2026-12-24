from pathlib import Path
import json

from analysis import assess, make_dependency_nodes
from app import evidence_checks
from deliverables import build_deliverables, build_plan, build_template, money

root = Path(__file__).parent
outputs = root / "outputs"
excerpt = root / "inputs" / "协会原文摘录.md"
sources = [{"path": excerpt.name, "extension": ".md", "text": excerpt.read_text(encoding="utf-8")}] if excerpt.is_file() else []
template = root / "templates" / "四页客户汇报基础模板.pptx"
build_template(template)
for name, filename in (("baseline", "public.json"), ("downside", "public_downside.json")):
    data = json.loads((root / "inputs" / filename).read_text(encoding="utf-8"))
    data["input_source"] = f"inputs/{filename}"
    data["evidence_checks"] = evidence_checks(data["market_cards"], sources, online=False)
    assumptions = data["assumptions"]
    result = assess(assumptions["active_incremental_units"], assumptions["one_time_cost_yuan"], assumptions["contribution_per_unit_yuan"])
    build_deliverables(data, result, make_dependency_nodes(data, result), outputs / name, template_path=template)
    print(f"{name}: {result['sales_units']:,} 辆, {money(result['net_contribution_yuan'])}")

build_plan(root / "reports" / "产品方案与实施说明.docx")
print("已生成基准、下行 PPT/提纲、四页模板和产品方案文档。")
