"""金额精度修订回归测试：覆盖亿元舍入误导边界、万元格式与决策规则。"""

import unittest

import analysis


def build_nodes(result):
    nodes = analysis.make_dependency_nodes({"question": "q", "market_cards": []}, result)
    return {node["id"]: node for node in nodes}


class TestFormatWan(unittest.TestCase):
    def test_yuan_precision_and_no_trailing_zeros(self):
        self.assertEqual(analysis.format_wan(4000, signed=True), "+0.4 万元")
        self.assertEqual(analysis.format_wan(1234, signed=True), "+0.1234 万元")
        self.assertEqual(analysis.format_wan(-4000, signed=True), "-0.4 万元")

    def test_zero_has_no_sign(self):
        self.assertEqual(analysis.format_wan(0, signed=True), "0 万元")
        self.assertEqual(analysis.format_wan(0), "0 万元")

    def test_thousands_separator(self):
        self.assertEqual(analysis.format_wan(120000000), "12,000 万元")
        self.assertEqual(analysis.format_wan(24000000, signed=True), "+2,400 万元")
        self.assertEqual(analysis.format_wan(123456789), "12,345.6789 万元")


class TestBoundaryNodes(unittest.TestCase):
    COST = 120_000_000
    CONTRIBUTION = 4000

    def _nodes(self, sales):
        result = analysis.assess(sales, self.COST, self.CONTRIBUTION)
        return result, build_nodes(result)

    def test_30001_positive_four_thousand(self):
        result, nodes = self._nodes(30001)
        self.assertEqual(result["net_contribution_yuan"], 4000)
        self.assertEqual(result["recommendation"], "分条件推进")
        self.assertTrue(result["passes_financial_threshold"])
        self.assertEqual(nodes["net"]["label"], "三年净贡献 +0.4 万元")
        self.assertEqual(
            nodes["net"]["description"],
            "30,001 辆 × 4,000 元/辆 − 12,000 万元 = +0.4 万元。",
        )

    def test_30000_exact_zero(self):
        result, nodes = self._nodes(30000)
        self.assertEqual(result["net_contribution_yuan"], 0)
        self.assertEqual(result["recommendation"], "暂缓立项")
        self.assertEqual(nodes["net"]["label"], "三年净贡献 0 万元")

    def test_29999_negative_four_thousand(self):
        result, nodes = self._nodes(29999)
        self.assertEqual(result["net_contribution_yuan"], -4000)
        self.assertEqual(result["recommendation"], "暂缓立项")
        self.assertEqual(nodes["net"]["label"], "三年净贡献 -0.4 万元")

    def test_three_boundaries_labels_are_distinct(self):
        labels = [self._nodes(sales)[1]["net"]["label"] for sales in (30001, 30000, 29999)]
        self.assertEqual(len(set(labels)), 3)

    def test_investment_label_in_wan(self):
        _, nodes = self._nodes(30001)
        self.assertEqual(nodes["investment"]["label"], "一次性投入 12,000 万元")
        self.assertEqual(nodes["investment"]["description"], "上市前一次性改款投入 12,000 万元。")

    def test_36000(self):
        result, nodes = self._nodes(36000)
        self.assertEqual(result["net_contribution_yuan"], 24_000_000)
        self.assertEqual(nodes["net"]["label"], "三年净贡献 +2,400 万元")

    def test_24000(self):
        result, nodes = self._nodes(24000)
        self.assertEqual(result["net_contribution_yuan"], -24_000_000)
        self.assertEqual(nodes["net"]["label"], "三年净贡献 -2,400 万元")


class TestNonTenThousandInvestment(unittest.TestCase):
    def test_investment_and_net_keep_yuan_precision(self):
        cost = 123_456_789
        result = analysis.assess(30001, cost, 4000)
        nodes = build_nodes(result)
        self.assertEqual(result["net_contribution_yuan"], -3_452_789)
        self.assertEqual(nodes["investment"]["label"], "一次性投入 12,345.6789 万元")
        self.assertEqual(nodes["net"]["label"], "三年净贡献 -345.2789 万元")


class TestNonDivisibleBreakEven(unittest.TestCase):
    def test_ceiling_break_even_and_positive_margin(self):
        cost = 120_000_000
        contribution = 4_500
        result = analysis.assess(26_667, cost, contribution)
        nodes = build_nodes(result)
        self.assertEqual(result["break_even_units"], 26_667)
        self.assertEqual(result["net_contribution_yuan"], 1500)
        self.assertEqual(nodes["breakeven"]["label"], "盈亏平衡销量 26,667 辆")
        self.assertEqual(nodes["net"]["label"], "三年净贡献 +0.15 万元")

    def test_below_break_even_is_deferred(self):
        result = analysis.assess(26_666, 120_000_000, 4_500)
        nodes = build_nodes(result)
        self.assertEqual(result["net_contribution_yuan"], -3000)
        self.assertEqual(result["recommendation"], "暂缓立项")
        self.assertEqual(nodes["net"]["label"], "三年净贡献 -0.3 万元")


if __name__ == "__main__":
    unittest.main()