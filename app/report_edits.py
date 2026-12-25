"""Display edits and public, annotation-local revision evidence."""
from copy import deepcopy
import hashlib
import json
import re


def revision(p):
    return hashlib.sha256(json.dumps(p.get('data', {}), sort_keys=True, ensure_ascii=False).encode()).hexdigest()


def comparison(before, after):
    changes = []
    for i in range(max(len(before), len(after))):
        a = before[i] if i < len(before) else {}
        b = after[i] if i < len(after) else {}
        for field in ('title', 'body'):
            if a.get(field, '') != b.get(field, ''):
                changes.append(dict(section=i, field=field, title=b.get('title') or a.get('title', ''),
                                    before=a.get(field, ''), after=b.get(field, '')))
    return changes


def record(app, p, c, before, after, replacement='', method='AI 修改'):
    changes = comparison(before, after)
    if not changes:
        return
    old = c.get('revision', {})
    # Preserve the first before-value through follow-up revisions.
    originals = {(x.get('section'), x.get('field')): x for x in old.get('changes', [])}
    for x in changes:
        first = originals.get((x['section'], x['field']))
        if first:
            x['before'] = first['before']
    untouched = [x for k, x in originals.items() if k not in {(x['section'], x['field']) for x in changes}]
    c['revision'] = dict(changes=untouched + changes, at=app.now_text(), method=method)
    if replacement:
        c['current_text'] = replacement
        c['replacement_text'] = replacement


def public_comment(item):
    """Compatibility for applied revisions made before revision evidence was saved."""
    if item.get('revision'):
        return item
    proposal = item.get('ai_proposal') or {}
    if proposal.get('status') == 'applied' and proposal.get('replacement'):
        return {**item, 'current_text': proposal['replacement'],
                'revision': dict(changes=[dict(before=item.get('selected_text', ''),
                    after=proposal['replacement'], title='批注选区')], method='AI 修改')}
    if item.get('disposition') == 'modified' and item.get('replacement_text'):
        return {**item, 'current_text': item['replacement_text'],
                'revision': dict(changes=[dict(before=item.get('selected_text', ''),
                    after=item['replacement_text'], title='批注选区')], method='顾问修改')}
    return item


def handle(app, h, b):
    try:
        with app.STATE_LOCK:
            p = app.PROJECTS.get(b.get('project_id'))
            if not p or b.get('role') != 'consultant':
                return h.json_reply(dict(error='请由咨询顾问修改报告。'), 403)
            if p.get('final_report'):
                return h.json_reply(dict(error='委员会已确认，最终版本已锁定。'), 409)
            import project_pipeline as pipeline
            if pipeline.JOBS.get(p['id'], {}).get('status') == 'running':
                return h.json_reply(dict(error='报告正在生成，请完成后再修改。'), 409)
            if b.get('revision') != revision(p):
                return h.json_reply(dict(error='报告已更新，请刷新后再修改，避免覆盖他人的内容。'), 409)
            page, key, source, text = b.get('page'), b.get('key'), b.get('source'), b.get('text')
            if type(page) is not int or not 0 <= page < max(4, len(p['data'].get('report_sections', []))):
                raise ValueError('请选择报告中的文字。')
            if not isinstance(key, str) or not re.fullmatch(r'block-\d{1,4}', key):
                raise ValueError('文字位置无效，请重新打开报告。')
            if not isinstance(source, str) or not 1 <= len(source) <= 10000 or not isinstance(text, str) or not 1 <= len(text.strip()) <= 5000:
                raise ValueError('请填写 1 至 5,000 字。')
            text = text.strip()
            app.activate_project(p['id'])
            run = deepcopy(pipeline.ensure(p))
            data = deepcopy(app.DATA)
            edits = data.setdefault('display_edits', [])
            previous = next((e for e in edits if e['page'] == page and e['key'] == key and e['source'] == source), None)
            before_text = previous['text'] if previous else source
            if before_text == text:
                raise ValueError('文字没有变化。')
            before = deepcopy(data.get('report_sections', []))
            # Update real report prose as well as the display. Other labels have a
            # page-scoped presentation override; original evidence stays intact.
            matched = False
            field = None
            result = deepcopy(app.RESULT)
            if result:
                field = next((k for k in ('recommendation', 'condition') if result.get(k) == before_text), None)
                if field:
                    if len(text) > (22 if field == 'recommendation' else 120):
                        raise ValueError('立项建议最多 22 字，成立条件最多 120 字。')
                    result[field] = text
                    data.setdefault('decision_wording', {})[field] = text
            for section in data.get('report_sections', []):
                for attr in ('title', 'body'):
                    if section.get(attr) == before_text:
                        section[attr] = text
                        matched = True
            node = str(b.get('node', ''))[:100]
            entry = dict(page=page, key=key, source=source, text=text, node=node, at=app.now_text())
            if previous:
                previous.update(entry)
            else:
                edits.append(entry)
            data.setdefault('display_edit_history', []).append(dict(**entry, before=before_text))
            # Do not attribute a manual revision to the earlier independent AI check.
            data['review_record'] = dict(ok=False, manual=True, note='顾问已直接修改文字，需重新复核后送审。')
            app.DATA = data
            app.RESULT = result
            if result:
                app.NODES = app.refresh_nodes(data, result, app.NODES)
            p.update(data=deepcopy(data), assessment=deepcopy(result))
            if p.get('manager_review'):
                p['manager_review'].update(status='returned', note='顾问已直接修改报告，完成后需重新送审。')
            for c in p.get('comments', []):
                if c.get('resolved') or c.get('confirmed_at') or not c.get('selected_text'):
                    continue
                quote = c.get('current_text') or c['selected_text']
                if c.get('report_page') not in (None, page) or quote not in before_text:
                    continue
                if matched or field:
                    record(app, p, c, before, data.get('report_sections', []), text, '顾问直接修改')
                else:
                    c['revision'] = dict(changes=[dict(before=c.get('revision', {}).get('changes', [{}])[0].get('before', before_text),
                                                      after=text, title='报告原位文字')], at=app.now_text(), method='顾问直接修改')
                    c['current_text'] = text
                c['display_anchor'] = dict(page=page, key=key)
                reply = '已在展示区修改，请核对下方的修改前后内容。'
                c.setdefault('messages', []).append(dict(role='consultant', text=reply, created_at=app.now_text()))
                c.update(reply=reply, resolved=False, disposition='reply')
            app.persist_active()
            app.create_version('顾问直接修改报告文字')
            run['source_revision'] = pipeline.stamp(p)
            run['sections'] = deepcopy(data.get('report_sections', []))
            run['check'] = deepcopy(data['review_record'])
            run['status'] = 'confirmed'
            p['analysis_runs'][p['case_id']] = run
            app.persist_active()
            return h.json_reply(app.make_response('consultant'))
    except (ValueError, KeyError, TypeError) as error:
        return h.json_reply(dict(error=str(error)), 400)
