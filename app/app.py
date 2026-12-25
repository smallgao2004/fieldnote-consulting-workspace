from __future__ import annotations

import json
import argparse
import mimetypes
import os
import re
import threading
import uuid
import base64
import zipfile
from io import BytesIO
from html import unescape
from html import escape
from copy import deepcopy
from datetime import datetime
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path
from xml.etree import ElementTree
from urllib.parse import parse_qs, quote, unquote, urlparse
from urllib.request import HTTPRedirectHandler, build_opener

from analysis import format_wan, assess, affected_by_change, make_dependency_nodes
from deliverables import build_deliverables, build_preview_pptx
from model_qa import ModelError, answer_with_model, configure_model, model_status


class NoRedirect(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        return None


def evidence_checks(cards: list, sources: list, online: bool) -> list:
    results = []
    opener = build_opener(NoRedirect)
    for card in cards:
        url = card.get("source_url", "")
        value = str(card.get("value", ""))
        unit = card.get("unit", "")
        metric = card.get("metric", "")
        period = card.get("period", "")
        valid = all((value, unit, metric, period))
        pattern = re.compile(r"(?<![\d.])" + re.escape(value) + r"\s*" + re.escape(unit) + r"(?!\d)")
        result = {"id": card.get("id"), "status": "待核对", "excerpt": "", "location": card.get("locator", "")}
        if valid:
            for file in sources:
                if file.get("extension") not in {".txt", ".md", ".html", ".htm", ".csv"}:
                    continue
                for line in file.get("text", "").splitlines():
                    if pattern.search(line) and ("零售" in line if "零售" in metric else metric in line):
                        result.update(status="本地匹配 · 待复核口径", excerpt=line.strip()[:240], location=file["path"])
                        break
                if result["excerpt"]:
                    break
        if online and valid and re.fullmatch(r"https://(?:www\.)?cada\.cn/Trends/info_\d+_\d+\.html", url):
            try:
                with opener.open(url, timeout=4) as response:
                    body = response.read(2_000_001)
                if len(body) > 2_000_000:
                    raise ValueError("网页正文过大")
                text = unescape(re.sub(r"<[^>]+>", "", body.decode("utf-8", "replace")))
                for match in pattern.finditer(text):
                    prefix = text[max(0, match.start()-65):match.start()]
                    if "乘用车" not in prefix or "零售" not in prefix or "零售" not in metric:
                        continue
                    dates = re.findall(r"\d{4}-\d{2}(?:-\d{2})?", period)
                    if not dates:
                        continue
                    month = int(dates[0][5:7])
                    if len(dates) == 2 and len(dates[0]) == len(dates[-1]) == 10:
                        begin, end = int(dates[0][-2:]), int(dates[-1][-2:])
                        if not re.search(fr"{month}月\s*{begin}\s*[-–—至]\s*{end}\s*日", prefix):
                            continue
                    elif not re.search(fr"(?<!\d){month}月", prefix):
                        continue
                    result.update(status="网页匹配 · 待复核口径", excerpt=re.sub(r"\s+", " ", prefix + text[match.start():match.end()+65]).strip())
                    break
            except (OSError, ValueError):
                if not result["excerpt"]:
                    result["status"] = "网页暂不可读取"
        results.append(result)
    return results


ROOT = Path(__file__).resolve().parent
INPUTS = ROOT / "inputs"
DATA_DIR = Path(os.environ["FIELDNOTE_DATA_DIR"]).resolve() if os.getenv("FIELDNOTE_DATA_DIR") else ROOT
OUTPUTS = DATA_DIR / "outputs"
STATE_FILE = DATA_DIR / "workspace_state.json"
STATE_LOCK = threading.RLock()
DEMO_ARCHIVE_ID = "demo-completed"
DEMO_DRAFT_TITLE = "2028 年燃油 SUV 改款 · 新建示例"
DEMO_ARCHIVE_TITLE = "2028 年燃油 SUV 改款 · 三方确认归档示例"
DEMO_QUESTION = "如果只剩一次改款机会，2028 年燃油 SUV 改款预算是否值得投入？三年累计增量销量降到多少辆会改变建议？"
DEMO_LINKS = ["https://cada.cn/Trends/info_91_10597.html", "https://www.cada.cn/Trends/info_91_10586.html"]
PROJECTS: dict[str, dict] = {}
ACTIVE_PROJECT_ID = ""
ACTIVE_ROLE = "consultant"
ACTIVE_STRATEGY = "base"
DATA: dict = {}
RESULT: dict = {}
NODES: list = []
COMMENTS: list = []
VERSIONS: list = []
STRATEGIES: list = []
TEXT_OVERRIDES: list = []

BASE_STRATEGY = {
    "id": "base",
    "name": "基准资料管理",
    "description": "按来源、统计对象、时期和单位分类，保留原始位置，标注部分时期和疑似重复。",
    "built_in": True,
}


def now_text() -> str:
    return datetime.now().astimezone().strftime("%Y-%m-%d %H:%M")


def case_filename(case_id: str) -> str:
    return "public_downside.json" if "DOWNSIDE" in case_id.upper() else "public.json"


def output_root(project_id: str, case_id: str) -> Path:
    if re.fullmatch(r"units-\d+-[0-9a-f]{6,8}", case_id):
        project_root = OUTPUTS if project_id == "fde02-suv" else OUTPUTS / "projects" / project_id
        directory = project_root / "scenarios" / case_id
        if len(case_id.rsplit("-", 1)[1]) == 8 or directory.exists():
            return directory
    case_folder = "downside" if "DOWNSIDE" in case_id.upper() else "baseline"
    if project_id == "fde02-suv":
        return OUTPUTS / case_folder
    return OUTPUTS / "projects" / project_id / case_folder


def read_case(case_id: str, question: str | None = None, sales_units: int | None = None, contribution: int | None = None) -> tuple[dict, dict, list]:
    data = json.loads((INPUTS / case_filename(case_id)).read_text(encoding="utf-8"))
    if question:
        data["question"] = question
    assumptions = data["assumptions"]
    if sales_units is not None:
        assumptions["active_incremental_units"] = sales_units
    if contribution is not None:
        assumptions["contribution_per_unit_yuan"] = contribution
    result = assess(assumptions["active_incremental_units"], assumptions["one_time_cost_yuan"], assumptions["contribution_per_unit_yuan"])
    nodes = make_dependency_nodes(data, result)
    return data, result, nodes


def extract_document_text(path: Path, raw: bytes) -> str:
    suffix = path.suffix.lower()
    if suffix in {".csv",".tsv",".xlsx",".pdf"}:
        from consult_core import decode
        return decode(path.name,raw)[:200_000]
    if suffix in {".json", ".md", ".txt", ".csv", ".html", ".htm", ".xml"}:
        text = raw.decode("utf-8-sig", errors="replace")
        if suffix in {".html", ".htm"}:
            text = re.sub(r"<[^>]+>", " ", text)
            text = unescape(text)
        return text[:200_000]
    if suffix == ".pdf":
        try:
            from pypdf import PdfReader
            return "\n".join(page.extract_text() or "" for page in PdfReader(BytesIO(raw)).pages)[:200_000]
        except Exception:
            return ""
    if suffix not in {".pptx", ".docx"}:
        return ""
    try:
        with zipfile.ZipFile(path, "r") as archive:
            candidates = [name for name in archive.namelist() if name.startswith("ppt/slides/slide") and name.endswith(".xml")] if suffix == ".pptx" else ["word/document.xml"]
            chunks = []
            for name in sorted(candidates):
                if name not in archive.namelist():
                    continue
                root = ElementTree.fromstring(archive.read(name))
                slide_text = [item.text or "" for item in root.iter() if item.tag.endswith("}t")]
                if suffix == ".pptx":
                    slide_number = re.search(r"slide(\d+)\.xml$", name)
                    marker = f"〔第 {slide_number.group(1)} 页〕\n" if slide_number else ""
                    chunks.append(marker + "　".join(slide_text))
                else:
                    chunks.extend(slide_text)
            return "\n".join(chunks)[:200_000]
    except (zipfile.BadZipFile, ElementTree.ParseError):
        return ""


def import_project_files(project_id: str, files: list[dict]) -> tuple[list[dict], list[tuple[str, dict]]]:
    if not files:
        return [], []
    if len(files) > 100:
        raise ValueError("一次最多导入 100 个文件。")
    destination = OUTPUTS / "projects" / project_id / "sources"
    destination.mkdir(parents=True, exist_ok=True)
    allowed = {".json", ".md", ".txt", ".csv", ".tsv", ".html", ".htm", ".xml", ".pptx", ".docx", ".xlsx", ".pdf"}
    imported, json_documents = [], []
    total_bytes = 0
    for item in files:
        relative = Path(str(item.get("path", item.get("name", ""))).replace("\\", "/"))
        if not relative.name or relative.is_absolute() or any(part in {"..", "."} for part in relative.parts):
            raise ValueError("资料文件路径无效。")
        if relative.suffix.lower() not in allowed:
            continue
        try:
            raw = base64.b64decode(item.get("content_base64", ""), validate=True)
        except (ValueError, TypeError):
            raise ValueError(f"文件内容无法读取：{relative.name}") from None
        total_bytes += len(raw)
        if total_bytes > 30_000_000:
            raise ValueError("所选资料总大小不能超过 30 MB。")
        target = (destination / relative).resolve()
        if not target.is_relative_to(destination.resolve()):
            raise ValueError("资料文件路径无效。")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
        text = extract_document_text(target, raw)
        record = {"name": relative.name, "path": relative.as_posix(), "extension": relative.suffix.lower(), "size": len(raw), "text": text}
        imported.append(record)
        if relative.suffix.lower() == ".json":
            try:
                payload = json.loads(raw.decode("utf-8-sig"))
            except (UnicodeDecodeError, json.JSONDecodeError):
                continue
            if isinstance(payload, dict) and isinstance(payload.get("assumptions"), dict):
                json_documents.append((relative.as_posix(), payload))
    if not imported:
        raise ValueError("文件夹中没有可读取的 JSON、Markdown、文本、CSV、网页或 Office 文件。")
    return imported, json_documents


def build_project_analysis(project_id: str, title: str, description: str, question: str, files: list[dict]) -> tuple[dict, list[dict], dict, list[dict], list[dict]]:
    imported, json_documents = import_project_files(project_id, files)
    if not json_documents:
        raise ValueError("已导入文件，但没有找到包含 assumptions 的 JSON 测算输入。请把客户测算 JSON 放入所选资料文件夹后重试。")
    scenario_docs = []
    for file_path, source in json_documents:
        data = deepcopy(source)
        data["question"] = question
        data["input_source"] = file_path
        data["project_title"] = title
        data.setdefault("market_cards", [])
        data["assumptions"].setdefault("active_incremental_units", data["assumptions"].get("expected_incremental_units", 0))
        case_id = data.get("case_id") or Path(file_path).stem
        data["case_id"] = case_id
        units = data["assumptions"].get("active_incremental_units", 0)
        scenario_label = "下行情景" if "downside" in file_path.lower() or "下行" in file_path or units == data["assumptions"].get("downside_incremental_units") else "基准情景"
        assumptions = data["assumptions"]
        required = ("one_time_cost_yuan", "contribution_per_unit_yuan", "active_incremental_units")
        if any(type(assumptions.get(key)) is not int for key in required) or assumptions["one_time_cost_yuan"] < 0 or assumptions["contribution_per_unit_yuan"] <= 0 or assumptions["active_incremental_units"] < 0:
            continue
        result = assess(int(assumptions["active_incremental_units"]), int(assumptions["one_time_cost_yuan"]), int(assumptions["contribution_per_unit_yuan"]))
        data["evidence_checks"] = evidence_checks(data["market_cards"], imported, online=False)
        nodes = make_dependency_nodes(data, result)
        for index, source_file in enumerate(imported):
            excerpt = re.sub(r"\s+", " ", source_file["text"]).strip()[:700]
            if not excerpt:
                excerpt = "已保存原始文件。当前版本未从此格式中提取可检索正文，请打开原件复核。"
            nodes.insert(index, {"id": f"source-file-{index+1}", "label": f"原始文件｜{source_file['path']}", "kind": "source", "description": excerpt, "source": source_file["path"], "children": []})
        scenario_docs.append({"id": case_id, "label": scenario_label, "file": file_path, "data": data, "assessment": result, "nodes": refresh_nodes(data, result, nodes)})
    if not scenario_docs:
        raise ValueError("JSON 文件缺少一次性投入、单辆贡献或当前销量等可计算字段。请检查客户测算资料。")
    scenario_docs.sort(key=lambda item: (item["label"] == "下行情景", item["file"].lower()))
    current = scenario_docs[0]
    project = {"id": project_id, "title": title, "description": description or f"基于导入的 {len(imported)} 份项目资料开展研究。", "created_at": now_text(), "updated_at": now_text(), "case_id": current["id"], "data": current["data"], "assessment": current["assessment"], "nodes": current["nodes"], "comments": [], "versions": [], "strategies": [deepcopy(BASE_STRATEGY)], "active_strategy": "base", "text_overrides": [], "source_files": imported, "scenarios": [{key: item[key] for key in ("id", "label", "file")} for item in scenario_docs], "question": question}
    return project, [item["data"] for item in scenario_docs], current["assessment"], current["nodes"], scenario_docs


def validated_template(project_id: str, relative: str) -> Path | None:
    if not relative:
        return None
    sources = (OUTPUTS / "projects" / project_id / "sources").resolve()
    template = (sources / relative).resolve()
    if not template.is_relative_to(sources) or not template.is_file() or template.suffix.lower() != ".pptx":
        raise ValueError("请在项目材料中指定有效的 PPTX 模板。")
    try:
        with zipfile.ZipFile(template) as archive:
            names = set(archive.namelist())
            slide_files = {name for name in names if re.fullmatch(r"ppt/slides/slide\d+\.xml", name)}
            if "ppt/presentation.xml" not in names or slide_files != {f"ppt/slides/slide{page}.xml" for page in range(1, 5)}:
                raise ValueError("请选择包含四页的 PowerPoint 模板。")
    except zipfile.BadZipFile as error:
        raise ValueError("模板无法读取，请选择有效的 PPTX 文件。") from error
    return template


def generate_project_report(project_id: str, title: str, description: str, question: str, files: list[dict], template_relative: str) -> tuple[dict, list[dict], Path]:
    generated_project, _, result, nodes, scenario_docs = build_project_analysis(project_id, title, description, question, files)
    if len(generated_project["data"].get("market_cards", [])) < 3:
        raise ValueError("汇报至少需要三条市场证据卡。请检查资料 JSON 的 market_cards 字段。")
    assumptions = generated_project["data"]["assumptions"]
    if not isinstance(assumptions.get("expected_incremental_units"), int) or not isinstance(assumptions.get("downside_incremental_units"), int):
        raise ValueError("汇报需要至少两个销量输入，请在客户 JSON 中提供 expected_incremental_units 和 downside_incremental_units。")
    template_path = validated_template(project_id, template_relative)
    generated_dir = OUTPUTS / "projects" / project_id / "generated"
    build_deliverables(generated_project["data"], result, nodes, generated_dir, template_path)
    for scenario in scenario_docs:
        build_deliverables(scenario["data"], scenario["assessment"], scenario["nodes"], output_root(project_id, scenario["id"]), template_path)
    generated_files = [
        {"name": "决策汇报.pptx", "path": "generated/决策汇报.pptx", "extension": ".pptx", "size": (generated_dir / "决策汇报.pptx").stat().st_size, "text": extract_document_text(generated_dir / "决策汇报.pptx", (generated_dir / "决策汇报.pptx").read_bytes()), "generated": True},
        {"name": "汇报提纲.md", "path": "generated/汇报提纲.md", "extension": ".md", "size": (generated_dir / "汇报提纲.md").stat().st_size, "text": (generated_dir / "汇报提纲.md").read_text(encoding="utf-8"), "generated": True},
    ]
    report = {
        "case_id": generated_project["case_id"],
        "data": generated_project["data"],
        "assessment": generated_project["assessment"],
        "nodes": generated_project["nodes"],
        "scenarios": [{"id": item["id"], "label": f"{item['assessment']['sales_units']:,} 辆销量试算", "file": item["file"], "sales_units": item["assessment"]["sales_units"], "net_contribution_yuan": item["assessment"]["net_contribution_yuan"]} for item in scenario_docs],
        "scenario_data": {item["id"]: {"data": deepcopy(item["data"]), "assessment": deepcopy(item["assessment"]), "nodes": deepcopy(item["nodes"])} for item in scenario_docs},
        "source_files": generated_project["source_files"],
        "generated_files": generated_files,
        "template_path": template_relative,
    }
    return report, scenario_docs, generated_dir


def store_submission_files(project_id: str, files: list[dict], category: str) -> list[dict]:
    if len(files) > 40:
        raise ValueError("每类交付物最多上传 40 个文件。")
    root = OUTPUTS / "projects" / project_id / "submissions" / category
    root.mkdir(parents=True, exist_ok=True)
    results, total = [], 0
    allowed = {".json", ".md", ".txt", ".csv", ".html", ".htm", ".xml", ".pptx", ".docx", ".pdf"}
    if category == "replies":
        allowed.update({".xlsx", ".png", ".jpg", ".jpeg", ".webp"})
    for item in files:
        relative = Path(str(item.get("path", item.get("name", ""))).replace("\\", "/"))
        if not relative.name or relative.is_absolute() or any(part in {"..", "."} for part in relative.parts):
            raise ValueError("交付物文件路径无效。")
        if relative.suffix.lower() not in allowed:
            if category == "replies":
                raise ValueError(f"不支持此附件格式：{relative.name}")
            continue
        try:
            raw = base64.b64decode(item.get("content_base64", ""), validate=True)
        except (ValueError, TypeError):
            raise ValueError(f"文件内容无法读取：{relative.name}") from None
        total += len(raw)
        if total > 20_000_000:
            raise ValueError("每类交付物总大小不能超过 20 MB。")
        target = (root / relative).resolve()
        if not target.is_relative_to(root.resolve()):
            raise ValueError("交付物文件路径无效。")
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
        stored_relative = relative.parent / f"{uuid.uuid4().hex[:8]}_{relative.name}"
        stored_target = root / stored_relative
        if stored_target != target:
            target.rename(stored_target)
        text = extract_document_text(stored_target, raw)
        results.append({"name": relative.name, "path": stored_relative.as_posix(), "extension": relative.suffix.lower(), "size": len(raw), "text": text})
    return results


def active_project() -> dict:
    return PROJECTS[ACTIVE_PROJECT_ID]


def persist_active() -> None:
    if ACTIVE_PROJECT_ID == DEMO_ARCHIVE_ID:
        project=active_project()
        project['comments']=COMMENTS
        save_discussion(project)
        return
    project = active_project()
    project.update({
        "case_id": DATA["case_id"],
        "data": deepcopy(DATA),
        "assessment": deepcopy(RESULT),
        "nodes": deepcopy(NODES),
        "comments": COMMENTS,
        "versions": deepcopy(VERSIONS),
        "strategies": deepcopy(STRATEGIES),
        "active_strategy": ACTIVE_STRATEGY,
        "text_overrides": deepcopy(TEXT_OVERRIDES),
        "updated_at": now_text(),
    })
    save_projects()


def write_json(path: Path, content: dict) -> None:
    path.parent.mkdir(parents=True, exist_ok=True)
    temporary = path.with_suffix(path.suffix + ".tmp")
    temporary.write_text(json.dumps(content, ensure_ascii=False, indent=2), encoding="utf-8")
    temporary.replace(path)


def refresh_nodes(data: dict, assessment: dict, nodes: list) -> list:
    if data.get("domain")=="general":
        return deepcopy(nodes)
    files = [deepcopy(node) for node in nodes if node["id"].startswith("source-file-")]
    derived = make_dependency_nodes(data, assessment)
    for file in files:
        if file["source"] == data.get("input_source"):
            file["children"] = ["assumptions", *[node["id"] for node in derived if node["id"].startswith("market-card-")]]
    return files + derived


def activate_project(project_id: str, case_override: str | None = None) -> None:
    global ACTIVE_PROJECT_ID, DATA, RESULT, NODES, COMMENTS, VERSIONS, STRATEGIES, ACTIVE_STRATEGY, TEXT_OVERRIDES
    if project_id not in PROJECTS:
        raise KeyError(project_id)
    if ACTIVE_PROJECT_ID in PROJECTS:
        persist_active()
    ACTIVE_PROJECT_ID = project_id
    project = PROJECTS[project_id]
    if case_override and project_id != DEMO_ARCHIVE_ID:
        scenario = project.get("scenario_data", {}).get(case_override)
        if scenario:
            project["case_id"] = case_override
            project["data"] = deepcopy(scenario["data"])
            project["assessment"] = deepcopy(scenario["assessment"])
            project["nodes"] = deepcopy(scenario["nodes"])
    DATA = deepcopy(project["data"])
    RESULT = deepcopy(project["assessment"])
    NODES = deepcopy(project["nodes"])
    if RESULT:
        RESULT = assess(RESULT["sales_units"], RESULT["one_time_cost_yuan"], RESULT["contribution_per_unit_yuan"], DATA.get("model"))
        RESULT.update(DATA.get("decision_wording", {}))
        NODES = refresh_nodes(DATA, RESULT, NODES)
    COMMENTS = project["comments"]
    VERSIONS = project["versions"]
    STRATEGIES = project["strategies"]
    ACTIVE_STRATEGY = project["active_strategy"]
    TEXT_OVERRIDES = project.get("text_overrides", [])
    if project_id != DEMO_ARCHIVE_ID:
        project["updated_at"] = now_text()


def validate_project_links(links: list) -> list[str]:
    if not isinstance(links, list) or len(links) > 20:
        raise ValueError("一次最多添加 20 个网页链接。")
    validated = []
    for link in links:
        if not isinstance(link, str):
            raise ValueError("请输入有效的 HTTP 或 HTTPS 网页链接。")
        link = link.strip()
        try:
            parsed = urlparse(link)
            valid = (len(link) <= 2048 and not any(char.isspace() or ord(char) < 32 for char in link)
                     and parsed.scheme in {"http", "https"} and bool(parsed.hostname)
                     and parsed.username is None and parsed.password is None and parsed.port != 0)
        except ValueError:
            valid = False
        if not valid:
            raise ValueError("请输入有效的 HTTP 或 HTTPS 网页链接。")
        if link not in validated:
            validated.append(link)
    return validated


def project_summary(project: dict) -> dict:
    current = project.get("final_report") or project
    assessment = current.get("assessment")
    return {
        "domain": current["data"].get("domain","financial"),
        "id": project["id"],
        "demo_archive": project["id"] == DEMO_ARCHIVE_ID,
        "example_copy": bool(project.get("example_copy")),
        "guided_from_zero": bool(project.get("guided_from_zero")),
        "collaboration_demo": bool(project.get("collaboration_demo")),
        "tour_stage":project.get("tour_stage",0),
        "archived_at": project.get("archived_at"),
        "title": project["title"],
        "description": project["description"],
        "question": current["data"]["question"],
        "status": project.get("status", "review"),
        "progress": project_progress(project),
        "case_id": project["case_id"],
        "sales_units": assessment.get("sales_units") if assessment else None,
        "net_contribution_yuan": assessment.get("net_contribution_yuan") if assessment else None,
        "updated_at": project["updated_at"],
        "versions_count": len(project["versions"]),
        "comments_count": len(project["comments"]),
        "pending_comments": sum(not item["resolved"] for item in project["comments"]),
        "scenarios": project.get("scenarios", []),
        "source_files_count": len(project.get("source_files", [])),
        "source_links": project.get("source_links", []),
        "template_path": project.get("template_path", ""),
        "source_files": [{key: value for key, value in item.items() if key != "text"} for item in project.get("source_files", [])],
        "consultant_process": [{key: value for key, value in item.items() if key != "text"} for item in project.get("consultant_process", [])],
        "consultant_results": [{key: value for key, value in item.items() if key != "text"} for item in project.get("consultant_results", [])],
        "generated_files": [{key: value for key, value in item.items() if key != "text"} for item in project.get("generated_files", [])],
    }


def strategy_snapshot() -> dict:
    current = next((strategy for strategy in STRATEGIES if strategy["id"] == ACTIVE_STRATEGY), STRATEGIES[0])
    return {"strategies": STRATEGIES, "strategy": current}


REVIEW_ROLES = {"consultant", "manager", "committee"}


def request_recipient(comment: dict) -> str | None:
    return comment.get("recipient") or ("consultant" if comment["role"] in {"manager", "committee"} or comment.get("selected_text") else None)


def public_comment(item: dict, role: str) -> dict:
    item = __import__('report_edits').public_comment(item)
    return {key:value for key,value in item.items() if role=='consultant' or key not in ('ai_thread','ai_proposal')}


def requests_for(comments: list, role: str) -> list:
    return [public_comment(item,role) for item in comments if request_recipient(item) and role in (item["role"], request_recipient(item))]


def project_progress(project: dict) -> dict:
    review = project.get("manager_review") or {}
    approved = project.get("approved_report") or {}
    final = project.get("final_report") or {}
    stage = ("completed" if final.get("completed_at") else
             "delivery" if final.get("sent_at") else
             "exported" if final.get("exported_at") else "confirmed") if final else review.get("status", "draft")
    return {
        "stage": stage,
        "submitted_at": review.get("submitted_at"),
        "approved_at": approved.get("approved_at"),
        "confirmed_at": final.get("confirmed_at"),
        "exported_at": final.get("exported_at"),
        "sent_at": final.get("sent_at"),
        "receipts": final.get("receipts", {}),
        "completed_at": final.get("completed_at"),
    }


FINAL_FILES = ("决策汇报.pptx", "最终决策报告.md", "汇报提纲.md")
FINAL_RECIPIENTS = {"manager", "committee"}
FINAL_REPLACEMENT_TYPES = {FINAL_FILES[0]: {".pptx"},
                           FINAL_FILES[1]: {".md", ".txt", ".pdf", ".docx"},
                           FINAL_FILES[2]: {".md", ".txt", ".pdf", ".docx"}}


def replace_final_file(directory: Path, name: str, upload: dict) -> dict:
    if not isinstance(upload, dict) or not isinstance(upload.get("path"), str):
        raise ValueError("请选择本地文件。")
    original_name = Path(upload["path"].replace("\\", "/")).name
    suffix = Path(original_name).suffix.lower()
    if suffix not in FINAL_REPLACEMENT_TYPES[name]:
        raise ValueError("请选择该交付项支持的文件格式。")
    raw = base64.b64decode(upload.get("content_base64", ""), validate=True)
    if not 0 < len(raw) <= 20_000_000:
        raise ValueError("替换文件大小须在 20 MB 以内，且文件不能为空。")
    if suffix in {".pptx", ".docx"}:
        required = "ppt/presentation.xml" if suffix == ".pptx" else "word/document.xml"
        with zipfile.ZipFile(BytesIO(raw)) as archive:
            if required not in archive.namelist():
                raise ValueError("选中的 Office 文件格式不正确。")
    elif suffix == ".pdf" and not raw.startswith(b"%PDF-"):
        raise ValueError("选中的文件不是有效的 PDF。")
    path = f"replacement-{uuid.uuid4().hex}{suffix}"
    (directory / path).write_bytes(raw)
    return {"path": path, "name": original_name}


def approved_snapshot(project: dict) -> dict | None:
    approved = project.get("approved_report")
    if not approved or not approved.get("assessment") or "data" in approved:
        return approved
    path = OUTPUTS / "projects" / project["id"] / "reviews" / approved["id"] / "approved" / "current.json"
    if path.is_file():
        snapshot = json.loads(path.read_text(encoding="utf-8"))
        return {**approved, "data": snapshot["data"], "nodes": snapshot["dependencies"]}
    return approved


def committee_report(approved: dict, units: int) -> dict:
    data = deepcopy(approved["data"])
    baseline = approved["assessment"]
    result = deepcopy(baseline) if units == baseline["sales_units"] else assess(
        units, baseline["one_time_cost_yuan"], baseline["contribution_per_unit_yuan"], data.get("model"))
    data["assumptions"]["active_incremental_units"] = units
    if units!=baseline["sales_units"]:
        data["committee_scenario"]={"reviewed_sales":baseline["sales_units"],"selected_sales":units,"method":"沿用经理批准稿的已核验代码"}
        data["decision_wording"]={"recommendation":result["recommendation"],"condition":result["condition"]}
        if len(data.get("report_sections",[]))>=2:
            data["report_sections"][0]["body"]=result["recommendation"]
            data["report_sections"][1]["body"]=result["condition"]
        for fact in data.get("analysis_facts",[]):
            if fact["id"]=="sales":
                fact.update(value=str(units),source="委员会销量试算输入",note="按经理批准稿的相同口径调整销量；原始输入仍保留在原件。")
        if data.get("analysis_code"):
            from consult_core import calculate
            data["analysis_outputs"]=calculate(data.get("analysis_facts",[]),data["analysis_code"])
        data.setdefault("review_record",{})["committee_trial"]="委员会仅变更销量，按已复核的原代码重算；原始经理批准稿保持不变。"
    nodes = refresh_nodes(data, result, approved["nodes"])
    if units != baseline["sales_units"]:
        next(node for node in nodes if node["id"] == "sales")["source"] = "委员会输入的销量"
    return {**workbench.clean_review(approved), "data": data, "assessment": result, "nodes": nodes}


def save_projects() -> None:
    records = [project for project in PROJECTS.values() if project["id"] != DEMO_ARCHIVE_ID]
    active = ACTIVE_PROJECT_ID if ACTIVE_PROJECT_ID != DEMO_ARCHIVE_ID else ""
    write_json(STATE_FILE, {"active_project_id": active, "projects": records})


def workspace_project_summaries() -> list:
    projects = (project for project in PROJECTS.values() if project["id"] != DEMO_ARCHIVE_ID)
    return [project_summary(project) for project in sorted(projects, key=lambda item: item["updated_at"], reverse=True)]


def demo_project_payload(title: str) -> dict:
    files = []
    for name in ("brief.md", "public.json", "public_downside.json", "协会原文摘录.md"):
        files.append({"path": name, "content_base64": base64.b64encode((INPUTS / name).read_bytes()).decode("ascii")})
    template = ROOT / "templates" / "四页客户汇报基础模板.pptx"
    template_path = "__template__/" + template.name
    files.append({"path": template_path, "content_base64": base64.b64encode(template.read_bytes()).decode("ascii")})
    return {
        "title": title, "question": DEMO_QUESTION,
        "description": "赛题 02 的燃油 SUV 改款立项评估。使用比赛模拟的客户试算，结合中国汽车流通协会的市场资料。",
        "source_links": DEMO_LINKS, "files": files, "template_path": template_path,
    }


def demo_listing():
    archived=PROJECTS.get(DEMO_ARCHIVE_ID)
    return dict(draft_title=DEMO_DRAFT_TITLE, archived=project_summary(archived)
                if archived and project_progress(archived)['stage']=='completed' else None)


def demo_template():
    data=demo_project_payload(DEMO_DRAFT_TITLE)
    data["files"]=[f["path"] for f in data["files"]]
    data["scope_note"]=json.loads((ROOT/'examples'/'guided-review.json').read_text(encoding="utf8"))["scope_note"]
    return data


def replay_review(p,revision):
    """Reuse only the unchanged sample's recorded review, with its original date."""
    import project_pipeline as pipeline
    require=pipeline.require
    require(p.get("example_copy") and not p.get("final_report") and not p.get("manager_review"),"仅供未送审的体验副本使用。")
    require(pipeline.JOBS.get(p['id'],{}).get('status')!='running',"请等待当前分析完成。")
    run=deepcopy(pipeline.ensure(p))
    require(run['revision']==revision and run['status']=='confirmed','请先确认当前副本的数据。')
    sample=json.loads((ROOT/'examples'/'guided-review.json').read_text(encoding='utf8'))
    same="副本内容已调整。请退出引导，在分析与计算中重新生成并独立复核。"
    original=demo_project_payload(DEMO_DRAFT_TITLE)
    require(p['question']==original['question'] and p['case_id']=='FDE-02' and len(p['source_files'])==len(original['files']),same)
    for file in original['files']:
        path=OUTPUTS/'projects'/p['id']/'sources'/file['path']
        require(path.is_file() and path.read_bytes()==base64.b64decode(file['content_base64']),same)
    require(all(run[k]==sample[k] for k in ('facts','scope_note','code')),same)
    def canonical(rows):
        return [{k:v for k,v in row.items() if k!='display'} for row in rows]
    require(canonical(pipeline.execute(run))==canonical(sample['outputs'])==canonical(run['outputs']) and sample['check']['ok'],same)
    run['sections']=sample['sections']
    require(not pipeline.numeric_review(p,run),same)
    run['check']={**sample['check'],'replay':True,'note':'体验回放 · 原案例复核意见。'+sample['check']['note']}
    run['history'].append(dict(at=pipeline.now(),text='副本已重新计算。数据、代码和结果均与原案例一致，沿用原案例独立复核记录。'))
    pipeline.commit(__import__(__name__),p,run)


def create_project(payload: dict, project_id: str | None = None, pair=None, example=False) -> dict:
    global ACTIVE_ROLE
    name = payload.get("title", "").strip()
    question = payload.get("question", "").strip()
    files=payload.get("files",[])
    if not name:
        name=(question.split("？")[0][:48] if question else Path(files[0].get("path","咨询项目")).stem if files else "咨询项目")
    if not question:
        question=("围绕"+name+"明确咨询目标、范围和所需证据。" if not files else "依据所附原始资料识别客户需要作出的决定，核对关键数据和约束，提出有依据的咨询建议。")
    if not files and not payload.get("question","").strip() and not payload.get("title","").strip():
        raise ValueError("请添加资料或写下咨询问题。")
    if len(name) > 100 or len(question) > 1000:
        raise ValueError("项目名称最多 100 字，研究问题最多 1,000 字。")
    description = payload.get("description", "").strip()
    project_id = project_id or f"project-{uuid.uuid4().hex[:8]}"
    links = validate_project_links(payload.get("source_links", []))
    from project_pipeline import import_general
    recognized=False
    for file in files:
        if Path(file.get("path",file.get("name",""))).suffix.lower()==".json":
            try:
                doc=json.loads(base64.b64decode(file.get("content_base64","")).decode("utf-8-sig"))
                a=doc.get("assumptions",{})
                if all(k in a for k in ("one_time_cost_yuan","contribution_per_unit_yuan","expected_incremental_units","downside_incremental_units")) and len(doc.get("market_cards",[]))>=3:
                    recognized=True
            except (ValueError,TypeError,AttributeError):pass
    if recognized:
        report, _, _ = generate_project_report(project_id, name, description, question, files, payload.get("template_path", ""))
    else:
        report=import_general(__import__(__name__),project_id,name,description,question,files,payload.get("template_path",""))
    project = {
        **report, "id": project_id, "title": name, "question": question,
        "description": description or "从指定资料和研究要求生成的汇报项目。顾问复核后可分享给项目经理和产品委员会。",
        "created_at": now_text(), "updated_at": now_text(), "status": "汇报已生成，待顾问复核" if recognized else "项目已建立，待核对资料与生成",
        "comments": [], "versions": [], "strategies": [deepcopy(BASE_STRATEGY)],
        "active_strategy": "base", "text_overrides": [], "source_links": links,
        "consultant_process": [], "consultant_results": [],
    }
    project["origin"]=dict(title=payload.get("title",""),question=payload.get("question",""),description=description,files=[f["path"] for f in project["source_files"]],at=project["created_at"],links=links)
    if example:project['example_copy']=True
    if pair:local_models.save_override(project_id,pair)
    PROJECTS[project_id] = project
    activate_project(project_id)
    ACTIVE_ROLE = "consultant"
    create_version(label=f"汇报初稿 · 销量 {RESULT['sales_units']:,} 辆" if RESULT else "项目建立 · 待核验资料")
    import project_pipeline
    project_pipeline.ensure(project)
    persist_active()
    return make_response()


def load_demo_archive() -> None:
    archive = ROOT / "examples" / "completed-project.zip"
    with zipfile.ZipFile(archive) as package:
        project = json.loads(package.read("project.json"))
        if project["id"] != DEMO_ARCHIVE_ID or project_progress(project)["stage"] != "completed":
            raise ValueError("归档示例无效。")
        directory = OUTPUTS / "projects" / DEMO_ARCHIVE_ID
        package.extractall(directory, members=[name for name in package.namelist() if name != "project.json"])
    discussions=DATA_DIR/'demo_discussions.json'
    if discussions.is_file():
        project['qa_chats']=json.loads(discussions.read_text(encoding='utf8'))['chats']
    activity=DATA_DIR/'demo_activity.json'
    if activity.is_file():
        saved=json.loads(activity.read_text(encoding='utf8'))
        for key in ('comments','qa_chats','assistant_threads'):
            if key in saved:project[key]=saved[key]
    PROJECTS[DEMO_ARCHIVE_ID] = project


def save_discussion(project):
    if project['id']==DEMO_ARCHIVE_ID:
        # Keep discussions separate from the immutable completed case and its signed files.
        write_json(DATA_DIR/'demo_activity.json',{key:project.get(key,{} if key=='assistant_threads' else [])
                   for key in ('comments','qa_chats','assistant_threads')})
    else:
        save_projects()


def request_messages(comment: dict) -> list:
    if "messages" in comment:
        return comment["messages"]
    if not comment.get("reply"):
        return []
    return [{"role": "consultant", "text": comment["reply"], "files": comment.get("reply_files", []),
             "replacement_text": comment.get("replacement_text", "")}]


import workbench
import local_models

def make_response(role=None) -> dict:
    project = active_project()
    role=role or ACTIVE_ROLE
    if role in ('manager','committee'):
        return workbench.projection(__import__(__name__),project,role)
    final = project.get("final_report")
    return {
        "workbench": workbench.workspace(project),
        "origin":project.get("origin") or dict(title=project["title"],question=project["question"],description=project["description"],files=[f['path'] for f in project['source_files']],at=project.get('created_at')),
        "recorded_chats":[] if project["id"]==DEMO_ARCHIVE_ID else [c for c in project.get('qa_chats',[]) if 'consultant' in c['participants']],
        "pipeline": __import__("project_pipeline").public(__import__(__name__),project),
        "project": project_summary(project),
        "projects": workspace_project_summaries(),
        "data": final["data"] if final else DATA,
        "assessment": final["assessment"] if final else RESULT,
        "nodes": final["nodes"] if final else NODES,
        "comments": [public_comment(c, role) for c in COMMENTS if "consultant" in (c["role"],request_recipient(c))],
        "report_revision": __import__("report_edits").revision(project),
        "versions": VERSIONS,
        "text_overrides": TEXT_OVERRIDES,
        "submissions": {"process": active_project().get("consultant_process", []), "results": active_project().get("consultant_results", []), "generated": active_project().get("generated_files", [])},
        "role": role,
        "manager_review": workbench.clean_review(project.get("manager_review")),
        "approved_report": workbench.clean_review(project.get("approved_report")),
        "final_report": active_project().get("final_report"),
        "progress": project_progress(active_project()),
        **strategy_snapshot(),
    }


def submit_for_manager() -> dict:
    project = active_project()
    __import__("project_pipeline").require_review(project)
    review = {
        "id": uuid.uuid4().hex,
        "status": "pending",
        "basis": workbench.snapshot(project),
        "submitted_at": now_text(),
        "assessment": deepcopy(RESULT),
        "data": deepcopy(DATA),
        "nodes": deepcopy(NODES),
        "scenarios": deepcopy(project.get("scenarios", [])),
        "results": deepcopy([item for item in project.get("consultant_results", []) if not item.get("generated")]),
        "process": deepcopy(project.get("consultant_process", [])),
        "note": "",
    }
    if RESULT or DATA.get("domain")=="general":
        directory = OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "reviews" / review["id"] / "submitted"
        template = project.get("template_path")
        build_deliverables(DATA, RESULT, NODES, directory,
                           OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "sources" / template if template else None)
    import shutil
    original=OUTPUTS/"projects"/ACTIVE_PROJECT_ID/"sources"
    if original.is_dir():
        shutil.copytree(original,original.parent/"reviews"/review["id"]/"sources")
    project["manager_review"] = review
    project["status"] = "待项目经理审阅"
    return review


def search_results(query: str) -> list[dict]:
    normalized = re.sub(r"[？?，,。:：]", " ", query).strip().lower()
    terms = [item for item in re.split(r"\s+", normalized) if len(item) > 1]
    stop_words = {"哪些", "什么", "怎么", "如何", "这个", "那个", "可以", "需要", "请问", "帮我", "查找", "查看", "内容", "资料", "相关", "说明"}
    for phrase in re.findall(r"[\u3400-\u9fff]+", normalized):
        terms.extend(phrase[index:index + size] for size in (2, 3) for index in range(max(0, len(phrase) - size + 1)))
    terms = list(dict.fromkeys(term for term in terms if term not in stop_words and len(term) > 1))
    scored = []
    for node in NODES:
        searchable = f"{node['label']} {node['description']} {node['source']}".lower()
        score = sum(2 if term in node["label"].lower() else 1 for term in terms if term in searchable)
        if score:
            scored.append((score, node))
    return [node for _, node in sorted(scored, key=lambda item: (-item[0], NODES.index(item[1])))[:10]]


def regenerate_current_report(data: dict, result: dict, nodes: list) -> Path:
    export_dir = output_root(ACTIVE_PROJECT_ID, data["case_id"])
    template = active_project().get("template_path")
    template_path = OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "sources" / template if template else None
    build_deliverables(data, result, nodes, export_dir, template_path)
    return export_dir


def create_version(label: str | None = None) -> dict:
    index = len(VERSIONS) + 1
    if RESULT is None:
        if DATA.get("domain")=="general" and DATA.get("review_record",{}).get("ok"):
            export_dir=output_root(ACTIVE_PROJECT_ID,DATA["case_id"])
            build_deliverables(DATA,None,NODES,export_dir)
            active_project()["generated_files"]=[dict(name=name,path=(export_dir/name).relative_to(OUTPUTS/"projects"/ACTIVE_PROJECT_ID).as_posix(),extension=Path(name).suffix,size=(export_dir/name).stat().st_size,text=extract_document_text(export_dir/name,(export_dir/name).read_bytes()),generated=True) for name in ("决策汇报.pptx","汇报提纲.md")]
        version = {"id": f"{ACTIVE_PROJECT_ID}-{index}", "case_id": DATA.get("case_id", "UNANALYZED"), "label": label or f"项目修订 {index}", "description": f"顾问处理审阅意见 · {now_text()}", "stale": False}
        archive = (OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "review_versions" if version["case_id"]=="UNANALYZED" else output_root(ACTIVE_PROJECT_ID,DATA["case_id"])/"versions") / version["id"]
        archive.mkdir(parents=True, exist_ok=True)
        if DATA.get("review_record",{}).get("ok"):
            build_deliverables(DATA,None,NODES,archive)
        write_json(archive / "snapshot.json", {"project": deepcopy(active_project()), "data": deepcopy(DATA), "assessment": None, "dependencies": deepcopy(NODES), "text_overrides": deepcopy(TEXT_OVERRIDES)})
        VERSIONS.append(version)
        persist_active()
        return version
    version = {
        "id": f"{ACTIVE_PROJECT_ID}-{index}",
        "case_id": DATA["case_id"],
        "label": label or f"版本 {index} · {RESULT['sales_units']:,} 辆",
        "description": f"净贡献 {format_wan(RESULT['net_contribution_yuan'], signed=True)} · {now_text()}",
        "stale": False,
    }
    export_dir = regenerate_current_report(DATA, RESULT, NODES)
    template_path = (OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "sources" / active_project()["template_path"]).resolve() if active_project().get("template_path") else None
    archive = export_dir / "versions" / version["id"]
    build_deliverables(DATA, RESULT, NODES, archive, template_path)
    write_json(archive / "snapshot.json", {
        "project": deepcopy(active_project()),
        "data": deepcopy(DATA),
        "assessment": deepcopy(RESULT),
        "dependencies": deepcopy(NODES),
        "text_overrides": deepcopy(TEXT_OVERRIDES),
    })
    VERSIONS.append(version)
    relative_root = export_dir.relative_to(OUTPUTS / "projects" / ACTIVE_PROJECT_ID).as_posix()
    active_project()["generated_files"] = [{"name": "决策汇报.pptx", "path": f"{relative_root}/决策汇报.pptx", "extension": ".pptx", "size": (export_dir / "决策汇报.pptx").stat().st_size, "text": extract_document_text(export_dir / "决策汇报.pptx", (export_dir / "决策汇报.pptx").read_bytes()), "generated": True}, {"name": "汇报提纲.md", "path": f"{relative_root}/汇报提纲.md", "extension": ".md", "size": (export_dir / "汇报提纲.md").stat().st_size, "text": (export_dir / "汇报提纲.md").read_text(encoding="utf-8"), "generated": True}]
    persist_active()
    return version


def resolve_wording(text: str, current: dict, field: str) -> dict:
    command = re.fullmatch(r"(?:请\s*)?(?:统一\s*(?:修改|替换)?\s*[：:]?\s*)?(?:将|把)\s*(.+?)\s*(?:统一)?(?:改为|替换为|改成|换成)\s*(.+?)[。！!]?", text)
    if not command:
        if re.match(r"^(?:请\s*)?(?:统一|把|将|改为|改成|替换为)", text):
            raise ValueError("请直接填写最终文字，或写明「把旧词改为新词」。")
        return {field: text}
    old, new = (part.strip().strip('“”‘’「」"\'').strip() for part in command.groups())
    if not old or not new or old == new:
        raise ValueError("请提供不同的原词和替换词。")
    fields = ("recommendation", "condition") if field == "all" else (field,)
    changes = {key: current[key].replace(old, new) for key in fields if old in current[key]}
    if not changes:
        raise ValueError("在所选范围里没有找到原词，请检查原文和修改范围。")
    return changes


def update_current_wording(changes: dict) -> list:
    if all(RESULT[key] == text for key, text in changes.items()):
        raise ValueError("修改后的文字和当前内容相同。")
    data = deepcopy(DATA)
    data.setdefault("decision_wording", {}).update(changes)
    return update_current_report(data, {**RESULT, **changes}, ["recommendation"])


def update_current_assumptions(sales: int, contribution: int, cost: int, changed: str) -> list:
    result = assess(sales, cost, contribution, DATA.get("model"))
    data = deepcopy(DATA)
    if assess(RESULT["sales_units"], RESULT["one_time_cost_yuan"], RESULT["contribution_per_unit_yuan"], DATA.get("model"))["recommendation"] != result["recommendation"]:
        data.pop("decision_wording", None)
    wording = data.get("decision_wording", {})
    if "condition" in wording:
        wording.pop("condition")
    result.update(wording)
    data["assumptions"].update(active_incremental_units=sales, one_time_cost_yuan=cost,
                               contribution_per_unit_yuan=contribution)
    return update_current_report(data, result, [changed])


def update_current_report(data: dict, result: dict, changed: list) -> list:
    global DATA, RESULT, NODES
    nodes = refresh_nodes(data, result, NODES)
    export_dir = regenerate_current_report(data, result, nodes)
    project = active_project()
    case_id = data["case_id"]
    snapshot_version = next((item for item in reversed(VERSIONS) if item["case_id"] == case_id), None)
    DATA, RESULT, NODES = data, result, nodes
    if case_id in project.get("scenario_data", {}):
        project["scenario_data"][case_id] = {"data": deepcopy(DATA), "assessment": deepcopy(RESULT), "nodes": deepcopy(NODES)}
    for scenario in project.get("scenarios", []):
        if scenario["id"] == case_id:
            scenario.update(sales_units=result["sales_units"], net_contribution_yuan=result["net_contribution_yuan"])
    create_version(label="顾问修订 · 更新测算或报告文字")
    return affected_by_change(changed, NODES)


def recalculate_project(sales: int, contribution: int, cost: int) -> tuple[dict, list]:
    global DATA, RESULT, NODES
    previous = DATA, RESULT, NODES
    project = active_project()
    new_data = deepcopy(DATA)
    scenario_id = f"units-{sales}-{uuid.uuid4().hex[:8]}"
    new_data["case_id"] = scenario_id
    new_data["assumptions"].update(active_incremental_units=sales, contribution_per_unit_yuan=contribution, one_time_cost_yuan=cost)
    assessment = assess(sales, cost, contribution, new_data.get("model"))
    keys = {"sales": "sales_units", "investment": "one_time_cost_yuan", "contribution": "contribution_per_unit_yuan"}
    changed = [node for node, field in keys.items() if assessment[field] != RESULT[field]]
    if not changed:
        raise ValueError("试算输入没有变化。")
    new_data.pop("decision_wording", None)
    nodes = refresh_nodes(new_data, assessment, NODES)
    DATA, RESULT, NODES = new_data, assessment, nodes
    try:
        label = f"销量 {sales:,} 辆试算"
        version = create_version(label=label)
    except Exception:
        DATA, RESULT, NODES = previous
        raise
    project.setdefault("scenario_data", {})[scenario_id] = {"data": deepcopy(DATA), "assessment": deepcopy(RESULT), "nodes": deepcopy(NODES)}
    project.setdefault("scenarios", []).append({"id": scenario_id, "label": label, "file": "顾问新增试算", "sales_units": sales, "net_contribution_yuan": RESULT["net_contribution_yuan"]})
    persist_active()
    return version, affected_by_change(changed, NODES)


def initialise(*, include_demo: bool = True) -> None:
    import local_models
    local_models.load_credentials(DATA_DIR/"private"/"project_api.bin")
    local_models.start()
    global PROJECTS, ACTIVE_PROJECT_ID
    if STATE_FILE.is_file():
        saved = json.loads(STATE_FILE.read_text(encoding="utf-8"))
        records = saved.get("projects", [])
        PROJECTS = {record["id"]: record for record in records if record.get("id") and (record.get("source_files") or record.get("consultant_process") or record.get("consultant_results") or (record.get("data", {}).get("domain") == "general" and record.get("question")))}
        for project in PROJECTS.values():
            for comment in project["comments"]:
                if comment.get("confirmed_at"):comment["resolved"]=True
        ACTIVE_PROJECT_ID = saved.get("active_project_id", "")
        if len(PROJECTS) != len(records):
            write_json(STATE_FILE, {"active_project_id": ACTIVE_PROJECT_ID if ACTIVE_PROJECT_ID in PROJECTS else "", "projects": list(PROJECTS.values())})
    else:
        PROJECTS = {}
        ACTIVE_PROJECT_ID = ""
    if ACTIVE_PROJECT_ID not in PROJECTS:
        ACTIVE_PROJECT_ID = ""
    if include_demo:
        load_demo_archive()
    if not ACTIVE_PROJECT_ID:
        globals()["DATA"] = {}
        globals()["RESULT"] = {}
        globals()["NODES"] = []
        globals()["COMMENTS"] = []
        globals()["VERSIONS"] = []
        globals()["STRATEGIES"] = []
        globals()["ACTIVE_STRATEGY"] = ""
        globals()["TEXT_OVERRIDES"] = []
        return
    project = PROJECTS[ACTIVE_PROJECT_ID]
    globals()["DATA"] = deepcopy(project["data"])
    globals()["RESULT"] = deepcopy(project["assessment"])
    globals()["NODES"] = deepcopy(project["nodes"])
    globals()["COMMENTS"] = project["comments"]
    globals()["VERSIONS"] = project["versions"]
    globals()["STRATEGIES"] = project["strategies"]
    globals()["ACTIVE_STRATEGY"] = project["active_strategy"]
    globals()["TEXT_OVERRIDES"] = project.get("text_overrides", [])


class Handler(BaseHTTPRequestHandler):
    server_version = "Fieldnote/2.0"

    def log_message(self, format: str, *args) -> None:
        return

    def json_reply(self, payload: dict, status: int = 200) -> None:
        raw = json.dumps(payload, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        self.wfile.write(raw)

    def file_reply(self, path: Path, name: str | None = None) -> None:
        if not path.is_file():
            return self.json_reply({"error": "此项目版本的文件尚未生成。"}, 404)
        raw = path.read_bytes()
        content_type = mimetypes.guess_type(path.name)[0] or "application/octet-stream"
        self.send_response(200)
        self.send_header("Content-Type", content_type + ("; charset=utf-8" if content_type.startswith("text/") else ""))
        self.send_header("Content-Length", str(len(raw)))
        self.send_header("Cache-Control", "no-store")
        if name:
            self.send_header("Content-Disposition", f"attachment; filename*=UTF-8''{quote(name, safe='')}")
        self.end_headers()
        self.wfile.write(raw)

    def read_body(self) -> dict:
        length = min(int(self.headers.get("Content-Length", "0")), 45_000_000)
        return json.loads(self.rfile.read(length).decode("utf-8")) if length else {}

    def do_GET(self) -> None:
        path = urlparse(self.path)
        query = parse_qs(path.query)
        role=query.get('role',['consultant'])[0]
        if role not in REVIEW_ROLES and path.path.startswith('/api/'):
            return self.json_reply({'error':'身份无效。'},400)
        if role!='consultant':
            pid=query.get('project',query.get('id',['']))[0]
            p=PROJECTS.get(pid)
            if path.path in ('/api/source','/api/generated','/api/review-report','/api/version','/api/original','/api/export/pptx','/api/export/outline'):
                ok=False
                if p and workbench.released(p,role):
                    v=workbench.visible(p,role)
                    if path.path=='/api/source':
                        allowed={prefix+f['path'] for key,prefix in [('source_files','sources/'),('consultant_process','submissions/process/'),('consultant_results','submissions/result/')] for f in v.get(key,[])}
                        ok=query.get('path',[''])[0] in allowed
                    if path.path=='/api/review-report':
                        ok=role=='manager' or query.get('stage',[''])[0]=='approved'
                if not ok:return self.json_reply({'error':'该身份暂不可查看此内容。'},403)
            if path.path=='/api/projects':
                return self.json_reply(dict(examples=demo_listing(),projects=[project_summary(workbench.visible(q,role)) for q in PROJECTS.values() if q['id']!=DEMO_ARCHIVE_ID]))
        if path.path == "/api/collaboration-demo":
            import collaboration_demo
            return collaboration_demo.handle(__import__(__name__),self,dict(project_id=query.get('project',[''])[0],role=role),get=True)
        if path.path == "/api/demo-template":
            return self.json_reply(demo_template())
        if path.path == "/api/assistant":
            with STATE_LOCK:
                p=PROJECTS.get(query.get('project',[''])[0])
                if not p:return self.json_reply({'error':'项目不存在。'},404)
                return self.json_reply(dict(messages=p.get('assistant_threads',{}).get(role,[])))
        if path.path == "/healthz":
            return self.json_reply({"status": "ok"})
        if path.path == "/published":
            project_id = os.getenv("FIELDNOTE_PUBLIC_PROJECT", "")
            with STATE_LOCK:
                project = PROJECTS.get(project_id)
                final = (project or {}).get("final_report") or {}
                if not final.get("completed_at"):
                    return self.json_reply({"error": "暂无已发布的项目成果。"}, 404)
                result = final["assessment"]
                headings = (
                    ("三年累计增量销量", f"{result['sales_units']:,} 辆"),
                    ("三年净贡献", format_wan(result['net_contribution_yuan'], signed=True)),
                    ("盈亏平衡销量", f"{result['break_even_units']:,} 辆"),
                )
                metrics = "".join(f"<div><dt>{label}</dt><dd>{value}</dd></div>" for label, value in headings)
                body = (
                    '<!doctype html><html lang="zh-CN"><meta charset="utf-8">'
                    '<meta name="viewport" content="width=device-width,initial-scale=1">'
                    '<link rel="stylesheet" href="/published.css">'
                    f"<title>{escape(project['title'])} · FIELDNOTE</title>"
                    '<main><p class="brand">FIELDNOTE · 委员会确认成果</p>'
                    f"<h1>{escape(project['title'])}</h1><h2>{escape(result['recommendation'])}</h2>"
                    f"<p>{escape(result['condition'])}</p><dl>{metrics}</dl>"
                    '<p>销量口径为上市后三年相对维持现款的累计增量。数据来源为客户模拟测算。</p></main>'
                ).encode("utf-8")
            self.send_response(200)
            self.send_header("Content-Type", "text/html; charset=utf-8")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
            return
        if path.path == "/api/project-qa/status":
            return self.json_reply(model_status(query.get("project",[""])[0]))
        if path.path == "/api/project-qa/chats":
            with STATE_LOCK:
                project = PROJECTS.get(query.get("project", [""])[0])
                role = query.get("role", [""])[0]
                if not project or role not in REVIEW_ROLES:
                    return self.json_reply({"error": "找不到该身份的项目。"}, 404)
                return self.json_reply({"chats": [chat for chat in project.get("qa_chats", [])
                                                  if role in chat["participants"]]})
        if path.path == "/api/requests":
            project_id = query.get("project", [""])[0]
            role = query.get("role", [""])[0]
            with STATE_LOCK:
                project = PROJECTS.get(project_id)
                if not project or role not in REVIEW_ROLES:
                    return self.json_reply({"error": "找不到该身份的项目请求。"}, 404)
                comments = COMMENTS if project_id == ACTIVE_PROJECT_ID else project["comments"]
                return self.json_reply({"comments": requests_for(comments, role), "progress": project_progress(project)})
        if path.path == "/api/progress":
            with STATE_LOCK:
                project = PROJECTS.get(query.get("project", [""])[0])
                if not project:
                    return self.json_reply({"error": "项目不存在。"}, 404)
                return self.json_reply({"progress": project_progress(project), "final_report": project.get("final_report"), "review_id":(project.get("manager_review") or {}).get("id"),"approval_id":(project.get("approved_report") or {}).get("id")})
        if path.path == "/api/comment-ai":
            import annotation_ai
            return annotation_ai.handle(__import__(__name__),self,
                dict(project_id=query.get('project',[''])[0],comment_id=query.get('comment',[''])[0],role=query.get('role',[''])[0]),get=True)
        if path.path == "/api/comment-origin":
            with STATE_LOCK:
                p=PROJECTS.get(query.get("project",[""])[0])
                c=next((c for c in p.get("comments",[]) if c["id"]==query.get("comment",[""])[0]),None) if p else None
                if not c or role not in {c["role"],request_recipient(c) or "consultant"}:return self.json_reply({"error":"当前身份无法查看该批注。"},403)
                file=OUTPUTS/"projects"/p["id"]/"comment_origins"/(c["id"]+".json")
                if file.is_file():return self.json_reply(dict(report=json.loads(file.read_text(encoding="utf8")),label=c.get("origin_label","批注原稿")))
                return self.json_reply(dict(report=None,label=c.get("version_label","早期批注")))
        if path.path == "/api/final-file":
            project_id = query.get("project", [""])[0]
            name = query.get("name", [""])[0]
            project = PROJECTS.get(project_id, {})
            final = project.get("final_report") or {}
            if not final.get("exported_at") or name not in FINAL_FILES:
                return self.json_reply({"error": "最终文件尚未生成。"}, 404)
            entry = final.get("replacements", {}).get(name, {})
            return self.file_reply(OUTPUTS / "projects" / project_id / "final" / final["id"] / entry.get("path", name),
                                   entry.get("name", name))
        if path.path == "/api/projects":
            with STATE_LOCK:
                return self.json_reply({
                    "projects": workspace_project_summaries(),
                    "examples": demo_listing(),
                })
        if path.path == "/api/project":
            project_id = query.get("id", [""])[0]
            case_override = query.get("case", [""])[0]
            if not project_id:
                return self.json_reply({"error": "请先从项目列表选择一个项目。"}, 400)
            with STATE_LOCK:
                try:
                    activate_project(project_id, (case_override or None) if role=="consultant" else None)
                except KeyError:
                    return self.json_reply({"error": "项目不存在，请回到项目列表。"}, 404)
                return self.json_reply(make_response(role))
        if path.path == "/api/version":
            ident = query.get("id", [""])[0]
            version = next((item for item in VERSIONS if item["id"] == ident), None)
            if version is None:
                return self.json_reply({"error": "该项目版本不存在。"}, 404)
            if version["case_id"] == "UNANALYZED":
                snapshot_path = OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "review_versions" / version["id"] / "snapshot.json"
            else:
                snapshot_path = output_root(ACTIVE_PROJECT_ID, version["case_id"]) / "versions" / version["id"] / "snapshot.json"
            if not snapshot_path.is_file():
                return self.json_reply({"error": "该版本分析文件不存在。"}, 404)
            saved = json.loads(snapshot_path.read_text(encoding="utf-8"))
            comments = [item for item in COMMENTS if item.get("version_id") == ident]
            return self.json_reply({**saved, "version": version, "comments": comments, "versions": VERSIONS, "role": ACTIVE_ROLE, **strategy_snapshot()})
        if path.path in {"/api/export/pptx", "/api/export/outline"}:
            suffix = "决策汇报.pptx" if path.path.endswith("pptx") else "汇报提纲.md"
            return self.file_reply(output_root(ACTIVE_PROJECT_ID, DATA["case_id"]) / suffix, suffix)
        if path.path == "/api/original":
            name = unquote(query.get("name", [""])[0])
            if name not in {"public.json", "public_downside.json", "brief.md"}:
                return self.json_reply({"error": "资料不存在。"}, 404)
            return self.file_reply(INPUTS / name)
        if path.path == "/api/source":
            project_id = query.get("project", [""])[0]
            relative = Path(query.get("path", [""])[0])
            project_dir = (OUTPUTS / "projects" / project_id).resolve()
            if role!='consultant' and relative.parts and relative.parts[0]=='sources':
                p=PROJECTS[project_id]
                r=p.get('manager_review') if role=='manager' else p.get('approved_report')
                if r and r.get('basis'):
                    project_dir=(project_dir/'reviews'/r['id']).resolve()
            requested = (project_dir / relative).resolve()
            if project_id not in PROJECTS or not requested.is_relative_to(project_dir) or not requested.is_file():
                return self.json_reply({"error": "项目资料不存在。"}, 404)
            if query.get("text")==["1"]:
                return self.json_reply(dict(name=requested.name,path=relative.as_posix(),text=extract_document_text(requested,requested.read_bytes())))
            return self.file_reply(requested,requested.name if query.get("download") or requested.suffix.lower() in (".html",".htm",".xml") else None)
        if path.path == "/api/generated":
            project_id = query.get("project", [""])[0]
            version_id=query.get("version",[""])[0]
            if version_id:
                project=PROJECTS.get(project_id,{})
                version=next((v for v in project.get("versions",[]) if v["id"]==version_id),None)
                name=query.get("name",[""])[0]
                if not version or name not in ("决策汇报.pptx","汇报提纲.md"):
                    return self.json_reply({"error":"找不到该版本文件。"},404)
                archive=output_root(project_id,version["case_id"])/"versions"/version_id
                return self.file_reply(archive/name,name)
            name = unquote(query.get("name", [""])[0])
            project = PROJECTS.get(project_id)
            case_id = query.get("case", [""])[0]
            if project and case_id in project.get("scenario_data", {}) and name in {"决策汇报.pptx", "汇报提纲.md"}:
                case_file = output_root(project_id, case_id) / name
                if case_file.is_file():
                    return self.file_reply(case_file, name)
            match = next((item for item in project.get("generated_files", []) if item.get("name") == name), None) if project else None
            if not match:
                return self.json_reply({"error": "汇报结果文件不存在。"}, 404)
            project_root = (OUTPUTS / "projects" / project_id).resolve()
            requested = (project_root / Path(match["path"])).resolve()
            if not requested.is_relative_to(project_root):
                return self.json_reply({"error": "文件路径无效。"}, 400)
            return self.file_reply(requested, name)
        if path.path == "/api/review-report":
            project_id = query.get("project", [""])[0]
            review_id = query.get("review", [""])[0]
            stage = query.get("stage", [""])[0]
            name = query.get("name", [""])[0]
            project = PROJECTS.get(project_id, {})
            report = project.get({"submitted": "manager_review", "approved": "approved_report"}.get(stage, ""), {})
            if not report or report["id"] != review_id or name not in {"决策汇报.pptx", "汇报提纲.md"}:
                return self.json_reply({"error": "此汇报文件尚未提供。"}, 404)
            return self.file_reply(OUTPUTS / "projects" / project_id / "reviews" / review_id / stage / name, name)
        if path.path == "/api/reply-attachment":
            project_id = query.get("project", [""])[0]
            comment_id = query.get("comment", [""])[0]
            file_id = query.get("file", [""])[0]
            project = PROJECTS.get(project_id)
            comment = next((entry for entry in project["comments"] if entry["id"] == comment_id), None) if project else None
            attachment = next((entry for entry in [*comment.get("reply_files", []), *comment.get("forward_files", [])] if entry["path"] == file_id), None) if comment else None
            if not attachment:
                return self.json_reply({"error": "回复附件不存在。"}, 404)
            directory = (OUTPUTS / "projects" / project_id / "submissions" / "replies").resolve()
            requested = (directory / attachment["path"]).resolve()
            if not requested.is_relative_to(directory):
                return self.json_reply({"error": "回复附件路径无效。"}, 404)
            return self.file_reply(requested, attachment["name"])
        relative = unquote(path.path.lstrip("/")) or "index.html"
        requested = (ROOT / "static" / relative).resolve()
        if not requested.is_relative_to(ROOT / "static") or not requested.is_file():
            return self.json_reply({"error": "页面不存在。"}, 404)
        return self.file_reply(requested)

    def project_question(self, payload: dict) -> None:
        role, project_id = payload.get("role"), payload.get("project_id")
        action = payload.get("action")
        if not isinstance(role, str) or role not in REVIEW_ROLES or not isinstance(project_id, str):
            return self.json_reply({"error": "请选择项目身份。"}, 403)
        with STATE_LOCK:
            project = PROJECTS.get(project_id)
            if not project:
                return self.json_reply({"error": "项目不存在。"}, 404)
            private=action=="assistant"
            if action == "forward":
                source=next((chat for chat in project.get("qa_chats",[]) if chat["id"]==payload.get("chat_id") and role in chat["participants"]),None)
                index=payload.get("message_index")
                people=payload.get("participants")
                if not source or type(index) is not int or not 0<=index<len(source["messages"]) or not isinstance(people,list) or not people or any(person not in REVIEW_ROLES for person in people):
                    return self.json_reply({"error":"请指定原消息和参与人。"},400)
                original=source["messages"][index]
                forwarded={"role":role,"text":original["text"],"created_at":now_text(),"forwarded_from":{"role":original["role"],"created_at":original["created_at"],"title":source["title"]}}
                if original.get("answer"):forwarded["answer"]=deepcopy(original["answer"])
                chat={"id":uuid.uuid4().hex,"title":str(payload.get("title") or "转发讨论")[:80],"creator":role,"participants":list(dict.fromkeys([role,*people])),"mode":"message","created_at":now_text(),"messages":[forwarded]}
                project.setdefault("qa_chats",[]).append(chat)
                save_discussion(project)
                return self.json_reply({"chat":chat},201)
            if action == "create":
                title, participants = payload.get("title"), payload.get("participants")
                if not isinstance(title, str) or not 1 <= len(title.strip()) <= 80:
                    return self.json_reply({"error": "请输入 1 至 80 字的对话名称。"}, 400)
                if not isinstance(participants, list) or len(participants) > 3 or any(
                        not isinstance(item, str) or item not in REVIEW_ROLES for item in participants):
                    return self.json_reply({"error": "请选择项目内的参与角色。"}, 400)
                mode=payload.get('mode','ask')
                if mode not in ('ask','message'):return self.json_reply({'error':'请选择问项目助手或参与者留言。'},400)
                chat = {"id": uuid.uuid4().hex, "title": title.strip(), "creator": role,"mode":mode,
                        "created_at":now_text(),"participants": list(dict.fromkeys([role, *participants])), "messages": []}
                project.setdefault("qa_chats", []).append(chat)
                save_discussion(project)
                return self.json_reply({"chat": chat}, 201)
            if action in {'complete','reopen'}:
                target=next((c for c in project.get('qa_chats',[]) if c['id']==payload.get('chat_id') and role in c['participants']),None)
                if not target:return self.json_reply({'error':'对话不存在或当前身份不可查看。'},404)
                if target.get('creator')!=role:return self.json_reply({'error':'只有发起者可以结束或重新打开这段对话。'},403)
                if action=='complete':target['completed_at']=now_text()
                else:target.pop('completed_at',None)
                save_discussion(project)
                return self.json_reply({'chat':target})
            if private:
                chat=dict(participants=[role],messages=project.get('assistant_threads',{}).get(role,[]))
                action="ask"
            else:
                chat = next((item for item in project.get("qa_chats", []) if item["id"] == payload.get("chat_id")), None)
            if not chat or role not in chat["participants"]:
                return self.json_reply({"error": "当前身份无法参与这段对话。"}, 403)
            if chat.get('completed_at'):
                return self.json_reply({'error':'这段对话已完成。请由发起者重新打开后继续。'},409)
            question = payload.get("question", "")
            if action not in {"message", "ask"} or not isinstance(question, str) or not 1 <= len(question.strip()) <= 1000:
                return self.json_reply({"error": "请输入 1 至 1,000 字的消息。"}, 400)
            message = {"role": role, "text": question.strip(), "created_at": now_text()}
            if action == "message":
                chat["messages"].append(message)
                save_discussion(project)
                return self.json_reply({"chat": chat}, 201)
            history = [{"question": turn["text"], "answer": " ".join(turn.get("answer", {}).get("blocks", []))[:1600]}
                       for turn in chat["messages"][-4:]]
            approved = deepcopy(approved_snapshot(project))
            participants = set(chat["participants"])
            audience='committee' if 'committee' in participants else 'manager' if 'manager' in participants else 'consultant'
            view=workbench.visible(project,audience)
            context = deepcopy({key:value for key,value in view.items() if key not in ("qa_chats","assistant_threads")})
            context["audience"]=audience
            if audience=="consultant":
                context["workbench"]=workbench.workspace(project)
                context["analysis_memory"]=project.get("analysis_runs",{}).get(project["case_id"],{})
            elif workbench.released(project,audience):
                context["analysis_memory"]=(view.get("manager_review") or view.get("approved_report") or {}).get("basis",{}).get("pipeline",{})
            if len(participants)==1:
                context["private_notes"]=[m["text"] for m in project.get("assistant_threads",{}).get(role,[])[-6:]]
            context["shared_messages"]=workbench.conversations(project,participants)
            context["comments"] = [public_comment(item,audience) for item in project.get("comments", [])
                                   if participants <= {item["role"], request_recipient(item) or "consultant"}]
        try:
            answer = answer_with_model(message["text"], context, project_progress(context), approved, history)
        except ModelError as error:
            return self.json_reply({"error": str(error)}, 503)
        with STATE_LOCK:
            if private:
                entry={**message,"answer":answer}
                if PROJECTS.get(project_id) is not project:return self.json_reply({"error":"项目已变更。"},409)
                project.setdefault("assistant_threads",{}).setdefault(role,[]).append(entry)
                save_discussion(project)
                return self.json_reply({"message":entry},201)
            if chat.get('completed_at'):return self.json_reply({'error':'对话已由发起者结束，本次答复未加入记录。'},409)
            chat["messages"].append({**message, "answer": answer})
            save_discussion(project)
            return self.json_reply({"chat": chat}, 201)

    def do_POST(self) -> None:
        global ACTIVE_ROLE, ACTIVE_STRATEGY, ACTIVE_PROJECT_ID, DATA, RESULT, NODES, COMMENTS, VERSIONS, STRATEGIES, TEXT_OVERRIDES
        path = urlparse(self.path).path
        if path == "/api/studio":
            return self.json_reply({"error":"请在统一项目工作区操作。"},410)
        if path == "/api/workbench":
            return workbench.handle(__import__(__name__),self,self.read_body())
        if path == "/api/pipeline":
            import project_pipeline
            return project_pipeline.handle(__import__(__name__),self,self.read_body())
        if path == "/api/report-edit":
            return __import__("report_edits").handle(__import__(__name__),self,self.read_body())
        if path == "/api/comment-ai":
            import annotation_ai
            return annotation_ai.handle(__import__(__name__),self,self.read_body())
        if path == "/api/project-qa/settings":
            origin = self.headers.get("Origin")
            host = self.headers.get("Host")
            if self.headers.get_content_type() != "application/json" or (origin and origin not in (f"http://{host}", f"https://{host}")):
                return self.json_reply({"error": "请从本机项目问答页面配置 API。"}, 403)
            payload = self.read_body()
            if not isinstance(payload, dict):
                return self.json_reply({"error": "配置格式无效。"}, 400)
            pid=payload.get("project_id")
            if not isinstance(pid,str) or pid not in PROJECTS or payload.get('role')!='consultant':
                return self.json_reply({"error":"请由当前项目的咨询顾问配置。" },403)
            try:
                return self.json_reply(configure_model(payload))
            except ModelError as error:
                return self.json_reply({"error": str(error)}, 400)
        payload = self.read_body()
        if path == "/api/project-qa":
            return self.project_question(payload)
        if path == "/api/collaboration-demo":
            import collaboration_demo
            return collaboration_demo.handle(__import__(__name__),self,payload)
        pair=None
        if path in {"/api/projects","/api/demo-project"} and payload.get("project_ai"):
            if payload.get("role")!="consultant" or self.headers.get_content_type()!="application/json" or not isinstance(payload["project_ai"],dict):
                return self.json_reply({"error":"请检查项目模型配置。"},400)
            try:
                from model_qa import test_models
                pair=test_models(payload.pop("project_ai"))
            except ModelError as e:
                return self.json_reply({"error":str(e)},400)
        with STATE_LOCK:
            if path.startswith("/api/projects/") and path.endswith(("/archive","/restore","/delete")):
                parts=path.split("/")
                target=PROJECTS.get(parts[3]) if len(parts)==5 else None
                if payload.get("role","consultant")!="consultant":
                    return self.json_reply({"error":"请从咨询顾问工作区管理项目。"},403)
                if not target:
                    return self.json_reply({"error":"项目不存在。"},404)
                if target["id"]==DEMO_ARCHIVE_ID:
                    return self.json_reply({"error":"归档示例只读。"},409)
                if parts[4]=="archive":
                    target.setdefault("archived_at",now_text())
                elif parts[4]=="restore":
                    target.pop("archived_at",None)
                else:
                    local_models.save_override(target["id"])
                    PROJECTS.pop(target["id"])
                    if ACTIVE_PROJECT_ID==target["id"]:
                        ACTIVE_PROJECT_ID=""
                        DATA,RESULT,NODES,COMMENTS,VERSIONS,STRATEGIES,TEXT_OVERRIDES={},{},[],[],[],[],[]
                        ACTIVE_STRATEGY=""
                save_projects()
                return self.json_reply({"projects":workspace_project_summaries()})
            project_id = payload.get("project_id") or ACTIVE_PROJECT_ID
            if project_id in PROJECTS and project_id!=ACTIVE_PROJECT_ID:
                activate_project(project_id)
            if payload.get("role") in REVIEW_ROLES:
                ACTIVE_ROLE=payload["role"]
            if payload.get("role") in ("manager","committee"):
                if path in ("/api/current-sales","/api/draft-review","/api/work-assumptions","/api/work-export","/api/projects/finalize") or path.endswith('/delete'):
                    return self.json_reply({'error':'请从顾问工作区维护项目。'},403)
                if path=="/api/search":
                    view=workbench.visible(active_project(),ACTIVE_ROLE)
                    term=str(payload.get("query","")).strip()
                    return self.json_reply(dict(query=term,results=[n for n in view['nodes'] if term in str(n)]))
            allowed_in_archive = {"/api/projects", "/api/demo-project", "/api/role", "/api/search", "/api/work-evidence"}
            annotation_action=path=='/api/comments' or (path.startswith('/api/comments/') and path.rsplit('/',1)[-1] in {'reply','follow-up','confirm','forward'})
            if project_id == DEMO_ARCHIVE_ID and path not in allowed_in_archive and not annotation_action:
                return self.json_reply({"error": "归档示例供查看。请打开新建示例体验修改。"}, 409)
            locked = (PROJECTS.get(project_id) or {}).get("final_report")
            if locked and (path in {"/api/current-sales", "/api/draft-review", "/api/manager-review",
                                    "/api/projects/submissions", "/api/research/submit-generated",
                                    "/api/projects/finalize", "/api/research/generate", "/api/question",
                                    "/api/recalculate", "/api/generate", "/api/work-assumptions", "/api/work-export"}
                           or path.endswith("/reply") and payload.get("disposition") == "modified"):
                return self.json_reply({"error": "委员会已确认，最终版本已锁定。"}, 409)
            if path in {"/api/committee-sales", "/api/committee-confirm", "/api/final-export", "/api/final-send",
                        "/api/final-ack", "/api/final-replace", "/api/final-preview-pptx"}:
                project = PROJECTS.get(payload.get("project_id", ""))
                if not project:
                    return self.json_reply({"error": "项目不存在。"}, 404)
                final = project.get("final_report")
                if path in {"/api/final-replace", "/api/final-preview-pptx"}:
                    if payload.get("role") != "consultant":
                        return self.json_reply({"error": "最终交付文件由顾问维护。"}, 403)
                    if not final or not final.get("exported_at") or final["id"] != payload.get("final_id") or final.get("sent_at"):
                        return self.json_reply({"error": "请先生成最终文件，并在发送前更换。"}, 409)
                    directory = OUTPUTS / "projects" / project["id"] / "final" / final["id"]
                    name = payload.get("name") if path == "/api/final-replace" else FINAL_FILES[0]
                    if name not in FINAL_FILES:
                        return self.json_reply({"error": "请选择有效的交付项。"}, 400)
                    previous = final.get("replacements", {}).get(name)
                    try:
                        if path == "/api/final-replace":
                            final.setdefault("replacements", {})[name] = replace_final_file(directory, name, payload.get("file"))
                        else:
                            draft = directory / "preview-draft.pptx"
                            build_preview_pptx(payload.get("pages"), draft)
                            draft.replace(directory / name)
                            final.get("replacements", {}).pop(name, None)
                            final["preview_pptx"] = True
                    except (OSError, TypeError, ValueError, zipfile.BadZipFile) as error:
                        return self.json_reply({"error": str(error) if isinstance(error, ValueError) else "无法读取或保存该文件。"}, 400)
                    final["delivery_revision"] = uuid.uuid4().hex
                    save_projects()
                    if previous:
                        try:
                            (directory / previous["path"]).unlink(missing_ok=True)
                        except OSError:
                            pass
                    return self.json_reply({"final_report": final, "progress": project_progress(project)})
                if path in {"/api/final-send", "/api/final-ack"}:
                    role = payload.get("role")
                    sending = path == "/api/final-send"
                    if (sending and role != "consultant") or (not sending and role not in ("manager", "committee")):
                        return self.json_reply({"error": "请由顾问发送，项目经理和委员会分别确认。"}, 403)
                    if not final or not final.get("exported_at") or payload.get("final_id") != final["id"]:
                        return self.json_reply({"error": "最终交付文件尚未生成或版本已更新，请刷新。"}, 409)
                    if sending:
                        if not final.get("sent_at"):
                            final["sent_at"] = now_text()
                            project["status"] = "最终交付待双方确认"
                            save_projects()
                    else:
                        if not final.get("sent_at"):
                            return self.json_reply({"error": "等待顾问发送最终交付。"}, 409)
                        receipts = final.setdefault("receipts", {})
                        if role not in receipts:
                            receipts[role] = now_text()
                            if FINAL_RECIPIENTS <= receipts.keys():
                                final["completed_at"] = now_text()
                                project["status"] = "项目已结束"
                            save_projects()
                    return self.json_reply({"final_report": final, "progress": project_progress(project)})
                if path == "/api/final-export":
                    if payload.get("role") != "consultant":
                        return self.json_reply({"error": "请由顾问生成最终文件。"}, 403)
                    if not final:
                        return self.json_reply({"error": "请先由产品委员会确认。"}, 409)
                    if not final.get("exported_at"):
                        directory = OUTPUTS / "projects" / project["id"] / "final" / final["id"]
                        try:
                            build_deliverables(final["data"], final["assessment"], final["nodes"], directory)
                            if "pages" in payload:
                                build_preview_pptx(payload["pages"], directory / FINAL_FILES[0])
                            outline = (directory / "汇报提纲.md").read_text(encoding="utf-8")
                            report = f"# 最终决策报告\n\n项目：{project['title']}\n\n委员会确认时间：{final['confirmed_at']}\n\n研究问题：{final['data']['question']}\n\n"
                            report += outline.split("\n", 1)[1]
                            report += "\n\n## 核验与推导记录\n\n" + "\n".join(
                                f"- **{node['label']}**　{node['description']}（依据：{node['source']}）"
                                for node in final["nodes"] if node["kind"] in {"calculation", "decision"})
                            (directory / "最终决策报告.md").write_text(report + "\n", encoding="utf-8")
                        except (OSError, ValueError, KeyError, zipfile.BadZipFile):
                            return self.json_reply({"error": "生成失败，可以重试。已确认的数据仍已锁定。"}, 500)
                        final.update(exported_at=now_text(), files=list(FINAL_FILES), preview_pptx="pages" in payload)
                        save_projects()
                    return self.json_reply({"final_report": final, "progress": project_progress(project)})
                if final:
                    return self.json_reply({"error": "产品委员会已确认，最终结果已锁定。"}, 409)
                if path == "/api/committee-confirm" and payload.get("role") != "committee":
                    return self.json_reply({"error": "请由产品委员会确认成果。"}, 403)
                approved = approved_snapshot(project)
                if approved and approved.get("data",{}).get("domain")=="general":
                    if path!="/api/committee-confirm":
                        return self.json_reply({"error":"请使用项目中已确认的分析结果。"},400)
                    if payload.get("review_id")!=approved["id"] or (project.get("manager_review") or {}).get("status")!="approved":
                        return self.json_reply({"error":"请等待当前送审稿批准。"},409)
                    project["final_report"]={**deepcopy(workbench.clean_review(approved)),"id":uuid.uuid4().hex,"review_id":approved["id"],"confirmed_at":now_text(),"files":[]}
                    project["status"]="委员会已确认"
                    save_projects()
                    return self.json_reply({"final_report":project["final_report"],"progress":project_progress(project)})
                units = payload.get("sales_units")
                if type(units) is not int or not 0 <= units <= 999_999_999:
                    return self.json_reply({"error": "请输入有效的整数销量。"}, 400)
                approved = approved_snapshot(project)
                if not approved or not approved.get("assessment") or not approved.get("data"):
                    return self.json_reply({"error": "项目经理尚未批准可供试算的成果。"}, 409)
                if approved["id"] != payload.get("review_id"):
                    return self.json_reply({"error": "已批准成果已更新，请刷新后试算。"}, 409)
                report = committee_report(approved, units)
                if path == "/api/committee-confirm":
                    review = project.get("manager_review") or {}
                    if review.get("status") != "approved" or review.get("id") != approved["id"]:
                        return self.json_reply({"error": "请待本次送审稿批准后再确认。"}, 409)
                    project["final_report"] = {**report, "id": uuid.uuid4().hex, "review_id": approved["id"],
                                               "confirmed_at": now_text(), "files": []}
                    project["status"] = "委员会已确认"
                    save_projects()
                    return self.json_reply({"final_report": project["final_report"], "progress": project_progress(project)})
                project["committee_input"] = {"review_id": approved["id"], "sales_units": units}
                save_projects()
                return self.json_reply({"committee_report": report, "assessment": report["assessment"]})
            if path in {"/api/comments", "/api/draft-review", "/api/current-sales", "/api/work-assumptions", "/api/work-export", "/api/research/generate"} and payload.get("project_id"):
                project_id = payload["project_id"]
                if project_id not in PROJECTS:
                    return self.json_reply({"error": "项目不存在。"}, 404)
                case = payload.get("case_id") if ACTIVE_ROLE=="consultant" else None
                if case and case != PROJECTS[project_id]["case_id"] and case not in PROJECTS[project_id].get("scenario_data", {}):
                    return self.json_reply({"error": "该销量试算已不可用，请重新打开项目。"}, 409)
                activate_project(project_id, case)
            if path in {"/api/work-evidence", "/api/work-assumptions", "/api/work-export"}:
                if payload.get("role") != "consultant":
                    return self.json_reply({"error": "请从咨询顾问身份操作。"}, 403)
                if path == "/api/work-evidence":
                    project = PROJECTS.get(payload.get("project_id"))
                    if not project:
                        return self.json_reply({"error": "项目不存在。"}, 404)
                    case = project.get("scenario_data", {}).get(payload.get("case_id")) or project
                    return self.json_reply({"checks": evidence_checks(case["data"].get("market_cards", []), project.get("source_files", []), payload.get("online") is True)})
                if not RESULT:
                    return self.json_reply({"error": "请先导入结构化的客户测算资料。"}, 400)
                if path == "/api/work-assumptions":
                    sales, contribution, cost = (payload.get(key) for key in ("sales_units", "contribution_per_unit_yuan", "one_time_cost_yuan"))
                    if any(type(value) is not int or value > 999_999_999_999 for value in (sales, contribution, cost)) or sales < 0 or contribution < 1 or cost < 0:
                        return self.json_reply({"error": "请检查销量、投入和单辆贡献，单辆贡献须为正整数。"}, 400)
                    if (sales, contribution, cost) != (RESULT["sales_units"], RESULT["contribution_per_unit_yuan"], RESULT["one_time_cost_yuan"]):
                        update_current_assumptions(sales, contribution, cost, "assumptions")
                        persist_active()
                else:
                    regenerate_current_report(DATA, RESULT, NODES)
                return self.json_reply(make_response())
            if path == "/api/current-sales":
                units = payload.get("sales_units")
                if not payload.get("project_id") or not payload.get("case_id") or not RESULT:
                    return self.json_reply({"error": "请先打开有财务输入的项目报告。"}, 400)
                if type(units) is not int or not 0 <= units <= 999_999_999:
                    return self.json_reply({"error": "请输入 0 至 999,999,999 之间的整数销量。"}, 400)
                if units != RESULT["sales_units"]:
                    update_current_assumptions(units, RESULT["contribution_per_unit_yuan"], RESULT["one_time_cost_yuan"], "sales")
                    persist_active()
                return self.json_reply(make_response())
            if path == "/api/draft-review":
                comment = next((item for item in COMMENTS if item["id"] == payload.get("comment_id")), None)
                repairing_wording = bool(comment and comment.get("replacement_text") and payload.get("wording") is not None)
                if not comment or (comment["resolved"] and not repairing_wording):
                    return self.json_reply({"error": "批注不存在或已处理。"}, 409)
                if request_recipient(comment):
                    return self.json_reply({"error": "请在顾问的项目待办回复。由发起方确认解决。"}, 409)
                version, affected = None, []
                value = payload.get("value")
                edit = payload.get("wording")
                note = payload.get("note", "")
                if not isinstance(note, str) or len(note) > 1200:
                    return self.json_reply({"error": "处理说明最多 1,200 字。"}, 400)
                note = note.strip()
                if edit is not None:
                    if not isinstance(edit, dict):
                        return self.json_reply({"error": "请填写最终措辞。"}, 400)
                    field = edit.get("field")
                    raw = edit.get("text")
                    replacement = " ".join(raw.split()) if isinstance(raw, str) else ""
                    limits = {"recommendation": 22, "condition": 120}
                    if not RESULT or comment["target_id"] not in {"recommendation", "slide1"} or field not in ("recommendation", "condition", "all") or not 1 <= len(replacement) <= 300:
                        return self.json_reply({"error": "请选择修改范围，并填写最终文字或替换指令。"}, 400)
                    source_version = next((item for item in VERSIONS if item["id"] == comment.get("version_id")), None)
                    applied_version = next((item for item in VERSIONS if item["id"] == comment.get("new_version_id")), None)
                    target_version = (applied_version or source_version) if repairing_wording else source_version
                    if target_version and target_version["case_id"] != DATA["case_id"]:
                        return self.json_reply({"error": "请先切换到这条批注对应的试算。"}, 409)
                    try:
                        changes = resolve_wording(replacement, RESULT, field)
                        if not set(changes) <= limits.keys() or any(len(text) > limits[key] for key, text in changes.items()):
                            raise ValueError("立项建议最多 22 字，成立条件最多 120 字。统一替换请使用「把旧词改为新词」。")
                        affected = update_current_wording(changes)
                    except ValueError as error:
                        return self.json_reply({"error": str(error)}, 400)
                    comment.update(resolved=True, disposition="modified", reply=note or "已在原版本更新措辞、推导和导出。", replacement_text=" / ".join(changes.values()), affected=affected)
                elif payload.get("disposition") in {"manual", "reply"}:
                    if not note:
                        return self.json_reply({"error": "请填写回复或处理说明。"}, 400)
                    if payload["disposition"] == "reply":
                        comment["reply"] = note
                    else:
                        comment["review_note"] = note
                elif value is None:
                    comment.update(resolved=True, disposition="no_change", reply=note or "已审阅，维持当前内容。")
                else:
                    fields = {"sales": "sales_units", "contribution": "contribution_per_unit_yuan", "investment": "one_time_cost_yuan"}
                    field = fields.get(comment["target_id"])
                    if not RESULT or not field or type(value) is not int or value < (1 if field == "contribution_per_unit_yuan" else 0):
                        return self.json_reply({"error": "请选择可重算的输入并提供有效整数。"}, 400)
                    values = {key: RESULT[key] for key in fields.values()}
                    values[field] = value
                    if values[field] == RESULT[field]:
                        return self.json_reply({"error": "试算输入没有变化。"}, 400)
                    source_case = comment.get("case_id") or next((item["case_id"] for item in VERSIONS if item["id"] == comment.get("version_id")), None)
                    if source_case and source_case != DATA["case_id"]:
                        return self.json_reply({"error": "请先打开这条批注对应的原位。"}, 409)
                    affected = update_current_assumptions(values["sales_units"], values["contribution_per_unit_yuan"], values["one_time_cost_yuan"], comment["target_id"])
                    comment.update(resolved=True, disposition="modified", reply=note or f"已在原版本将输入调整为 {value:,} 并重算。", affected=affected)
                persist_active()
                return self.json_reply({**make_response(), "active_version": version, "affected": affected})
            if path=="/api/demo-build":
                try:
                    from guided_build import handle
                    return self.json_reply(handle(__import__(__name__),payload))
                except (ValueError,KeyError,OSError) as exc:return self.json_reply({"error":str(exc)},409)
            if path=="/api/demo-review":
                if payload.get("role")!="consultant" or payload.get("project_id")!=ACTIVE_PROJECT_ID:
                    return self.json_reply({"error":"请打开对应体验副本。"},403)
                try:
                    replay_review(active_project(),payload.get('revision'))
                    return self.json_reply(make_response("consultant"))
                except (ValueError,OSError) as exc:
                    return self.json_reply({"error":str(exc)},409)
            if path in {"/api/projects", "/api/demo-project"}:
                try:
                    if path=="/api/demo-project" and payload.get("mode")=="collaboration":
                        from collaboration_demo import create
                        result=create(__import__(__name__))
                    elif path=="/api/demo-project" and payload.get("mode")!="prepared":
                        raw=demo_template()
                        result=create_project(dict(title=raw["title"],question=raw["question"],description=raw["description"]),pair=pair,example=True)
                        p=active_project()
                        p.update(guided_from_zero=True,tour_stage=1,tour_events=[])
                        p["data"]["report_sections"]=[]
                        p["analysis_runs"]={}
                        DATA=deepcopy(p["data"])
                        p["workbench"]=dict(revision=0,groups={},board=dict(nodes=[],edges=[],ink=[]),turns=[],steps=[])
                        persist_active()
                        result=make_response()
                    else:
                        result = create_project(demo_project_payload(DEMO_DRAFT_TITLE) if path == "/api/demo-project" else payload,pair=pair,example=path=="/api/demo-project")
                except ValueError as error:
                    return self.json_reply({"error": str(error)}, 400)
                return self.json_reply(result, 201)
            if path == "/api/role":
                role = payload.get("role")
                if role not in {"consultant", "manager", "committee"}:
                    return self.json_reply({"error": "请选择有效的项目身份。"}, 400)
                project_id = payload.get("project_id")
                if project_id and project_id not in PROJECTS:
                    return self.json_reply({"error": "项目不存在。"}, 404)
                ACTIVE_ROLE=role
                return self.json_reply(make_response(role))
            if path=="/api/desk-upload":
                p=active_project()
                if ACTIVE_ROLE!='consultant' or p.get('final_report') or p['id']!=payload.get('project_id'):
                    return self.json_reply({'error':'当前项目不能添加资料。'},403)
                files=payload.get('files',[])
                paths={x['path'].casefold() for x in p['source_files']}
                try:
                    if len(paths)+len(files)>100:raise ValueError('每个项目最多 100 份资料。')
                    for f in files:
                        path=Path(f.get('path',f.get('name',''))).as_posix().casefold()
                        if path in paths:raise ValueError('存在同名文件，请改名后再添加，原件不会被覆盖。')
                        paths.add(path)
                    docs,_=import_project_files(p['id'],files)
                    p['source_files'].extend(docs)
                    __import__('project_pipeline').ensure(p)
                    persist_active()
                    return self.json_reply(make_response())
                except (OSError,ValueError) as err:return self.json_reply({'error':str(err)},400)
            if path == "/api/manager-review":
                if ACTIVE_ROLE != "manager":
                    return self.json_reply({"error": "请从项目经理工作台处理送审稿。"}, 403)
                if payload.get("project_id") != ACTIVE_PROJECT_ID:
                    return self.json_reply({"error": "当前项目已切换，请重新打开后审阅。"}, 409)
                project = active_project()
                review = project.get("manager_review")
                if not review or review["id"] != payload.get("review_id") or review["status"] != "pending":
                    return self.json_reply({"error": "本次送审已处理或已被替换，请重新打开项目。"}, 409)
                action = payload.get("action")
                note = payload.get("note", "")
                if not isinstance(note, str) or len(note) > 1200:
                    return self.json_reply({"error": "审阅说明最多 1,200 字。"}, 400)
                if action == "return":
                    if not note.strip():
                        return self.json_reply({"error": "请填写需要修改的问题。"}, 400)
                    review.update(status="returned", note=note.strip())
                    project["status"] = "项目经理已退回，待顾问修改"
                elif action == "approve":
                    result = deepcopy(review["assessment"])
                    data = deepcopy(review["data"])
                    if result:
                        for field, limit in (("recommendation", 22), ("condition", 120)):
                            value = payload.get(field, result[field])
                            if not isinstance(value, str) or not 1 <= len(value.strip()) <= limit:
                                return self.json_reply({"error": f"请核对批准稿措辞，长度上限为 {limit} 字。"}, 400)
                            result[field] = value.strip()
                        directory = OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "reviews" / review["id"] / "approved"
                        template = project.get("template_path")
                        build_deliverables(data, result, refresh_nodes(data, result, review["nodes"]), directory,
                                           OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "sources" / template if template else None)
                    if not result and data.get("domain")=="general":
                        directory=OUTPUTS/"projects"/ACTIVE_PROJECT_ID/"reviews"/review["id"]/"approved"
                        build_deliverables(data,None,review["nodes"],directory)
                    project["approved_report"] = {"id": review["id"], "basis": review.get("basis",{}), "approved_at": now_text(), "assessment": result,
                                                  "data": data, "nodes": refresh_nodes(data, result, review["nodes"]) if result else deepcopy(review["nodes"]),
                                                  "scenarios": deepcopy(review.get("scenarios", [])),
                                                  "results": [{key: value for key, value in item.items() if key != "text"} for item in review["results"]]}
                    review.update(status="approved", note=note.strip())
                    project["status"] = "项目经理已批准"
                else:
                    return self.json_reply({"error": "请选择退回修改或批准。"}, 400)
                persist_active()
                return self.json_reply(make_response())
            if path == "/api/projects/submissions":
                if payload.get("draft_only") is not True:
                    try: __import__("project_pipeline").require_review(active_project())
                    except ValueError as err: return self.json_reply({"error":str(err)},409)
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "顾问交付物由咨询顾问维护。"}, 403)
                try:
                    process_files = store_submission_files(ACTIVE_PROJECT_ID, payload.get("process_files", []), "process")
                    result_files = store_submission_files(ACTIVE_PROJECT_ID, payload.get("result_files", []), "result")
                except ValueError as error:
                    return self.json_reply({"error": str(error)}, 400)
                project = active_project()
                if process_files:
                    project.setdefault("consultant_process", []).extend(process_files)
                if result_files:
                    project.setdefault("consultant_results", []).extend(result_files)
                if not process_files and not result_files:
                    return self.json_reply({"error": "请先选择要保存的材料。"}, 400)
                if payload.get("draft_only") is not True:
                    project.setdefault("submission_versions", []).append({"created_at": now_text(), "process_files": [item["name"] for item in process_files], "result_files": [item["name"] for item in result_files]})
                    submit_for_manager()
                persist_active()
                return self.json_reply(make_response(), 201)
            if path in {"/api/research/submit-generated","/api/projects/submissions"} and (path!="/api/projects/submissions" or payload.get("draft_only") is not True):
                try:
                    __import__("project_pipeline").require_review(active_project())
                except ValueError as err:
                    return self.json_reply({"error":str(err)},409)
            if path == "/api/research/submit-generated":
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "生成稿由咨询顾问确认后归档。"}, 403)
                project = active_project()
                files = project.get("generated_files", [])
                if not files and not project.get("consultant_results"):
                    return self.json_reply({"error": "请先生成或上传汇报结果。"}, 400)
                current_result_names = {item["name"] for item in project.get("consultant_results", []) if item.get("generated")}
                project.setdefault("consultant_results", []).extend({**deepcopy(item), "generated": True} for item in files if item["name"] not in current_result_names)
                project["status"] = "顾问已提交汇报结果，待上级审阅"
                project.setdefault("submission_versions", []).append({"created_at": now_text(), "generated_result_files": [item["name"] for item in files]})
                submit_for_manager()
                persist_active()
                return self.json_reply(make_response(), 201)
            if path == "/api/projects/finalize":
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "由咨询顾问确认最终版本。"}, 403)
                pending = sum(not item["resolved"] for item in COMMENTS)
                if pending:
                    return self.json_reply({"error": f"还有 {pending} 条批注待处理，请处理后再确认最终版本。"}, 400)
                active_project()["status"] = "已确认最终版本"
                active_project()["finalized_at"] = now_text()
                persist_active()
                return self.json_reply(make_response())
            if path == "/api/research/generate" and active_project()["data"].get("domain")=="general":
                if payload.get("role")!="consultant":
                    return self.json_reply({"error":"研究资料由顾问维护。"},403)
                project=active_project()
                question=str(payload.get("question") or project["question"]).strip()
                uploads=payload.get("files",[])
                replacing={f.get("path") for f in uploads}
                sources=OUTPUTS/"projects"/project["id"]/"sources"
                files=[{"path":f["path"],"content_base64":base64.b64encode((sources/f["path"]).read_bytes()).decode()} for f in project.get("source_files",[]) if f["path"] not in replacing]+uploads
                try:
                    report=__import__("project_pipeline").import_general(__import__(__name__),project["id"],project["title"],project["description"],question,files,payload.get("template_path",project.get("template_path","")))
                    project.update(report,question=question,status="资料更新，待顾问核验")
                    DATA,RESULT,NODES=deepcopy(project["data"]),None,deepcopy(project["nodes"])
                    create_version("研究资料与问题更新")
                    persist_active()
                except (ValueError,OSError) as error:
                    return self.json_reply({"error":str(error)},400)
                return self.json_reply(make_response())
            if path == "/api/research/generate":
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "资料分析和汇报生成由咨询顾问发起。"}, 403)
                question = payload.get("question", DATA.get("question", "")).strip()
                files = payload.get("files", [])
                if not question or len(question) > 1000:
                    return self.json_reply({"error": "请填写长度不超过 1,000 字的研究问题。"}, 400)
                try:
                    project = active_project()
                    template_relative = payload.get("template_path", project.get("template_path", ""))
                    reuse_sources = not files or payload.get("reuse_sources") is True
                    uploaded_paths = {file.get("path") for file in files}
                    originals = [item["path"] for item in project.get("source_files", [])
                                 if item["path"] not in uploaded_paths and (reuse_sources or item["path"] == template_relative)
                                 and (item["path"] != project.get("template_path") or item["path"] == template_relative)]
                    sources = OUTPUTS / "projects" / ACTIVE_PROJECT_ID / "sources"
                    files = [{"path": path, "content_base64": base64.b64encode((sources / path).read_bytes()).decode("ascii")}
                             for path in originals] + files
                    report, _, _ = generate_project_report(
                        ACTIVE_PROJECT_ID, project["title"], project["description"], question, files, template_relative
                    )
                except ValueError as error:
                    return self.json_reply({"error": str(error)}, 400)
                except Exception as error:
                    return self.json_reply({"error": f"生成过程失败：{error}"}, 500)
                project = active_project()
                project["question"] = question
                project["status"] = "资料分析草稿已生成，待顾问复核"
                project.update(report)
                activate_project(ACTIVE_PROJECT_ID, project["case_id"])
                persist_active()
                return self.json_reply(make_response(), 201)
            if path == "/api/question":
                question = payload.get("question", "").strip()
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "研究问题由咨询顾问维护。"}, 403)
                if not question or len(question) > 1000:
                    return self.json_reply({"error": "研究问题须为 1 至 1,000 个字符。"}, 400)
                DATA["question"] = question
                NODES[:] = make_dependency_nodes(DATA, RESULT)
                persist_active()
                return self.json_reply(make_response())
            if path == "/api/recalculate":
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "当前身份可以提出意见，模型调整由咨询顾问完成。"}, 403)
                if RESULT is None or not DATA.get("assumptions"):
                    return self.json_reply({"error": "请先在“资料研究与汇报生成”中导入测算资料。"}, 400)
                sales, contribution = payload.get("sales_units"), payload.get("contribution_per_unit_yuan")
                if not isinstance(sales, int) or not isinstance(contribution, int) or sales < 0 or contribution < 1:
                    return self.json_reply({"error": "销量必须是非负整数，单辆贡献必须是正整数。"}, 400)
                before_sales, before_contribution = RESULT["sales_units"], RESULT["contribution_per_unit_yuan"]
                DATA = deepcopy(DATA)
                DATA["assumptions"]["active_incremental_units"] = sales
                DATA["assumptions"]["contribution_per_unit_yuan"] = contribution
                RESULT = assess(sales, DATA["assumptions"]["one_time_cost_yuan"], contribution, DATA.get("model"))
                scenario_id = f"units-{sales}-{uuid.uuid4().hex[:6]}"
                DATA["case_id"] = scenario_id
                source_nodes = [node for node in NODES if node["id"].startswith("source-file-")]
                NODES = source_nodes + make_dependency_nodes(DATA, RESULT)
                project = PROJECTS[ACTIVE_PROJECT_ID]
                project.setdefault("scenario_data", {})[scenario_id] = {"data": deepcopy(DATA), "assessment": deepcopy(RESULT), "nodes": deepcopy(NODES)}
                project.setdefault("scenarios", []).append({"id": scenario_id, "label": f"{sales:,} 辆销量试算", "file": "顾问新增试算", "sales_units": sales, "net_contribution_yuan": RESULT["net_contribution_yuan"]})
                project["case_id"], project["data"], project["assessment"], project["nodes"] = scenario_id, deepcopy(DATA), deepcopy(RESULT), deepcopy(NODES)
                changed = []
                if sales != before_sales:
                    changed.append("sales")
                if contribution != before_contribution:
                    changed.append("contribution")
                refreshed = affected_by_change(changed, NODES)
                if changed and "assumptions" not in refreshed:
                    refreshed.insert(0, "assumptions")
                for version in VERSIONS:
                    version["stale"] = True
                persist_active()
                version = create_version(label=f"销量 {sales:,} 辆试算")
                return self.json_reply({**make_response(), "affected": refreshed, "active_version": version})
            if path == "/api/search":
                query = payload.get("query", "").strip()
                return self.json_reply({"query": query, "results": search_results(query)})
            if path == "/api/comments":
                client_id=payload.get('client_id')
                if client_id:
                    if not isinstance(client_id,str) or not re.fullmatch(r'comment-[a-f0-9]{32}',client_id):
                        return self.json_reply({'error':'批注编号无效。'},400)
                    existing=next((c for c in COMMENTS if c['id']==client_id),None)
                    if existing:
                        if existing['role']!=payload.get('role') or existing['text']!=str(payload.get('text','')).strip():
                            return self.json_reply({'error':'这条批注已经保存，提交内容与原记录不一致。'},409)
                        return self.json_reply({'comments':requests_for(COMMENTS,payload['role']),'comment':public_comment(existing,payload['role'])})
                text = payload.get("text", "").strip()
                selected_text = payload.get("selected_text", "").strip()
                version_id = payload.get("version_id", "")
                version = next((item for item in VERSIONS if item["id"] == version_id), None) if version_id else next((item for item in reversed(VERSIONS) if item["case_id"] == DATA["case_id"]), None)
                if version_id and version is None:
                    return self.json_reply({"error": "指定的分析版本不存在。"}, 400)
                snapshot_nodes = NODES
                if version:
                    snapshot = output_root(ACTIVE_PROJECT_ID, version["case_id"]) / "versions" / version["id"] / "snapshot.json"
                    if snapshot.is_file() and version["case_id"] != DATA["case_id"]:
                        snapshot_nodes = json.loads(snapshot.read_text(encoding="utf-8"))["dependencies"]
                target = next((node for node in snapshot_nodes if node["id"] == payload.get("target_id")), None)
                if not 1 <= len(text) <= 3000:
                    return self.json_reply({"error": "请补充批注内容。"}, 400)
                role = payload.get("role", ACTIVE_ROLE)
                recipient = payload.get("recipient")
                if recipient is not None and (role not in REVIEW_ROLES or recipient not in REVIEW_ROLES or role == recipient):
                    return self.json_reply({"error": "请选择另一位项目角色作为收件人。"}, 400)
                item = {
                    "id": client_id or f"comment-{uuid.uuid4().hex[:8]}", "role": role, "recipient": recipient, "text": text,
                    "selected_text": selected_text, "anchor": payload.get("anchor", ""), "section": payload.get("section", ""),
                    "target_id": target["id"] if target else "input", "target_label": target["label"] if target else "页面文字",
                    "version_id": version["id"] if version else "", "version_label": version["label"] if version else "项目初始版本",
                    "case_id": DATA["case_id"],
                    "sales_context": payload.get("sales_context") if type(payload.get("sales_context")) is int and 0 <= payload["sales_context"] <= 999_999_999 else None,
                    "request_materials": payload.get("request_materials") is True,
                    "request_kind": payload.get("request_kind", ""),
                    "workspace_view":str(payload.get("workspace_view", ""))[:40],
                    "desk_board":payload.get("desk_board") is True,
                    "desk_step":payload.get("desk_step") if type(payload.get("desk_step")) is int and 0<=payload['desk_step']<12 else None,
                    "source_path":str(payload.get("source_path", ""))[:2048],
                    "chat_id":str(payload.get("chat_id", ""))[:100],
                    "span": [*payload["span"]] if isinstance(payload.get("span"),list) and len(payload["span"])==4 and all(type(v) is int and 0<=v<=100000 for v in payload["span"]) else None,
                    "report_page": payload.get("report_page") if type(payload.get("report_page")) is int and 0 <= payload["report_page"] < 4 else None,
                    "created_at": now_text(), "resolved": False, "reply": "", "disposition": "pending", "replacement_text": "",
                }
                if ACTIVE_ROLE in ("manager","committee"):
                    record=workbench.released(active_project(),ACTIVE_ROLE) or {}
                    item.update(version_id='',version_label='审阅稿' if record else '项目沟通',case_id=record.get('data',{}).get('case_id',''),
                        target_label=next((n['label'] for n in record.get('nodes',[]) if n['id']==item['target_id']),'项目沟通'))
                if selected_text:
                    record=deepcopy(workbench.released(active_project(),role)) if role in ("manager","committee") else None
                    if role=="committee" and record and item.get("sales_context") is not None:
                        record=committee_report(approved_snapshot(active_project()),item["sales_context"])
                    record=record or deepcopy(active_project().get("final_report")) or {k:deepcopy(active_project().get(k)) for k in ("data","assessment","nodes")}
                    item["target_label"]=next((n["label"] for n in record.get("nodes",[]) if n["id"]==item["target_id"]),item["target_label"])
                    origin=dict(data=record.get("data"),assessment=record.get("assessment"),nodes=record.get("nodes",[]))
                    item["origin_label"]="委员会审阅稿" if role=="committee" else "经理审阅稿" if role=="manager" else "顾问工作稿"
                    write_json(OUTPUTS/"projects"/ACTIVE_PROJECT_ID/"comment_origins"/(item["id"]+".json"),origin)
                COMMENTS.append(item)
                if not active_project().get('final_report'):
                    active_project()["status"] = "收到审阅意见，待顾问处理"
                persist_active()
                if request_recipient(item):
                    return self.json_reply({"comments": requests_for(COMMENTS, role), "comment": item}, 201)
                return self.json_reply(make_response(), 201)
            if path == "/api/strategies":
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "资料管理策略由咨询顾问维护。"}, 403)
                name = payload.get("name", "").strip()
                description = payload.get("description", "").strip()
                if not name or not description:
                    return self.json_reply({"error": "请填写策略名称和分类整理说明。"}, 400)
                STRATEGIES.append({"id": f"strategy-{uuid.uuid4().hex[:7]}", "name": name, "description": description, "built_in": False})
                ACTIVE_STRATEGY = STRATEGIES[-1]["id"]
                persist_active()
                return self.json_reply(make_response(), 201)
            if path == "/api/generate":
                if ACTIVE_ROLE != "consultant":
                    return self.json_reply({"error": "最终版本由咨询顾问确认并生成。"}, 403)
                try:
                    version = create_version()
                except Exception as error:
                    return self.json_reply({"error": f"保存项目版本失败：{error}"}, 500)
                return self.json_reply({**make_response(), "active_version": version}, 201)
            parts = path.strip("/").split("/")
            if len(parts) == 4 and parts[:2] == ["api", "comments"] and parts[3] == "forward":
                project = PROJECTS.get(project_id)
                role, recipient = payload.get("role"), payload.get("recipient")
                if not project or role not in REVIEW_ROLES or recipient not in REVIEW_ROLES or role == recipient:
                    return self.json_reply({"error": "请选择同项目的另一位角色。"}, 400)
                comments = COMMENTS if project_id == ACTIVE_PROJECT_ID else project["comments"]
                source = next((item for item in comments if item["id"] == parts[2]), None)
                source_recipient = (request_recipient(source) or "consultant") if source else None
                if not source or role not in (source["role"], source_recipient):
                    return self.json_reply({"error": "只有原消息的参与方可以转发。"}, 403)
                if not request_recipient(source) and role != "consultant":
                    return self.json_reply({"error": "请由咨询顾问转发页面批注。"}, 403)
                index = payload.get("message_index")
                messages = request_messages(source)
                if type(index) is not int or not -1 <= index < len(messages):
                    return self.json_reply({"error": "找不到要转发的消息。"}, 404)
                message = messages[index] if index >= 0 else source
                note = payload.get("note", "")
                if not isinstance(note, str) or len(note.strip()) > 3000:
                    return self.json_reply({"error": "转发说明最多 3,000 字。"}, 400)
                attachments = deepcopy(message.get("files", []) if index >= 0 else source.get("forward_files", []))
                if index == -1 and source.get("forwarded"):
                    original = deepcopy(source["forwarded"])
                else:
                    original = {"role": message["role"], "text": message["text"],
                                "selected_text": source.get("selected_text", "") if index == -1 else "",
                                "replacement_text": message.get("replacement_text", "") if index >= 0 else ""}
                item = {"id": f"comment-{uuid.uuid4().hex[:8]}", "role": role, "recipient": recipient,
                        "text": note.strip(), "selected_text": "", "target_id": source.get("target_id", "input"),
                        "target_label": source.get("target_label", "页面文字"), "case_id": source.get("case_id", ""),
                        "request_kind": "forward", "created_at": now_text(), "resolved": False, "reply": "",
                        "disposition": "pending", "forwarded": original, "forward_files": attachments}
                comments.append(item)
                if project_id == ACTIVE_PROJECT_ID:
                    persist_active()
                else:
                    save_discussion(project)
                return self.json_reply({"comment": public_comment(item,payload.get("role") or ACTIVE_ROLE)}, 201)
            if len(parts) == 4 and parts[:2] == ["api", "comments"] and parts[3] in {"follow-up", "confirm"}:
                project_id = payload.get("project_id", "")
                project = PROJECTS.get(project_id)
                comments = COMMENTS if project_id == ACTIVE_PROJECT_ID else project["comments"] if project else []
                comment = next((item for item in comments if item["id"] == parts[2]), None)
                role = payload.get("role")
                if not comment:
                    return self.json_reply({"error": "找不到这条请求。"}, 404)
                if role not in REVIEW_ROLES or role != comment["role"]:
                    return self.json_reply({"error": "只有发起方可以追问或确认解决。"}, 403)
                if comment.get("confirmed_at"):
                    return self.json_reply({"error": "发起方已确认解决。"}, 409)
                messages = request_messages(comment)
                if parts[3] == "confirm":
                    comment.update(resolved=True, confirmed_at=now_text())
                else:
                    message = payload.get("text")
                    if not isinstance(message, str) or not 1 <= len(message.strip()) <= 3000:
                        return self.json_reply({"error": "请输入 1 至 3,000 字的追问。"}, 400)
                    comment["messages"] = [*messages, {"role": role, "text": message.strip(), "created_at": now_text()}]
                    comment["resolved"] = False
                if project_id == ACTIVE_PROJECT_ID:
                    persist_active()
                else:
                    save_discussion(project)
                return self.json_reply({"comment": public_comment(comment,payload.get("role") or ACTIVE_ROLE)})
            if len(parts) == 4 and parts[:2] == ["api", "comments"] and parts[3] == "reply":
                project_id = payload.get("project_id", ACTIVE_PROJECT_ID)
                if project_id not in PROJECTS:
                    return self.json_reply({"error": "项目不存在。"}, 404)
                if project_id != ACTIVE_PROJECT_ID:
                    activate_project(project_id)
                comment = next((item for item in COMMENTS if item["id"] == parts[2]), None)
                if comment is None:
                    return self.json_reply({"error": "批注不存在。"}, 404)
                recipient = request_recipient(comment)
                reply_role = payload.get("role", ACTIVE_ROLE)
                if reply_role != (recipient or "consultant"):
                    return self.json_reply({"error": "请由这条消息的收件人回复。"}, 403)
                is_request = recipient is not None
                if comment.get("confirmed_at"):
                    return self.json_reply({"error": "发起方已确认解决。"}, 409)
                reply = payload.get("reply", "").strip()
                disposition = payload.get("disposition", "no_change")
                if disposition not in {"modified", "no_change", "reply"} or not 1 <= len(reply) <= 3000:
                    return self.json_reply({"error": "请填写回复并说明已修改或维持原内容。"}, 400)
                replacement = payload.get("replacement_text", "").strip()
                files = payload.get("files", [])
                if not isinstance(files, list):
                    return self.json_reply({"error": "附件格式有误。"}, 400)
                try:
                    attachments = [{key: value for key, value in item.items() if key != "text"}
                                   for item in store_submission_files(ACTIVE_PROJECT_ID, files, "replies")] if files else []
                except ValueError as error:
                    return self.json_reply({"error": str(error)}, 400)
                if disposition == "modified" and (reply_role != "consultant" or not comment.get("selected_text")):
                    return self.json_reply({"error": "请由顾问在具体选区批注上修改报告。"}, 403)
                if disposition == "modified" and replacement:
                    if RESULT and comment["target_id"] in {"recommendation", "slide1"}:
                        selected = comment.get("selected_text", "")
                        field = "condition" if selected and selected in RESULT["condition"] else "recommendation"
                        try:
                            changes = resolve_wording(replacement, RESULT, field)
                            if any(len(text) > {"recommendation": 22, "condition": 120}[key] for key, text in changes.items()):
                                raise ValueError("立项建议最多 22 字，成立条件最多 120 字。")
                            update_current_wording(changes)
                        except ValueError as error:
                            return self.json_reply({"error": str(error)}, 400)
                        replacement = " / ".join(changes.values())
                    else:
                        TEXT_OVERRIDES.append({
                            "anchor": comment.get("anchor", ""), "section": comment.get("section", ""),
                            "selected_text": comment.get("selected_text", ""), "replacement_text": replacement,
                        })
                if disposition == "modified" and replacement:
                    comment["current_text"] = replacement
                    comment["revision"] = dict(changes=[dict(before=comment.get("selected_text",""),after=replacement,title="批注选区")],method="顾问修改",at=now_text())
                comment["messages"] = [*request_messages(comment), {"role": reply_role, "text": reply,
                                       "created_at": now_text(), "files": attachments,
                                       "replacement_text": replacement if disposition == "modified" else ""}]
                comment.update({"reply": reply, "disposition": disposition, "resolved": False, "replacement_text": replacement if disposition == "modified" else ""})
                if attachments:
                    comment.setdefault("reply_files", []).extend(attachments)
                if not active_project().get('final_report'):
                    active_project()["status"] = "待顾问确认最终版本" if not any(not item["resolved"] for item in COMMENTS) else "收到审阅意见，待顾问处理"
                persist_active()
                return self.json_reply({"comment": public_comment(comment,payload.get("role") or ACTIVE_ROLE)})
            if path.startswith("/api/strategies/") and path.endswith("/apply"):
                strategy_id = path.split("/")[3]
                if not any(item["id"] == strategy_id for item in STRATEGIES):
                    return self.json_reply({"error": "资料管理策略不存在。"}, 404)
                ACTIVE_STRATEGY = strategy_id
                persist_active()
                return self.json_reply(make_response())
        return self.json_reply({"error": "未知操作。"}, 404)


def main() -> None:
    parser = argparse.ArgumentParser(description="FIELDNOTE 咨询项目工作区")
    parser.add_argument("--port", type=int, default=8765)
    parser.add_argument("--host", default="127.0.0.1")
    args = parser.parse_args()
    initialise()
    server = ThreadingHTTPServer((args.host, args.port), Handler)
    print(f"FIELDNOTE 咨询项目工作区：http://{args.host}:{args.port}", flush=True)
    server.serve_forever()


if __name__ == "__main__":
    main()
