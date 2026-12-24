import json
from pathlib import Path
import tempfile
import unittest

import completed_cleanup


class CompletedCleanupTests(unittest.TestCase):
    def test_one_time_cleanup_preserves_reports_credentials_and_other_projects(self):
        with tempfile.TemporaryDirectory() as tmp:
            root=Path(tmp)
            for name in ('demo_activity.json','demo_discussions.json'):
                (root/name).write_text('{}',encoding='utf8')
            originals=root/'outputs'/'projects'/'demo-completed'
            origins=originals/'comment_origins'
            origins.mkdir(parents=True)
            (origins/'comment-custom.json').write_text('{}',encoding='utf8')
            report=originals/'final'/'signed-report.md'
            report.parent.mkdir(parents=True)
            report.write_text('Original signed report',encoding='utf8')
            credentials=root/'private'/'project_api.bin'
            credentials.parent.mkdir(parents=True)
            credentials.write_bytes(b'unchanged secret configuration')
            other=root/'outputs'/'projects'/'another-project'/'comment_origins'/'keep.json'
            other.parent.mkdir(parents=True)
            other.write_text('keep',encoding='utf8')
            self.assertTrue(completed_cleanup.apply(root,Path(__file__).parent))
            self.assertFalse((root/'demo_activity.json').exists())
            self.assertFalse((root/'demo_discussions.json').exists())
            self.assertFalse((origins/'comment-custom.json').exists())
            self.assertEqual(report.read_text(encoding='utf8'),'Original signed report')
            self.assertEqual(credentials.read_bytes(),b'unchanged secret configuration')
            self.assertEqual(other.read_text(encoding='utf8'),'keep')
            (root/'demo_activity.json').write_text(json.dumps({'comments':[{'id':'new'}]}),encoding='utf8')
            self.assertFalse(completed_cleanup.apply(root,Path(__file__).parent))
            self.assertEqual(json.loads((root/'demo_activity.json').read_text())['comments'][0]['id'],'new')


if __name__=='__main__':unittest.main()
