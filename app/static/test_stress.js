const fs = require("fs");
const path = require("path");

function extractFunction(src, name) {
  const start = src.indexOf("function " + name + "(");
  if (start < 0) throw new Error("未找到函数：" + name);
  const brace = src.indexOf("{", start);
  let depth = 0;
  let quote = null;
  for (let i = brace; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\") { i++; continue; }
      if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'" || ch === "`") { quote = ch; continue; }
    if (ch === "{") depth++;
    else if (ch === "}") { depth--; if (depth === 0) return src.slice(start, i + 1); }
  }
  throw new Error("函数括号不匹配：" + name);
}

const appSource = fs.readFileSync(path.join(__dirname, "app.js"), "utf8");
const names = ["netContribution", "buildThirdSlideFigures", "resolveSalesPreset"];
const body = names.map((n) => extractFunction(appSource, n)).join("\n");
const api = new Function(body + "\nreturn {" + names.join(",") + "};")();
const { buildThirdSlideFigures, resolveSalesPreset, netContribution } = api;

let passed = 0;
let failed = 0;
function ok(name, cond, detail) {
  if (cond) { passed++; console.log("PASS  " + name); }
  else { failed++; console.error("FAIL  " + name + (detail ? "  :: " + detail : "")); }
}
function eq(name, actual, expected) {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  ok(name, a === e, "期望 " + e + " 实际 " + a);
}

const COST = 120000000;
const CP = 4000;
const data = { assumptions: { expected_incremental_units: 36000, downside_incremental_units: 24000 } };
function assess(sales) {
  return { sales_units: sales, contribution_per_unit_yuan: CP, one_time_cost_yuan: COST, break_even_units: 30000 };
}

console.log("== 情景 A：当前=基准 36000 ==");
const a = buildThirdSlideFigures(assess(36000), data);
eq("A 图形序列", a, [[24000, -24000000], [36000, 24000000]]);
eq("A 当前在最后且唯一", [a[a.length - 1][0], a.filter((r) => r[0] === 36000).length], [36000, 1]);

console.log("== 情景 B：当前=下行 24000（基准行不消失）==");
const b = buildThirdSlideFigures(assess(24000), data);
eq("B 图形序列", b, [[36000, 24000000], [24000, -24000000]]);
ok("B 基准 36000 行存在", b.some((r) => r[0] === 36000));
eq("B 当前在最后且唯一", [b[b.length - 1][0], b.filter((r) => r[0] === 24000).length], [24000, 1]);

console.log("== 情景 C：当前=回本 30000 ==");
const c = buildThirdSlideFigures(assess(30000), data);
eq("C 图形序列", c, [[36000, 24000000], [24000, -24000000], [30000, 0]]);
eq("C 当前在最后且唯一", [c[c.length - 1][0], c.filter((r) => r[0] === 30000).length], [30000, 1]);

console.log("== 去重：基准=下行=当前 ==");
const same = { assumptions: { expected_incremental_units: 24000, downside_incremental_units: 24000 } };
eq("三者相同仅一行", buildThirdSlideFigures(assess(24000), same), [[24000, -24000000]]);

console.log("== 缺下行口径仍可计算 ==");
const onlyExpected = { assumptions: { expected_incremental_units: 36000 } };
eq("缺下行时序列", buildThirdSlideFigures(assess(30000), onlyExpected), [[36000, 24000000], [30000, 0]]);

console.log("== 自定义参数 ==");
const customData = { assumptions: { expected_incremental_units: 40000, downside_incremental_units: 20000 } };
const customAssess = (sales) => ({ sales_units: sales, contribution_per_unit_yuan: 4500, one_time_cost_yuan: 123456789, break_even_units: 27435 });
eq("自定义 当前=基准 40000", buildThirdSlideFigures(customAssess(40000), customData), [[20000, -33456789], [40000, 56543211]]);
eq("自定义 当前=下行 20000", buildThirdSlideFigures(customAssess(20000), customData), [[40000, 56543211], [20000, -33456789]]);
ok("netContribution 公式", netContribution(20000, 4500, 123456789) === -33456789);

console.log("== 编辑代码后的额外费用 ==");
const feeAssess={...assess(36000),break_even_units:31000,scenario_values:{24000:-28000000,36000:20000000}};
eq("图表当前与下行都使用执行代码结果",buildThirdSlideFigures(feeAssess,data),[[24000,-28000000],[36000,20000000]]);
const feeDown={...feeAssess,sales_units:24000};
eq("下行成为当前时仍保留额外费用",buildThirdSlideFigures(feeDown,data),[[36000,20000000],[24000,-28000000]]);

console.log("== 一键试算预设取值 ==");
eq("基准取 expected", resolveSalesPreset("expected", customAssess(40000), customData), 40000);
eq("回本取 break_even", resolveSalesPreset("breakeven", customAssess(40000), customData), 27435);
eq("下行取 downside", resolveSalesPreset("downside", customAssess(40000), customData), 20000);
eq("未知预设返回 undefined", resolveSalesPreset("other", customAssess(40000), customData), undefined);

console.log("== 试算表单渲染（取数、禁用、身份）==");
const formBody = [extractFunction(appSource, "resolveSalesPreset"), extractFunction(appSource, "liveSalesForm")].join("\n");
function renderForm(state) {
  const esc = (v) => String(v == null ? "" : v).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
  return new Function("s", "esc", formBody + "\nreturn liveSalesForm;")(state, esc)();
}
const fullState = { role: null, assessment: { sales_units: 30000, break_even_units: 30000 }, data: { assumptions: { expected_incremental_units: 36000, downside_incremental_units: 24000 } }, final_report: null };
const fullForm = renderForm(fullState);
ok("表单含三个预设按钮", (fullForm.match(/data-sales-preset=/g) || []).length === 3);
ok("含基准/回本/下行文案", fullForm.includes(">基准<") && fullForm.includes(">回本<") && fullForm.includes(">下行<"));
ok("口径齐全时无禁用按钮", !/data-sales-preset="\w+" disabled/.test(fullForm));
const noDownsideForm = renderForm({ role: null, assessment: { sales_units: 30000, break_even_units: 30000 }, data: { assumptions: { expected_incremental_units: 36000 } }, final_report: null });
ok("缺下行口径时下行按钮禁用", /data-sales-preset="downside" disabled/.test(noDownsideForm));
const consultantForm = renderForm({ role: "consultant", assessment: { sales_units: 30000 }, data: { assumptions: {} }, final_report: null });
ok("顾问身份不渲染试算表单", consultantForm === "");

console.log("\n" + passed + " passed, " + failed + " failed");
process.exit(failed ? 1 : 0);