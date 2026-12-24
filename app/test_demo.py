"""Exercise the demo via real local HTTP in a temporary data directory."""
import json
import os
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest
from urllib.request import Request, urlopen
from zipfile import ZipFile
from xml.etree import ElementTree as ET


class DemoTest(unittest.TestCase):
    def test_financial_report(self):
        with tempfile.TemporaryDirectory() as directory:
            runner = Path(__file__).resolve().parents[1] / "server.py"
            env = dict(os.environ, FIELDNOTE_DATA_DIR=directory, PYTHONUTF8="1")
            with subprocess.Popen(
                [sys.executable, "-B", "-S", str(runner), "--port", "0"],
                env=env, stdout=subprocess.PIPE, text=True, encoding="utf-8",
            ) as process:
                try:
                    url = process.stdout.readline().split()[1]

                    def api(path, payload=None):
                        body = None if payload is None else json.dumps(payload).encode()
                        req = Request(url + "api/" + path, data=body,
                                      headers={"Content-Type": "application/json"})
                        with urlopen(req, timeout=15) as response:
                            return json.load(response)

                    pid = api("demo-project", {})["project"]["id"]
                    view = api("project?id=" + pid)
                    for units in (36000, 30000, 30001, 29999, 24000):
                        with self.subTest(units=units):
                            view = api("current-sales", {
                                "project_id": pid, "case_id": view["data"]["case_id"],
                                "sales_units": units,
                            })
                            result = view["assessment"]
                            net = (units - 30000) * 4000
                            self.assertEqual(result["break_even_units"], 30000)
                            self.assertEqual(result["net_contribution_yuan"], net)
                            self.assertEqual(result["recommendation"],
                                             "分条件推进" if net > 0 else "暂缓立项")
                            print(f"{units:,} 辆  {net:+,} 元  {result['recommendation']}")
                    folder = Path(directory) / "outputs" / "projects" / pid
                    case = view["data"]["case_id"].upper()
                    delivered = folder / ("downside" if "DOWNSIDE" in case else "baseline") / "汇报提纲.md"
                    with ZipFile(delivered.with_name("决策汇报.pptx")) as z:
                        slides = [ET.fromstring(z.read(f"ppt/slides/slide{i}.xml"))
                                  for i in range(1, 5)]
                    for text in (delivered.read_text("utf8"), "".join(slides[0].itertext())):
                        self.assertIn("暂缓立项", text)
                        self.assertIn("24,000", text)
                        self.assertIn("2,400", text)
                    self.assertIn("30,000", "".join(slides[2].itertext()))
                finally:
                    process.terminate()
                    process.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()
