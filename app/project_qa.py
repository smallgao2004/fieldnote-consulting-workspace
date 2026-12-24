"""Read-only question answering over a project's saved work."""
import json
import re
from decimal import Decimal



SALES_CONTEXT = r"销量|辆|净贡献|盈亏|预算|试算|初始设定|初始设置|初始值|基准|用哪个|应该选|哪个更"
SALES_NUMBER = r"(?<![\d.\-−–])(?P<amount>\d+(?:[,，]\d{3})*(?:\.\d+)?)\s*(?P<magnitude>万|亿)?\s*(?P<unit>辆)?(?![\d.])"


def sales_values(query):
    context = re.search(SALES_CONTEXT, query)
    found = []
    for match in re.finditer(SALES_NUMBER, query):
        amount, magnitude, unit = match.group("amount", "magnitude", "unit")
        digits = amount.replace(",", "").replace("，", "")
        if len(digits) > 15 or re.match(r"\s*(元|%|％|年|月|倍|吨|套|公里)", query[match.end():]):
            continue
        value = Decimal(digits) * {"万": 10_000, "亿": 100_000_000, None: 1}[magnitude]
        if value != int(value) or not 0 <= value <= 999_999_999:
            continue
        if unit or (context and (value >= 10_000 or magnitude)):
            found.append(int(value))
    return list(dict.fromkeys(found))


def original_sales(project):
    """Read the untouched customer inputs, since the active scenario can be edited."""
    files = project.get("source_files") or []
    current = project.get("data", {})
    expected = current.get("assumptions", {}).get("expected_incremental_units")
    candidates = []
    for file in files:
        if not file.get("path", "").lower().endswith(".json"):
            continue
        try:
            source = json.loads(file.get("text", "").lstrip("\ufeff"))
        except (TypeError, ValueError):
            continue
        assumptions = source.get("assumptions") if isinstance(source, dict) else None
        if not isinstance(assumptions, dict):
            continue
        initial = assumptions.get("active_incremental_units", assumptions.get("expected_incremental_units"))
        if type(initial) is int and initial >= 0:
            matches_base = initial == assumptions.get("expected_incremental_units")
            candidates.append((matches_base, initial == expected, file, initial))
    if candidates:
        _, _, file, value = max(candidates, key=lambda item: item[:2])
        return value, {"label": file["name"], "excerpt": f"客户原始测算中的初始三年累计增量销量为 {value:,} 辆。",
                       "path": "sources/" + file["path"]}
    if type(expected) is int and expected >= 0:
        return expected, {"label": "项目保存的客户测算假设", "excerpt": f"预设三年累计增量销量为 {expected:,} 辆。"}
    return None, None


def ranked_excerpts(question, entries, limit=5):
    terms = set(re.findall(r"[a-z]+[0-9]*|\d+(?:[.,]\d+)*", question.lower()))
    for phrase in re.findall(r"[\u3400-\u9fff]+", question):
        terms.update(phrase[i:i + size] for size in (2, 3) for i in range(len(phrase) - size + 1))
    terms.difference_update({"什么", "怎么", "请问", "如何", "这个", "项目", "一下", "帮我", "告诉", "是否", "能否"})
    ranked = []
    for entry in entries:
        label = entry["label"].lower()
        excerpt = entry["excerpt"].lower()
        score = sum((3 if term in label else 1 if term in excerpt else 0) * (len(term) - 1)
                    for term in terms)
        if score >= 3:
            ranked.append((score, entry))
    return [entry for _, entry in sorted(ranked, key=lambda item: -item[0])[:limit]]


def conversation_entries(comments):
    roles = {"consultant": "咨询顾问", "manager": "项目经理", "committee": "产品委员会"}
    entries = []
    for item in comments:
        parts = [item.get("selected_text"), item.get("text"), (item.get("forwarded") or {}).get("text")]
        messages = item.get("messages") or []
        parts.extend(f"{roles.get(msg.get('role'), '参与者')}：{msg.get('text', '')}" for msg in messages)
        if not messages:
            parts.append(item.get("reply"))
        excerpt = "；".join(part for part in parts if part)
        if excerpt:
            entry = {"label": roles.get(item.get("role"), "项目") + " · 批注或沟通", "excerpt": excerpt[:800]}
            if item.get("role") == "consultant" or item.get("recipient") in (None, "consultant"):
                entry["comment"] = item["id"]
            entries.append(entry)
    return entries
