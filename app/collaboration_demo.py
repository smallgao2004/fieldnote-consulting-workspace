"""A separate, user-operated communication and revision walkthrough."""
from copy import deepcopy
import json
import uuid
import base64

import annotation_ai
import project_pipeline as pipeline

TITLE = '2028 年燃油 SUV 改款 · 沟通和修改体验'
QUOTE = '当前可进入验证阶段'
ASK = '请把选中的话改成“仅进入车型增量与财务口径验证阶段”，不要改变销量、投入、单辆贡献和计算结果。'
FOLLOWUP = '再明确一点：只做验证，不代表预算已获批准。'
REPLACEMENTS = {ASK: '仅进入车型增量与财务口径验证阶段',
                FOLLOWUP: '仅进入车型增量与财务口径验证阶段，不代表预算获批'}
ANNOTATION = '请写清楚这里的“验证阶段”具体核验什么，避免被理解为预算已经获批。'
CHAT_TITLE = '报告口径与改稿讨论'
MESSAGE = '请核对报告的预算条件：验证阶段具体要验证什么？我会在原文旁留下批注。'
REPLY = '收到。我会定位原文，明确车型增量与财务口径的验证要求，保留计算输入和结果。'


def create(app):
    app.create_project(app.demo_project_payload(TITLE), example=True)
    p = app.active_project()
    sample = json.loads((app.ROOT/'examples'/'guided-review.json').read_text(encoding='utf8'))
    run = pipeline.ensure(p)
    pipeline.confirm(p, run, dict(facts=sample['facts'], code=sample['code'],
        scope_note=sample['scope_note'], confirmed=True))
    app.replay_review(p, run['revision'])
    p = app.active_project()
    p['collaboration_demo'] = dict(version=1, initial_version=p['versions'][-1]['id'],
        initial_sections=deepcopy(p['data']['report_sections']), started_at=app.now_text(), viewed=False)
    app.submit_for_manager()
    app.persist_active()
    return app.make_response('manager')


def state(p):
    demo = p.get('collaboration_demo')
    if not demo:
        raise ValueError('请打开沟通和修改体验副本。')
    chat = next((c for c in p.get('qa_chats', []) if c['creator']=='manager' and 'consultant' in c['participants']), None)
    comment = next((c for c in p.get('comments', []) if c['role']=='manager' and c.get('selected_text')==QUOTE), None)
    frontier = 0
    if chat:
        frontier = 1
        if any(m['role']=='manager' for m in chat['messages']):
            frontier = 2
            if any(m['role']=='consultant' for m in chat['messages']):
                frontier = 3
                if comment:
                    frontier = 4
                    if demo.get('viewed'):
                        frontier = 5
                        if comment.get('ai_proposal'):
                            frontier = 6
                            if comment['ai_proposal'].get('status')=='applied':
                                frontier = 7
                                review = p.get('manager_review') or {}
                                if review.get('data',{}).get('report_sections')==p['data'].get('report_sections') and review.get('status') in ('pending','approved'):
                                    frontier = 8
                                    if comment.get('resolved') or comment.get('confirmed_at'):
                                        frontier = 9
                                        if chat.get('completed_at'):
                                            frontier = 10
                                            if review.get('status')=='approved':frontier = 11
    return dict(frontier=frontier,chat_id=chat['id'] if chat else None,comment_id=comment['id'] if comment else None,
        initial_sections=demo['initial_sections'],current_sections=p['data'].get('report_sections',[]),
        finished=frontier==11,quote=QUOTE,annotation=ANNOTATION,ask=ASK,followup=FOLLOWUP,
        chat_title=CHAT_TITLE,message=MESSAGE,reply=REPLY)


def ensure_sample(app,p,c):
    if not p.get('collaboration_demo') or p.get('final_report') or c.get('selected_text')!=QUOTE:
        raise ValueError('此预设演练只用于当前沟通和修改体验副本。')
    raw=app.demo_project_payload(TITLE)
    if len(p['source_files'])!=len(raw['files']):raise ValueError('原件已变化，请连接项目 API 后重新分析。')
    for f in raw['files']:
        path=app.OUTPUTS/'projects'/p['id']/'sources'/f['path']
        if not path.is_file() or path.read_bytes()!=base64.b64decode(f['content_base64']):
            raise ValueError('原件已变化，请连接项目 API 后重新分析。')
    run=pipeline.ensure(p)
    sample=json.loads((app.ROOT/'examples'/'guided-review.json').read_text(encoding='utf8'))
    if any(run[k]!=sample[k] for k in ('facts','code','scope_note')):
        raise ValueError('数据或计算逻辑已变化，请使用项目 API 重新生成并复核。')
    if pipeline.execute(run)!=run['outputs']:raise ValueError('计算结果已变化，请重新核对。')
    return run


def propose(app,p,c,text):
    run=ensure_sample(app,p,c)
    if text not in REPLACEMENTS:raise ValueError('自由修改要求请使用项目 API。')
    sections=deepcopy(p['data']['report_sections'])
    if sections[1]['body'].count(QUOTE)!=1:raise ValueError('这段报告已修改，请先查看当前版本。')
    replacement=REPLACEMENTS[text]
    sections[1]['body']=sections[1]['body'].replace(QUOTE,replacement,1)
    answer='预设演练：将验证对象写为车型增量与财务口径。销量、投入、单辆贡献、公式和计算结果均保留。点击应用前不会修改报告。'
    c.setdefault('ai_thread',[]).extend([dict(role='user',text=text),dict(role='assistant',text=answer)])
    c['ai_proposal']=dict(id=uuid.uuid4().hex,answer=answer,replacement=replacement,section_index=1,
        sections=sections,signature=annotation_ai.signature(p,run),status='proposed',demo=True)
    annotation_ai.save(app,p)
    return annotation_ai.public(app,p,c)


def apply_proposal(app,p,c):
    run=deepcopy(ensure_sample(app,p,c))
    proposal=c.get('ai_proposal') or {}
    if not proposal.get('demo') or not annotation_ai.public(app,p,c)['can_apply']:
        raise ValueError('建议已经变化，请重新发送修改要求。')
    run['sections']=deepcopy(proposal['sections'])
    issues=pipeline.numeric_review(p,run)
    if issues:raise ValueError(' '.join(issues))
    # This is an explicit deterministic training exercise, never a claimed live AI review.
    run['check']=dict(ok=True,model='示例演练 · 代码与规则校验',demo=True,at=pipeline.now(),
        note='预设措辞改稿示范：原件、确认数据和计算保持一致，数字与业务规则检查通过。本步未调用实时 AI 独立复核。')
    if p.get('manager_review'):
        p['manager_review'].update(status='returned',note='顾问按批注修订中，须重新提交审阅。')
    before=deepcopy(p['data'].get('report_sections',[]))
    pipeline.commit(app,p,run)
    c=next(x for x in p['comments'] if x['id']==c['id'])
    c['ai_proposal'].update(status='applied',result='预设改稿已应用，代码与规则校验通过。请重新提交给项目经理。')
    reply='已明确验证对象为车型增量与财务口径，计算输入与结果不变。请查看重新送审的报告。'
    c.setdefault('messages',[]).append(dict(role='consultant',text=reply,created_at=app.now_text()))
    __import__('report_edits').record(app,p,c,before,p['data'].get('report_sections',[]),proposal.get('replacement',''))
    c.update(reply=reply,disposition='reply',resolved=False)
    annotation_ai.save(app,p)
    return annotation_ai.public(app,p,c)


def handle(app,h,b,get=False):
    try:
        with app.STATE_LOCK:
            p=app.PROJECTS.get(b.get('project_id'))
            if not p or not p.get('collaboration_demo'):raise ValueError('体验副本不存在。')
            role=b.get('role')
            if role not in app.REVIEW_ROLES:raise ValueError('请选择项目身份。')
            if not get:
                if b.get('action')!='viewed' or role!='consultant':raise ValueError('请选择正确的体验操作。')
                if not state(p)['comment_id']:raise ValueError('请先提交原文批注。')
                p['collaboration_demo']['viewed']=True
                app.save_projects()
            return h.json_reply(state(p))
    except (ValueError,KeyError,TypeError) as error:
        return h.json_reply(dict(error=str(error)),400)
