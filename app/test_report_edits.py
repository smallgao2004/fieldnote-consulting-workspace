"""Regression checks for direct report edits and author-owned annotation closure."""
import unittest
from copy import deepcopy
from urllib.error import HTTPError

import app
import report_edits
import test_unified_workflow as fixture


class ReportEdits(unittest.TestCase):
    setUpClass = classmethod(fixture.UnifiedWorkflow.setUpClass.__func__)
    tearDownClass = classmethod(fixture.UnifiedWorkflow.tearDownClass.__func__)
    call = fixture.UnifiedWorkflow.call

    def project(self):
        return self.call('/api/demo-project', dict(role='consultant', mode='collaboration'))

    def test_direct_edit_preserves_annotation_and_requires_author_confirmation(self):
        info = self.project()
        pid = info['project']['id']
        before = info['data']['report_sections'][1]['body']
        quote = '当前可进入验证阶段'
        comment = self.call('/api/comments', dict(project_id=pid, role='manager', text='请明确验证范围',
            selected_text=quote, target_id='recommendation', section='images', workspace_view='report', report_page=0))
        cid = next(c['id'] for c in comment['comments'] if c['text'] == '请明确验证范围')
        info = self.call('/api/project?id='+pid+'&role=consultant')
        original_numbers = deepcopy(info['assessment'])
        after = before.replace(quote, '仅进入车型增量与财务口径验证阶段')
        body = dict(project_id=pid, role='consultant', revision=info['report_revision'], page=0,
                    key='block-3', source=before, text=after, node='recommendation')
        changed = self.call('/api/report-edit', body)
        self.assertEqual(changed['assessment']['condition'], after)
        self.assertEqual(changed['data']['report_sections'][1]['body'], after)
        for k in ('sales_units', 'net_contribution_yuan', 'break_even_units'):
            self.assertEqual(changed['assessment'][k], original_numbers[k])
        c = next(c for c in changed['comments'] if c['id'] == cid)
        self.assertFalse(c['resolved'])
        self.assertTrue(c['reply'])
        self.assertEqual(c['revision']['changes'][0]['before'], before)
        self.assertEqual(c['revision']['changes'][0]['after'], after)
        self.assertEqual(changed['pipeline']['status'], 'confirmed')
        self.assertFalse(changed['data']['review_record']['ok'])
        with self.assertRaises(HTTPError) as caught:
            self.call('/api/report-edit', {**body, 'text': after+'。'})
        self.assertEqual(caught.exception.code, 409)
        with self.assertRaises(HTTPError) as caught:
            self.call('/api/comments/'+cid+'/confirm', dict(project_id=pid, role='consultant'))
        self.assertEqual(caught.exception.code, 403)
        manager = self.call('/api/project?id='+pid+'&role=manager')
        public = next(c for c in manager['comments'] if c['id'] == cid)
        self.assertEqual(public['revision'], c['revision'])
        origin = self.call('/api/comment-origin?project='+pid+'&role=manager&comment='+cid)
        self.assertEqual(origin['report']['assessment']['condition'], before)
        finished = self.call('/api/comments/'+cid+'/confirm', dict(project_id=pid, role='manager'))
        self.assertTrue(finished['comment']['resolved'])

    def test_visual_text_edit_is_page_scoped_and_role_checked(self):
        info = self.project()
        pid = info['project']['id']
        info = self.call('/api/project?id='+pid+'&role=consultant')
        payload = dict(project_id=pid, role='manager', revision=info['report_revision'], page=1,
            key='block-1', source='市场证据与统计口径', text='市场证据和数据口径', node='slide2')
        with self.assertRaises(HTTPError) as caught:
            self.call('/api/report-edit', payload)
        self.assertEqual(caught.exception.code, 403)
        updated = self.call('/api/report-edit', {**payload, 'role':'consultant'})
        e = updated['data']['display_edits'][0]
        self.assertEqual((e['page'], e['key'], e['text']), (1, 'block-1', '市场证据和数据口径'))
        self.assertEqual(updated['pipeline']['status'], 'confirmed')
        again = self.call('/api/project?id='+pid+'&role=consultant')
        self.assertEqual(again['data']['display_edits'], updated['data']['display_edits'])

    def test_old_applied_annotations_gain_public_comparison_without_draft_leak(self):
        item = dict(selected_text='原文', role='manager', ai_thread=[dict(text='私下讨论')],
                    ai_proposal=dict(status='applied', replacement='修订文字', sections=[dict(body='私密草稿')]))
        public = app.public_comment(item, 'manager')
        self.assertEqual(public['current_text'], '修订文字')
        self.assertEqual(public['revision']['changes'][0]['before'], '原文')
        self.assertNotIn('ai_thread', public)
        self.assertNotIn('ai_proposal', public)
        draft = app.public_comment({**item, 'ai_proposal':dict(status='proposed', replacement='未应用')}, 'manager')
        self.assertNotIn('revision', draft)


if __name__ == '__main__':
    unittest.main()
